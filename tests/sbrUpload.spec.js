import { test, expect } from '@playwright/test';
import http from 'http';
import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import path, { dirname } from 'path';
import {
  buildMatchesByContentRequest,
  dataUrlToOriginalFile,
  OriginalMediaUnavailableError,
  prepareDigimarcUpload,
} from '../src/lib/sbrUpload.js';

// eslint-disable-next-line no-underscore-dangle
const __dirname = dirname(fileURLToPath(import.meta.url));
const jpegPath = path.resolve(__dirname, '../docs/photo-rddm-validate-protected.jpg');

// Starts a server that captures the raw body + headers of a single POST.
const startCaptureServer = async () => {
  let resolveCapture;
  const captured = new Promise((resolve) => { resolveCapture = resolve; });
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      resolveCapture({ headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"matches":[]}');
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}/matches/byContent`, captured, server };
};

const extractFilePart = (body, contentType) => {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const delimiter = Buffer.from(`--${boundary[1] || boundary[2]}`);
  const start = body.indexOf(delimiter) + delimiter.length;
  const headerEnd = body.indexOf('\r\n\r\n', start);
  const partHeaders = body.subarray(start, headerEnd).toString();
  const end = body.indexOf(Buffer.concat([Buffer.from('\r\n'), delimiter]), headerEnd);
  return { partHeaders, bytes: body.subarray(headerEnd + 4, end) };
};

test('Digimarc SBR multipart upload contains the exact original JPEG bytes', async () => {
  const original = await readFile(jpegPath);
  const dataUrl = `data:image/jpeg;base64,${original.toString('base64')}`;
  const { url, captured, server } = await startCaptureServer();

  try {
    const file = dataUrlToOriginalFile(dataUrl, 'filename');
    const response = await fetch(url, buildMatchesByContentRequest(file, 'test-caller-id'));
    expect(response.status).toBe(200);

    const { headers, body } = await captured;
    expect(headers.authorization).toBe('Bearer test-caller-id');
    const { partHeaders, bytes } = extractFilePart(body, headers['content-type']);
    expect(partHeaders).toContain('name="file"');
    expect(partHeaders).toContain('Content-Type: image/jpeg');
    expect(bytes.length).toBe(original.length);
    expect(Buffer.compare(bytes, original)).toBe(0);
  } finally {
    server.close();
  }
});

test('dataUrlToOriginalFile rejects missing or unusable originals explicitly', () => {
  [null, undefined, '', 'https://example.com/a.jpg', 'data:image/jpeg;base64,', 'data:image/jpeg;base64,%%%']
    .forEach((input) => {
      expect(() => dataUrlToOriginalFile(input, 'f')).toThrow(OriginalMediaUnavailableError);
    });
});

test('Digimarc upload resizes only images when enabled', async () => {
  const image = new File(['original'], 'image.jpg', { type: 'image/jpeg' });
  const audio = new File(['audio'], 'audio.wav', { type: 'audio/wav' });
  let resizeCalls = 0;
  const resizeImage = async (file) => {
    resizeCalls += 1;
    expect(file).toBe(image);
    return new Blob(['resized'], { type: 'image/jpeg' });
  };

  expect(await prepareDigimarcUpload(image)).toBe(image);
  expect(await prepareDigimarcUpload(audio, resizeImage)).toBe(audio);
  expect(resizeCalls).toBe(0);

  const resized = await prepareDigimarcUpload(image, resizeImage);
  expect(resizeCalls).toBe(1);
  expect(resized.name).toBe('image.jpg');
  expect(resized.type).toBe('image/jpeg');
  expect(await resized.text()).toBe('resized');
});

test('Digimarc upload reports a failed image resize', async () => {
  const image = new File(['original'], 'image.jpg', { type: 'image/jpeg' });
  await expect(prepareDigimarcUpload(image, async () => null))
    .rejects.toThrow('Failed to resize image for Digimarc SBR upload');
});

test('enabled Digimarc image resizing limits the longest side', async ({ page }) => {
  await page.route('http://sbr.test/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') {
      await route.fulfill({
        contentType: 'text/html',
        body: '<html><script>window.process = { env: {} };</script></html>',
      });
      return;
    }
    await route.fulfill({
      path: path.resolve(__dirname, '../src', `.${pathname}`),
      contentType: 'text/javascript',
    });
  });
  await page.goto('http://sbr.test/');

  const dimensions = await page.evaluate(async () => {
    const imageUtilsPath = '/lib/imageUtils.js';
    const uploadPath = '/lib/sbrUpload.js';
    const { resizeImageBlob } = await import(imageUtilsPath);
    const { prepareDigimarcUpload: prepareUpload } = await import(uploadPath);
    const canvas = document.createElement('canvas');
    canvas.width = 1600;
    canvas.height = 800;
    const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg'); });
    const file = new File([blob], 'image.jpg', { type: blob.type });
    const result = await prepareUpload(file, (image) => resizeImageBlob(image, 784));
    const bitmap = await createImageBitmap(result);
    return { width: bitmap.width, height: bitmap.height, type: result.type };
  });

  expect(dimensions).toEqual({ width: 784, height: 392, type: 'image/jpeg' });
});

import { readFile } from 'fs/promises';
import path, { dirname } from 'path';
import { fileURLToPath } from 'url';
import { test, expect } from './fixtures';

// eslint-disable-next-line no-underscore-dangle
const __dirname = dirname(fileURLToPath(import.meta.url));

test('offscreen Digimarc lookup handles resize settings and service failures', async ({ context, page, extensionId }) => {
  await page.goto(`chrome-extension://${extensionId}/popup/popup.html`);
  const cdp = await context.newCDPSession(page);
  let offscreenTarget;
  await expect.poll(async () => {
    const { targetInfos } = await cdp.send('Target.getTargets');
    offscreenTarget = targetInfos.find((target) => target.url.endsWith('/offscreen/offscreen.html'));
    return Boolean(offscreenTarget);
  }).toBe(true);

  const { sessionId } = await cdp.send('Target.attachToTarget', {
    targetId: offscreenTarget.targetId,
    flatten: false,
  });
  let nextId = 0;
  const pending = new Map();
  cdp.on('Target.receivedMessageFromTarget', ({ sessionId: receivedSession, message }) => {
    if (receivedSession !== sessionId) return;
    const result = JSON.parse(message);
    if (pending.has(result.id)) {
      pending.get(result.id)(result);
      pending.delete(result.id);
    }
  });
  const evaluateOffscreen = async (expression) => {
    nextId += 1;
    const id = nextId;
    const response = new Promise((resolve) => { pending.set(id, resolve); });
    await cdp.send('Target.sendMessageToTarget', {
      sessionId,
      message: JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true },
      }),
    });
    const result = await response;
    if (result.error) throw new Error(result.error.message);
    if (result.result.exceptionDetails) {
      throw new Error(result.result.exceptionDetails.text);
    }
    return result.result.result.value;
  };

  await expect.poll(() => evaluateOffscreen('document.readyState')).toBe('complete');
  await evaluateOffscreen(`(${(() => {
    const originalFetch = globalThis.fetch;
    globalThis.sbrUploads = [];
    globalThis.fetch = async (url, options) => {
      if (typeof url === 'string' && url.includes('/matches/byContent?alg=com.digimarc.validate.1')) {
        if (globalThis.failSbrLookup) return new Response('', { status: 503 });
        const file = options.body.get('file');
        const bitmap = await createImageBitmap(file);
        const dataURL = await new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.readAsDataURL(file);
        });
        globalThis.sbrUploads.push({ width: bitmap.width, height: bitmap.height, dataURL });
        bitmap.close();
        return new Response('{"matches":[]}', { status: 200 });
      }
      if (typeof url === 'string' && /^https?:/.test(url)) {
        throw new Error('Unexpected external request in test');
      }
      return originalFetch(url, options);
    };
  }).toString()})()`);

  const dataURI = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1600;
    canvas.height = 800;
    return canvas.toDataURL('image/png');
  });

  const runLookup = async (resize) => {
    const response = await page.evaluate(async ({ enabled, image }) => {
      await globalThis.chrome.storage.local.set({ resizeDigimarcImages: enabled });
      return globalThis.chrome.runtime.sendMessage({
        type: 'c2pa-manifest',
        data: {
          imageId: `sbr-resize-${enabled}`,
          src: image,
          dataURI: image,
          lookForWm: true,
          watermarkType: 'digimarc',
        },
      });
    }, { enabled: resize, image: dataURI });
    expect(response.error).toBeFalsy();
  };
  await runLookup(false);
  await runLookup(true);

  const uploads = await evaluateOffscreen('globalThis.sbrUploads');
  expect(uploads).toHaveLength(2);
  expect(uploads[0]).toEqual({ width: 1600, height: 800, dataURL: dataURI });
  expect(uploads[1]).toMatchObject({ width: 784, height: 392 });

  await evaluateOffscreen('globalThis.failSbrLookup = true');
  const image = await readFile(path.resolve(__dirname, '../docs/photo-rddm-validate-protected.jpg'));
  const imageWithCredentials = `data:image/jpeg;base64,${image.toString('base64')}`;
  const failure = await page.evaluate(async (source) => globalThis.chrome.runtime.sendMessage({
    type: 'c2pa-manifest',
    data: {
      imageId: 'sbr-error-with-embedded-credentials',
      src: source,
      dataURI: source,
      lookForWm: true,
      watermarkType: 'digimarc',
    },
  }), imageWithCredentials);
  expect(failure.error).toContain('HTTP 503');
  expect(failure.manifest).toBeTruthy();
  expect(failure.manifest.signature.issuer).toBe('Digimarc Corporation');
  expect(failure.manifest.signature.timestampTrusted).toBe(true);
});

import { test, expect } from '@playwright/test';
import path, { dirname } from 'path';
import { fileURLToPath } from 'url';

// eslint-disable-next-line no-underscore-dangle
const __dirname = dirname(fileURLToPath(import.meta.url));

test.beforeEach(async ({ page }) => {
  await page.route('http://lookup.test/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') {
      await route.fulfill({
        contentType: 'text/html',
        body: '<html><head><script>window.process = { env: {} };</script></head><body></body></html>',
      });
      return;
    }
    await route.fulfill({
      path: path.resolve(__dirname, '../src', `.${pathname}`),
      contentType: 'text/javascript',
    });
  });
  await page.goto('http://lookup.test/');
});

test('manifest mismatches are logged at info with details at debug', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const manifestModulePath = '/lib/manifestUtils.js';
    const loggerModulePath = '/lib/logger.js';
    const { compareManifests } = await import(manifestModulePath);
    const { default: Logger } = await import(loggerModulePath);
    const calls = [];
    const original = { info: console.info, debug: console.debug, error: console.error };
    console.info = (message) => calls.push({ level: 'info', message });
    console.debug = (message) => calls.push({ level: 'debug', message });
    console.error = (message) => calls.push({ level: 'error', message });
    try {
      Logger.setLevel(Logger.LOG_LEVELS.DEBUG);
      const mismatch = compareManifests({ title: 'Embedded' }, { title: 'Recovered' });
      const match = compareManifests({ title: 'Embedded' }, { title: 'Embedded' });
      return { mismatch, match, calls };
    } finally {
      Object.assign(console, original);
    }
  });

  expect(result.mismatch).toBe(false);
  expect(result.match).toBe(true);
  expect(result.calls).toHaveLength(2);
  expect(result.calls[0]).toMatchObject({ level: 'info' });
  expect(result.calls[0].message).toContain('Embedded and recovered manifests differ');
  expect(result.calls[0].message).not.toContain('title');
  expect(result.calls[1]).toMatchObject({ level: 'debug' });
  expect(result.calls[1].message).toContain('"title":"Embedded"');
  expect(result.calls[1].message).toContain('"title":"Recovered"');
});

test('lookup status distinguishes missing credentials from failures', async ({ page }) => {
  const statuses = await page.evaluate(async () => {
    const modulePath = '/lib/manifestUtils.js';
    const { getC2PAManifest } = await import(modulePath);
    const image = document.createElement('img');
    image.setAttribute('c2paId', 'test-image');
    image.src = 'data:image/png;base64,';
    document.body.appendChild(image);

    const runLookup = async (result, reject = false, singleImageVerification = true) => {
      globalThis.chrome = {
        runtime: {
          getURL: (url) => url,
          sendMessage: async () => {
            if (reject) throw new Error('Message failed');
            return result;
          },
        },
        storage: { local: { get: (defaults, callback) => callback(defaults) } },
      };
      await getC2PAManifest(image, (element, id) => {
        const summary = document.createElement('div');
        summary.id = `manifest-${id}`;
        const indicator = document.createElement('div');
        indicator.id = `indicator-${id}`;
        document.body.append(summary, indicator);
      }, singleImageVerification, false);
      return Array.from(document.querySelectorAll('.status-indicator-text')).pop().textContent;
    };

    return [
      await runLookup({}),
      await runLookup({ error: 'SBR unavailable' }),
      await runLookup(null, true),
      await runLookup({ error: 'SBR unavailable' }, false, false),
      await runLookup({ manifest: {}, error: 'SBR unavailable' }),
    ];
  });

  expect(statuses).toEqual([
    'No Content Credentials found',
    'Could not check Content Credentials',
    'Could not check Content Credentials',
    'Could not check Content Credentials',
    'Content Credentials found, but the check could not be completed',
  ]);
});

test('Digimarc SBR distinguishes no matches from lookup failures', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const modulePath = '/lib/manifestUtils.js';
    const { fetchManifestFromSBR } = await import(modulePath);
    const file = new File(['image'], 'image.jpg', { type: 'image/jpeg' });
    const runLookup = async (responses) => {
      globalThis.fetch = async () => responses.shift();
      try {
        const result = await fetchManifestFromSBR(file);
        return result.success;
      } catch (error) {
        return error.message;
      }
    };

    return [
      await runLookup([new Response('{"matches":[]}', { status: 200 })]),
      await runLookup([new Response('', { status: 503 })]),
      await runLookup([new Response('{}', { status: 200 })]),
      await runLookup([
        new Response('{"matches":[{"manifestId":"test"}]}', { status: 200 }),
        new Response('', { status: 404 }),
      ]),
    ];
  });

  expect(results).toEqual([
    false,
    'Digimarc SBR match lookup failed: HTTP 503',
    'Digimarc SBR returned an invalid match response',
    'Digimarc SBR manifest retrieval failed: HTTP 404',
  ]);
});

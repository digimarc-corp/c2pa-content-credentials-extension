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

[
  {
    name: 'fresh settings', stored: {}, expected: true, switchTarget: true,
  },
  { name: 'saved disabled setting', stored: { lookForWatermark: false }, expected: false },
  {
    name: 'newer disable message',
    stored: {},
    update: 'disable-look-for-watermark',
    expected: false,
  },
  {
    name: 'newer enable message',
    stored: { lookForWatermark: false },
    update: 'enable-look-for-watermark',
    expected: true,
  },
  {
    name: 'storage error', stored: {}, error: true, expected: false,
  },
].forEach((scenario) => {
  test(`manual verification waits for watermark settings: ${scenario.name}`, async ({ page }) => {
    const result = await page.evaluate(async (options) => {
      let listener;
      let finishStorageRead;
      let defaults;
      let resolveRequest;
      const request = new Promise((resolve) => { resolveRequest = resolve; });
      globalThis.chrome = {
        storage: {
          local: {
            get: (requestedDefaults, callback) => {
              defaults = requestedDefaults;
              finishStorageRead = callback;
            },
          },
        },
        runtime: {
          onMessage: { addListener: (callback) => { listener = callback; } },
          getURL: (url) => url,
          sendMessage: async (message) => {
            if (message.type === 'c2pa-manifest') resolveRequest(message.data);
            return {};
          },
        },
      };

      const video = document.createElement('video');
      video.src = 'data:video/mp4;base64,AAAA';
      document.body.appendChild(video);
      const contentScriptPath = '/content/contentScript.js';
      await import(contentScriptPath);
      video.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
      listener({ type: 'verify-single-video' });
      if (options.switchTarget) {
        const otherVideo = document.createElement('video');
        otherVideo.src = 'data:video/mp4;base64,AQID';
        document.body.appendChild(otherVideo);
        otherVideo.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
      }

      const sentBeforeStorage = await Promise.race([
        request.then(() => true),
        new Promise((resolve) => { setTimeout(() => resolve(false), 30); }),
      ]);
      if (options.update) listener({ type: options.update });
      if (options.error) globalThis.chrome.runtime.lastError = { message: 'storage unavailable' };
      finishStorageRead({ ...defaults, ...options.stored });
      delete globalThis.chrome.runtime.lastError;

      const data = await Promise.race([
        request,
        new Promise((resolve, reject) => {
          setTimeout(() => reject(new Error('Verification did not start')), 3000);
        }),
      ]);
      return {
        defaults, sentBeforeStorage, lookForWm: data.lookForWm, src: data.src,
      };
    }, scenario);

    expect(result.defaults).toEqual({ lookForWatermark: true });
    expect(result.sentBeforeStorage).toBe(false);
    expect(result.lookForWm).toBe(scenario.expected);
    expect(result.src).toBe('data:video/mp4;base64,AAAA');
  });
});

test('page load does not enable automatic scanning with fresh settings', async ({ page }) => {
  const messages = await page.evaluate(async () => {
    let listener;
    let resolveMessage;
    const sent = [];
    const messageSent = new Promise((resolve) => { resolveMessage = resolve; });
    globalThis.chrome = {
      contextMenus: { onClicked: { addListener: () => {} } },
      runtime: {
        onInstalled: { addListener: () => {} },
        onMessage: { addListener: (callback) => { listener = callback; } },
      },
      tabs: {
        query: async () => [{ id: 1, url: 'http://lookup.test/' }],
        sendMessage: (id, message) => { sent.push(message.type); resolveMessage(); },
      },
      storage: { local: { get: (defaults, callback) => callback(defaults) } },
      offscreen: { hasDocument: async () => true },
    };

    const backgroundPath = '/background/background.js';
    await import(backgroundPath);
    listener({ type: 'page-loaded' }, {});
    await messageSent;
    return sent;
  });

  expect(messages).toEqual(['enable-look-for-watermark']);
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
      const match = compareManifests(
        { title: 'Embedded', signature: { timestampTrusted: true } },
        { title: 'Embedded', signature: { timestampTrusted: false } },
      );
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

test('timestamp trust requires successful validation and trust checks', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const modulePath = '/lib/validationUtils.js';
    const { isTimestampTrusted } = await import(modulePath);
    const validated = { code: 'timeStamp.validated' };
    const trusted = { code: 'timeStamp.trusted' };
    const store = (success, informational = [], failure = []) => ({
      validation_results: { activeManifest: { success, informational, failure } },
    });

    return [
      isTimestampTrusted(store([validated, trusted]), true),
      isTimestampTrusted(store([validated, trusted]), false),
      isTimestampTrusted(store([validated]), true),
      isTimestampTrusted(store([trusted]), true),
      isTimestampTrusted(store([validated, trusted], [{ code: 'timeStamp.untrusted' }]), true),
      isTimestampTrusted(store([validated, trusted], [], [{ code: 'timeStamp.mismatch' }]), true),
      isTimestampTrusted(store([]), true),
      isTimestampTrusted({
        validation_status: [{ ...validated, success: true }, { ...trusted, success: true }],
      }, true),
    ];
  });

  expect(results).toEqual([true, false, false, false, false, false, false, true]);
});

test('summary labels timestamps as trusted only when confirmed', async ({ page }) => {
  const views = await page.evaluate(async () => {
    const uiModulePath = '/c2pa-ui/index.js';
    await import(uiModulePath);
    const date = '2026-01-02T03:04:00Z';

    return [
      { signature: { isoDateString: date, timestampTrusted: true } },
      { signature: { isoDateString: date, timestampTrusted: false } },
      { signature: { isoDateString: date } },
      { signature: { timestampTrusted: true }, claimGenerator: { time: date } },
      {},
    ].map((manifest) => {
      const summary = document.createElement('c2pa-manifest-summary');
      document.body.appendChild(summary);
      summary.manifestStore = manifest;
      const row = Array.from(summary.shadowRoot.querySelectorAll('.row'))
        .find((item) => item.querySelector('.row-label')?.textContent.includes('imestamp'));
      return {
        label: row.querySelector('.row-label').textContent,
        note: row.querySelector('.field-note')?.textContent || null,
      };
    });
  });

  expect(views).toEqual([
    { label: 'Trusted timestamp', note: null },
    { label: 'Timestamp', note: 'Timestamp trust has not been confirmed.' },
    { label: 'Timestamp', note: 'Timestamp trust has not been confirmed.' },
    { label: 'Timestamp', note: 'Timestamp trust has not been confirmed.' },
    { label: 'Timestamp', note: 'No timestamp available' },
  ]);
});

test('summary displays CreativeWork author and signer separately when present', async ({ page }) => {
  const views = await page.evaluate(async () => {
    const uiModulePath = '/c2pa-ui/index.js';
    await import(uiModulePath);

    return [
      { producer: { name: 'Author Name' }, signature: { commonName: 'Application Name', issuer: 'Signer Name' } },
      { producer: { name: 'Author Only' } },
      { signature: { issuer: 'Signer Only' } },
      { producer: { name: '' }, signature: { issuer: '  ', commonName: 'Application Only' } },
    ].map((manifest) => {
      const summary = document.createElement('c2pa-manifest-summary');
      document.body.appendChild(summary);
      summary.manifestStore = manifest;
      return Array.from(summary.shadowRoot.querySelectorAll('.row'), (row) => ({
        label: row.querySelector('.row-label')?.textContent,
        value: row.querySelector('.row-value')?.textContent.trim(),
      })).filter((row) => ['Author', 'Signed by'].includes(row.label));
    });
  });

  expect(views).toEqual([
    [{ label: 'Author', value: 'Author Name' }, { label: 'Signed by', value: 'Signer Name' }],
    [{ label: 'Author', value: 'Author Only' }],
    [{ label: 'Signed by', value: 'Signer Only' }],
    [],
  ]);
});

test('validation explanations precede expandable technical codes', async ({ page }) => {
  await page.evaluate(async () => {
    const uiModulePath = '/c2pa-ui/index.js';
    await import(uiModulePath);
    const summary = document.createElement('c2pa-manifest-summary');
    summary.id = 'validation-summary';
    document.body.appendChild(summary);
    const embedded = {
      validationState: 'invalid',
      error: 'otgp',
      validationStatus: [{ code: 'assertion.dataHash.mismatch' }],
    };
    summary.embeddedManifestStore = embedded;
    summary.recoveredManifestStore = {
      validationState: 'invalid',
      error: 'error',
      validationStatus: [
        { code: 'assertion.dataHash.mismatch' },
        { code: 'claimSignature.mismatch' },
        { code: '<unknown-code>' },
      ],
    };
    summary.manifestStore = embedded;
  });

  const summary = page.locator('#validation-summary');
  await expect(summary.locator('.validation-message'))
    .toHaveText('This image no longer matches its embedded Content Credentials.');
  const details = summary.locator('.validation-technical-details');
  await expect(details.locator('div')).toBeHidden();
  await details.locator('summary').click();
  await expect(details.locator('div')).toBeVisible();
  await expect(details.locator('div')).toHaveText('assertion.dataHash.mismatch');

  await summary.locator('.manifest-source-toggle-btn').click();
  await expect(summary.locator('.validation-message')).toHaveText([
    'The recovered credentials have not been cryptographically checked against this image.',
    'The Content Credentials signature could not be verified.',
    'A validation check reported an issue. Review the technical details.',
  ]);
  const recoveredDetails = summary.locator('.validation-technical-details');
  await expect(recoveredDetails.locator('div').first()).toBeHidden();
  await recoveredDetails.locator('summary').click();
  await expect(recoveredDetails.locator('div')).toHaveText([
    'assertion.dataHash.mismatch',
    'claimSignature.mismatch',
    '<unknown-code>',
  ]);
});

test('differing credentials are informational without masking validation errors', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const manifestModulePath = '/lib/manifestUtils.js';
    const uiModulePath = '/c2pa-ui/index.js';
    const { getC2PAManifest } = await import(manifestModulePath);
    await import(uiModulePath);

    const runLookup = async (id, embedded, recovered, hammingDistance = null) => {
      const image = document.createElement('img');
      image.setAttribute('c2paId', id);
      image.src = 'data:image/png;base64,';
      document.body.appendChild(image);
      globalThis.chrome = {
        runtime: {
          getURL: (url) => url,
          sendMessage: async () => ({
            manifest: embedded, retrievedManifest: recovered, hammingDistance,
          }),
        },
        storage: { local: { get: (defaults, callback) => callback(defaults) } },
      };
      await getC2PAManifest(image, (element, imageId) => {
        const summary = document.createElement('c2pa-manifest-summary');
        summary.id = `manifest-${imageId}`;
        const indicator = document.createElement('c2pa-indicator');
        indicator.id = `indicator-${imageId}`;
        document.body.append(summary, indicator);
      }, true, false);

      const summary = document.getElementById(`manifest-${id}`);
      const indicator = document.getElementById(`indicator-${id}`);
      const readView = () => ({
        title: summary.shadowRoot.querySelector('.summary-filename').textContent,
        status: summary.shadowRoot.querySelector('.status').textContent,
        info: Array.from(summary.shadowRoot.querySelectorAll('.info-message-item'), (item) => item.textContent),
        errors: Array.from(summary.shadowRoot.querySelectorAll('.error-message-item'), (item) => item.textContent),
      });
      const embeddedView = readView();
      summary.shadowRoot.querySelector('.manifest-source-toggle-btn').click();
      return {
        embedded: embeddedView,
        recovered: readView(),
        indicatorVariant: indicator.variant,
        embeddedError: summary.embeddedManifestStore.error || null,
      };
    };

    return [
      await runLookup(
        'different',
        { title: 'Embedded', validationState: 'valid', validationStatus: [] },
        { title: 'Recovered', validationState: 'valid', validationStatus: [] },
      ),
      await runLookup(
        'invalid',
        {
          title: 'Invalid embedded', error: true, validationState: 'invalid', validationStatus: [],
        },
        { title: 'Recovered', validationState: 'valid', validationStatus: [] },
      ),
      await runLookup(
        'matching',
        { title: 'Same', validationState: 'valid', validationStatus: [] },
        { title: 'Same', validationState: 'valid', validationStatus: [] },
      ),
      await runLookup(
        'similarity',
        { title: 'Same', validationState: 'valid', validationStatus: [] },
        { title: 'Same', validationState: 'valid', validationStatus: [] },
        98,
      ),
    ];
  });

  const message = 'Embedded and recovered Content Credentials differ. Review both for more information.';
  expect(results[0].embedded).toMatchObject({ title: 'Embedded', status: 'Valid', errors: [] });
  expect(results[0].recovered).toMatchObject({ title: 'Recovered', status: 'Valid', errors: [] });
  expect(results[0].embedded.info).toContain(message);
  expect(results[0].recovered.info).toContain(message);
  expect(results[0].embeddedError).toBeNull();
  expect(results[0].indicatorVariant).toBe('info-light');

  expect(results[1].embedded.status).toBe('Invalid');
  expect(results[1].embeddedError).toBe(true);
  expect(results[1].indicatorVariant).toBe('error');
  expect(results[1].embedded.info).toContain(message);
  expect(results[1].recovered.info).toContain(message);

  expect(results[2].embedded.info).not.toContain(message);
  expect(results[2].recovered.info).not.toContain(message);
  expect(results[2].indicatorVariant).toBe('info-light');
  expect(results[3].embedded.errors).toEqual([]);
  expect(results[3].recovered.errors).toContain(
    'The perceptual similarity check indicates this image may differ visually '
      + 'from the image associated with the recovered Content Credentials.',
  );
});

test('AI disclosures reflect only the selected credentials', async ({ page }) => {
  const views = await page.evaluate(async () => {
    const manifestModulePath = '/lib/manifestUtils.js';
    const uiModulePath = '/c2pa-ui/index.js';
    const { getC2PAManifest } = await import(manifestModulePath);
    await import(uiModulePath);

    const runLookup = async (id, embedded, recovered) => {
      const image = document.createElement('img');
      image.setAttribute('c2paId', id);
      image.src = 'data:image/png;base64,';
      document.body.appendChild(image);
      globalThis.chrome = {
        runtime: {
          getURL: (url) => url,
          sendMessage: async () => ({ manifest: embedded, retrievedManifest: recovered }),
        },
        storage: { local: { get: (defaults, callback) => callback(defaults) } },
      };
      await getC2PAManifest(image, (element, imageId) => {
        const summary = document.createElement('c2pa-manifest-summary');
        summary.id = `manifest-${imageId}`;
        const indicator = document.createElement('c2pa-indicator');
        indicator.id = `indicator-${imageId}`;
        document.body.append(summary, indicator);
      }, true, false);

      const summary = document.getElementById(`manifest-${id}`);
      const messages = () => Array.from(
        summary.shadowRoot.querySelectorAll('.info-message-item'),
        (item) => item.textContent,
      );
      const embeddedMessages = messages();
      const toggle = summary.shadowRoot.querySelector('.manifest-source-toggle-btn');
      if (!toggle) return { embedded: embeddedMessages, recovered: null };
      toggle.click();
      return { embedded: embeddedMessages, recovered: messages() };
    };

    const manifest = (aiGenerated) => ({ title: 'Image', aiGenerated, validationStatus: [] });
    return [
      await runLookup('embedded-ai', manifest(true), manifest(false)),
      await runLookup('recovered-ai', manifest(false), manifest(true)),
      await runLookup('both-ai', manifest(true), manifest(true)),
      await runLookup('neither-ai', manifest(false), manifest(false)),
      await runLookup('embedded-only-ai', manifest(true), null),
      await runLookup('recovered-only-ai', null, manifest(true)),
    ];
  });

  const disclosure = 'These Content Credentials indicate that this media was generated using AI.';
  expect(views[0].embedded).toContain(disclosure);
  expect(views[0].recovered).not.toContain(disclosure);
  expect(views[1].embedded).not.toContain(disclosure);
  expect(views[1].recovered).toContain(disclosure);
  expect(views[2].embedded).toContain(disclosure);
  expect(views[2].recovered).toContain(disclosure);
  expect(views[3].embedded).not.toContain(disclosure);
  expect(views[3].recovered).not.toContain(disclosure);
  expect(views[4].embedded).toContain(disclosure);
  expect(views[4].recovered).toBeNull();
  expect(views[5].embedded).not.toContain(disclosure);
  expect(views[5].recovered).toContain(disclosure);
});

test('recovered views separate validation from the recovery API', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const manifestModulePath = '/lib/manifestUtils.js';
    const uiModulePath = '/c2pa-ui/index.js';
    const { getC2PAManifest } = await import(manifestModulePath);
    await import(uiModulePath);

    const runLookup = async (id, watermarkType, availableWatermarks, options = {}) => {
      const image = document.createElement('img');
      image.setAttribute('c2paId', id);
      image.src = 'data:image/png;base64,';
      document.body.appendChild(image);
      globalThis.chrome = {
        runtime: {
          getURL: (url) => url,
          sendMessage: async () => ({
            manifest: options.noEmbedded
              ? null
              : options.embedded || { title: 'Embedded', validationState: 'valid', validationStatus: [] },
            retrievedManifest: {
              title: 'Recovered',
              validationState: options.validationState || 'invalid',
              error: options.error || 'otgp',
              validationStatus: options.validationStatus || [{ code: 'assertion.dataHash.mismatch' }],
            },
            watermarkType,
            availableWatermarks,
          }),
        },
        storage: { local: { get: (defaults, callback) => callback(defaults) } },
      };
      await getC2PAManifest(image, (element, imageId) => {
        const summary = document.createElement('c2pa-manifest-summary');
        summary.id = `manifest-${imageId}`;
        const indicator = document.createElement('c2pa-indicator');
        indicator.id = `indicator-${imageId}`;
        document.body.append(summary, indicator);
      }, true, false);

      const summary = document.getElementById(`manifest-${id}`);
      const readView = () => ({
        rows: Array.from(summary.shadowRoot.querySelectorAll('.row'), (row) => ({
          label: row.querySelector('.row-label')?.textContent,
          value: row.querySelector('.row-value')?.textContent.trim(),
        })),
        status: summary.shadowRoot.querySelector('.status')?.textContent || null,
      });
      const embedded = readView();
      summary.shadowRoot.querySelector('.manifest-source-toggle-btn').click();
      return {
        embedded,
        recovered: readView(),
        indicatorVariant: document.getElementById(`indicator-${id}`).variant,
      };
    };

    return [
      await runLookup('digimarc', 'digimarc', null),
      await runLookup('trustmark', 'trustmark', null),
      await runLookup('signpost', 'digimarc', [0, 1]),
      await runLookup('unknown', null, null),
      await runLookup('mixed', 'digimarc', null, {
        validationState: 'valid',
        error: 'error',
        validationStatus: [
          { code: 'assertion.dataHash.mismatch' },
          { code: 'claimSignature.mismatch' },
        ],
      }),
      await runLookup('recovered-only', 'digimarc', null, { noEmbedded: true }),
      await runLookup('recovered-only-invalid', 'digimarc', null, {
        noEmbedded: true,
        error: 'error',
        validationStatus: [
          { code: 'assertion.dataHash.mismatch' },
          { code: 'claimSignature.mismatch' },
        ],
      }),
      await runLookup('other-error', 'digimarc', null, { error: 'error' }),
      await runLookup('embedded-hash', 'digimarc', null, {
        embedded: {
          title: 'Embedded',
          validationState: 'invalid',
          error: 'otgp',
          validationStatus: [{ code: 'assertion.dataHash.mismatch' }],
        },
      }),
    ];
  });

  const expectedApis = ['Digimarc', 'Adobe', 'Digimarc (via Signpost)', null];
  results.slice(0, 4).forEach(({ embedded, recovered }, index) => {
    expect(embedded.rows.find((row) => row.label === 'Recovery API')).toBeUndefined();
    expect(embedded.rows.find((row) => row.label === 'Validation').value).toBe('Valid');
    expect(recovered.status).toBe('Image binding not verified');
    expect(recovered.rows.find((row) => row.label === 'Validation').value).toBe('Image binding not verified');
    expect(recovered.rows.find((row) => row.label === 'Recovery API')?.value || null)
      .toBe(expectedApis[index]);
    expect(recovered.rows.find((row) => row.label === 'Validation details').value)
      .toContain('have not been cryptographically checked against this image');
  });
  expect(results[4].recovered.status).toBe('Invalid');
  expect(results[4].recovered.rows.find((row) => row.label === 'Validation details').value)
    .toContain('claimSignature.mismatch');
  expect(results[4].recovered.rows.find((row) => row.label === 'Validation details').value)
    .toContain('have not been cryptographically checked against this image');
  const recoveredOnlyMessage = 'No Content Credentials are embedded in this media. '
    + 'Content Credentials were recovered using a digital watermark. Select Recovered above to view them.';
  expect(results[5].embedded.rows.find((row) => !row.label).value).toBe(recoveredOnlyMessage);
  expect(results[5].recovered.status).toBe('Image binding not verified');
  expect(results[5].recovered.rows.map((row) => row.value)).not.toContain(recoveredOnlyMessage);
  expect(results[5].indicatorVariant).toBe('info-light');
  expect(results[6].embedded.rows.find((row) => !row.label).value).toBe(recoveredOnlyMessage);
  expect(results[6].recovered.status).toBe('Invalid');
  expect(results[6].indicatorVariant).toBe('error');
  expect(results[7].recovered.status).toBe('Invalid');
  expect(results[8].embedded.status).toBe('Invalid');
  expect(results[8].indicatorVariant).toBe('error');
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
      const text = Array.from(document.querySelectorAll('.status-indicator-text')).pop();
      return {
        message: text.textContent,
        color: getComputedStyle(text.parentElement.parentElement).borderBottomColor,
      };
    };

    return [
      await runLookup({}),
      await runLookup({ error: 'SBR unavailable' }),
      await runLookup(null, true),
      await runLookup({ error: 'SBR unavailable' }, false, false),
      await runLookup({ manifest: {}, error: 'SBR unavailable' }),
      await runLookup({ manifest: {} }),
    ];
  });

  expect(statuses).toEqual([
    { message: 'No Content Credentials found', color: 'rgb(107, 114, 128)' },
    { message: 'Could not check Content Credentials', color: 'rgb(255, 0, 0)' },
    { message: 'Could not check Content Credentials', color: 'rgb(255, 0, 0)' },
    { message: 'Could not check Content Credentials', color: 'rgb(255, 0, 0)' },
    { message: 'Content Credentials found, but the check could not be completed', color: 'rgb(255, 0, 0)' },
    { message: 'Content Credentials found', color: 'rgb(71, 202, 209)' },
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

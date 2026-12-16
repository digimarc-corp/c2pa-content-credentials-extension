import { test, expect } from './fixtures';
import { API_SBR_ADOBE, API_SBR_DIGIMARC } from '../src/config.js';

const popupUrl = (extensionId) => `chrome-extension://${extensionId}/popup/popup.html`;
const samplePageUrl = 'https://wm-c2pa-samples.netlify.app/';

const setAutomaticValidation = async (page, extensionId, enabled = true) => {
  await page.goto(popupUrl(extensionId));
  const toggle = page.locator('#toggle');
  await expect(toggle).toBeVisible();

  const watermarkToggle = page.locator('#toggle-wm');
  await expect(watermarkToggle).toBeChecked();
  await watermarkToggle.uncheck();
  await expect.poll(() => page.evaluate(
    () => globalThis.chrome.storage.local.get('lookForWatermark'),
  )).toEqual({ lookForWatermark: false });

  const isChecked = await toggle.isChecked();
  if (isChecked !== enabled) {
    await toggle.click();
  }
};

test('Extension is correctly loaded', async ({ page, extensionId }) => {
  await page.goto(popupUrl(extensionId));
  await expect(page.locator('.toggle-container').first()).toBeVisible();
  await expect(page.locator('#toggle')).toBeVisible();
});

test('watermark detection defaults on, automatic scanning defaults off, and choices persist', async ({ page, extensionId }) => {
  await page.goto(popupUrl(extensionId));
  const automatic = page.locator('#toggle');
  const watermark = page.locator('#toggle-wm');

  await expect(watermark).toBeChecked();
  await expect(automatic).not.toBeChecked();
  expect(await page.evaluate(() => globalThis.chrome.storage.local.get(
    ['activated', 'lookForWatermark'],
  ))).toEqual({});

  await watermark.uncheck();
  await expect.poll(() => page.evaluate(
    () => globalThis.chrome.storage.local.get('lookForWatermark'),
  )).toEqual({ lookForWatermark: false });
  await page.reload();
  await expect(watermark).not.toBeChecked();
  await expect(automatic).not.toBeChecked();

  await automatic.check();
  await expect.poll(() => page.evaluate(
    () => globalThis.chrome.storage.local.get('activated'),
  )).toEqual({ activated: true });
  await page.reload();
  await expect(automatic).toBeChecked();
  await expect(watermark).not.toBeChecked();
});

test('Manifest recovery services and Experimental sections expand independently', async ({ page, extensionId }) => {
  await page.goto(popupUrl(extensionId));
  const services = page.getByRole('button', { name: 'Manifest Recovery Services' });
  const experimental = page.getByRole('button', { name: 'Experimental' });
  const servicesContent = page.locator('#recovery-services-content');
  const experimentalContent = page.locator('#experimental-content');
  const popupHeight = () => page.evaluate(() => document.documentElement.getBoundingClientRect().height);
  const expectPopupFits = async () => {
    const dimensions = await page.evaluate(() => ({
      height: document.documentElement.getBoundingClientRect().height,
      bottom: document.querySelector('.bottom-bar').getBoundingClientRect().bottom,
    }));
    expect(dimensions.height).toBeGreaterThanOrEqual(dimensions.bottom);
  };

  await expect(services).toHaveAttribute('aria-expanded', 'false');
  await expect(experimental).toHaveAttribute('aria-expanded', 'false');
  await expect(servicesContent).toBeHidden();
  await expect(experimentalContent).toBeHidden();
  const collapsedHeight = await popupHeight();
  await expectPopupFits();

  await services.focus();
  await page.keyboard.press('Enter');
  await expect(services).toHaveAttribute('aria-expanded', 'true');
  await expect(servicesContent).toBeVisible();
  await expect(servicesContent).toContainText('Digimarc');
  await expect(servicesContent).toContainText('Adobe');
  await expect(page.locator('#digimarc-service-host')).toHaveText(`(${new URL(API_SBR_DIGIMARC).host})`);
  await expect(page.locator('#adobe-service-host')).toHaveText(`(${new URL(API_SBR_ADOBE).host})`);
  const servicesHeight = await popupHeight();
  expect(servicesHeight).toBeGreaterThan(collapsedHeight);
  await expectPopupFits();

  await experimental.click();
  await expect(experimental).toHaveAttribute('aria-expanded', 'true');
  await expect(experimentalContent).toBeVisible();
  expect(await popupHeight()).toBeGreaterThan(servicesHeight);
  await expectPopupFits();

  await services.click();
  await expect(servicesContent).toBeHidden();
  await expect(experimentalContent).toBeVisible();
  const experimentalHeight = await popupHeight();
  expect(experimentalHeight).toBeGreaterThan(collapsedHeight);
  await expectPopupFits();

  await experimental.focus();
  await page.keyboard.press('Space');
  await expect(experimental).toHaveAttribute('aria-expanded', 'false');
  await expect(experimentalContent).toBeHidden();
  expect(await popupHeight()).toBe(collapsedHeight);
  await expectPopupFits();
});

test('Digimarc image resizing is opt-in and persists', async ({ page, extensionId }) => {
  await page.goto(popupUrl(extensionId));
  await page.locator('#experimental-header').click();
  const toggle = page.getByRole('checkbox', { name: 'Resize images for Digimarc lookup' });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect.poll(() => page.evaluate(
    () => globalThis.chrome.storage.local.get('resizeDigimarcImages'),
  )).toEqual({ resizeDigimarcImages: true });

  await page.reload();
  await page.locator('#experimental-header').click();
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect.poll(() => page.evaluate(
    () => globalThis.chrome.storage.local.get('resizeDigimarcImages'),
  )).toEqual({ resizeDigimarcImages: false });
});

test('C2PA icons are correctly added to the DOM', async ({ page, extensionId }) => {
  await setAutomaticValidation(page, extensionId, true);
  await page.goto(samplePageUrl);

  const icons = page.locator('#icon-container [id^="icon-c2pa"]');
  await expect.poll(async () => icons.count(), { timeout: 30000 }).toBeGreaterThan(0);
});

test('Manifest summary includes provenance link', async ({ page, extensionId }) => {
  await setAutomaticValidation(page, extensionId, true);
  await page.goto(samplePageUrl);

  await expect.poll(async () => page.evaluate(() => {
    const icons = Array.from(document.querySelectorAll('#icon-container [id^="icon-c2pa"]'));

    let foundHref = null;
    icons.some((icon) => {
      const style = window.getComputedStyle(icon);
      if (style.display === 'none' || style.visibility === 'hidden') {
        // Skip icons hidden by viewport/overflow logic.
        return false;
      }

      const manifestSummary = icon.querySelector('c2pa-manifest-summary');
      const href = manifestSummary?.shadowRoot?.querySelector('.provenance-link')?.getAttribute('href');
      if (href) {
        foundHref = href;
        return true;
      }
      return false;
    });

    return foundHref;
  }), { timeout: 30000 }).toMatch(/^https:\/\/verify\..*/);
});

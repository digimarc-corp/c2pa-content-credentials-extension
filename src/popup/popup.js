import {
  MSG_DISABLE_LOOK_FOR_WATERMARK,
  MSG_ENABLE_LOOK_FOR_WATERMARK,
  MSG_INJECT_C2PA_INDICATOR,
  MSG_REVERT_C2PA_INDICATOR,
  MSG_VERIFY_TRUST_UPDATED,
} from '../messages.js';
import { API_SBR_DIGIMARC, API_SBR_ADOBE } from '../config.js';
import { DEFAULT_AUTOMATIC_SCAN, DEFAULT_WATERMARK_DETECTION } from '../settings.js';
import Logger from '../lib/logger.js';

/* eslint-disable no-undef */
document.addEventListener('DOMContentLoaded', async () => {
  const automaticToggle = document.getElementById('toggle');
  const watermarkToggle = document.getElementById('toggle-wm');
  const verifyTrustToggle = document.getElementById('toggle-verify-trust');
  const jsonManifestViewToggle = document.getElementById('toggle-json-manifest-view');
  const resizeDigimarcImagesToggle = document.getElementById('toggle-resize-digimarc-images');
  const tab = {};

  // Set the version number from the manifest
  document.getElementById('version-number').textContent = chrome.runtime.getManifest().version;

  // Get active tab in the current window
  await chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    // tabs is an array of tab objects that match the query
    if (tabs.length > 0) {
      // Access the tab ID
      tab.id = tabs[0].id;
    }
  });

  // Load the toggle switch state from storage
  chrome.storage.local.get({
    activated: DEFAULT_AUTOMATIC_SCAN,
    lookForWatermark: DEFAULT_WATERMARK_DETECTION,
    verifyTrust: true,
    enableJsonManifestView: false,
    resizeDigimarcImages: false,
  }, (result) => {
    automaticToggle.checked = result.activated;
    watermarkToggle.checked = result.lookForWatermark;
    // Toggle semantics: checked means signer trust verification is disabled.
    verifyTrustToggle.checked = !result.verifyTrust;
    jsonManifestViewToggle.checked = result.enableJsonManifestView;
    resizeDigimarcImagesToggle.checked = result.resizeDigimarcImages;
  });

  // Listen for changes in the local storage
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local') {
      if (changes.activated) {
        automaticToggle.checked = changes.activated.newValue;
      }
      if (changes.lookForWatermark) {
        watermarkToggle.checked = changes.lookForWatermark.newValue;
      }
      if (changes.verifyTrust) {
        verifyTrustToggle.checked = !changes.verifyTrust.newValue;
      }
      if (changes.enableJsonManifestView) {
        jsonManifestViewToggle.checked = changes.enableJsonManifestView.newValue;
      }
      if (changes.resizeDigimarcImages) {
        resizeDigimarcImagesToggle.checked = changes.resizeDigimarcImages.newValue;
      }
    }
  });

  const disableWatermarkToggle = () => {
    watermarkToggle.checked = false;
    chrome.storage.local.set({ lookForWatermark: false });
    chrome.tabs.sendMessage(tab.id, { type: MSG_DISABLE_LOOK_FOR_WATERMARK });
  };

  const disableAutomaticToggle = () => {
    automaticToggle.checked = false;
    chrome.storage.local.set({ activated: false });

    // Set the OFF icon
    const path = chrome.runtime.getURL('assets/icons/icon-off.png');
    chrome.action.setIcon({ path });

    chrome.tabs.sendMessage(tab.id, { type: MSG_REVERT_C2PA_INDICATOR });
  };

  const enableWatermarkToggle = () => {
    chrome.tabs.sendMessage(tab.id, { type: MSG_ENABLE_LOOK_FOR_WATERMARK });
  };

  const enableAutomaticToggle = () => {
    // Set the ON icon
    const path = chrome.runtime.getURL('assets/icons/icon-on.png');
    chrome.action.setIcon({ path });

    if (watermarkToggle.checked) {
      chrome.tabs.sendMessage(tab.id, { type: MSG_ENABLE_LOOK_FOR_WATERMARK });
    }
    chrome.tabs.sendMessage(tab.id, { type: MSG_INJECT_C2PA_INDICATOR });
  };

  automaticToggle.addEventListener('change', async () => {
    // Save the toggle switch state to storage
    chrome.storage.local.set({ activated: automaticToggle.checked });

    if (automaticToggle.checked) {
      enableAutomaticToggle();
    } else {
      disableAutomaticToggle();
    }
  });

  watermarkToggle.addEventListener('change', async () => {
    chrome.storage.local.set({ lookForWatermark: watermarkToggle.checked });

    if (watermarkToggle.checked) {
      enableWatermarkToggle();
    } else {
      disableWatermarkToggle();
    }
  });

  verifyTrustToggle.addEventListener('change', async () => {
    const verifyTrust = !verifyTrustToggle.checked;
    chrome.storage.local.set({ verifyTrust });
    chrome.runtime.sendMessage({
      type: MSG_VERIFY_TRUST_UPDATED,
      verifyTrust,
    });
  });

  jsonManifestViewToggle.addEventListener('change', async () => {
    chrome.storage.local.set({ enableJsonManifestView: jsonManifestViewToggle.checked });
  });

  resizeDigimarcImagesToggle.addEventListener('change', async () => {
    chrome.storage.local.set({ resizeDigimarcImages: resizeDigimarcImagesToggle.checked });
  });
});

document.getElementById('settings-button').addEventListener('click', () => {
  document.getElementById('settings-menu').classList.toggle('hidden');
});

[
  { name: 'Digimarc', url: API_SBR_DIGIMARC, elementId: 'digimarc-service-host' },
  { name: 'Adobe', url: API_SBR_ADOBE, elementId: 'adobe-service-host' },
].forEach(({ name, url, elementId }) => {
  const element = document.getElementById(elementId);
  try {
    const parsedUrl = new URL(url);
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      throw new TypeError('Unsupported service URL protocol');
    }
    element.textContent = `(${parsedUrl.host})`;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    Logger.error('Invalid manifest recovery service URL', { service: name });
    element.textContent = '(invalid service URL)';
  }
});

// Measure section heights before the first paint to avoid flicker when toggling.
(function initCollapsibleSections() {
  const popupBottom = () => document.querySelector('.bottom-bar').getBoundingClientRect().bottom + window.scrollY;
  const collapsedHeight = popupBottom();
  const sections = [
    { section: 'recovery-services-section', content: 'recovery-services-content', header: 'recovery-services-header' },
    { section: 'debug-section', content: 'experimental-content', header: 'experimental-header' },
  ].map(({ section, content, header }) => {
    const contentElement = document.getElementById(content);
    contentElement.style.display = 'block';
    const expandedHeight = popupBottom() - collapsedHeight;
    contentElement.style.display = '';

    return {
      section: document.getElementById(section),
      header: document.getElementById(header),
      expandedHeight,
    };
  });
  document.documentElement.style.height = `${Math.ceil(collapsedHeight)}px`;

  sections.forEach((item) => {
    item.header.addEventListener('click', () => {
      const isOpen = item.section.classList.toggle('open');
      item.header.setAttribute('aria-expanded', String(isOpen));
      const height = sections.reduce(
        (total, entry) => total + (entry.section.classList.contains('open') ? entry.expandedHeight : 0),
        collapsedHeight,
      );
      document.documentElement.style.height = `${Math.ceil(height)}px`;
    });
  });
}());

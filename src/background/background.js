/* eslint-disable no-undef */
import Logger from '../lib/logger.js'; // Import the custom Logger utility

import {
  MSG_PAGE_LOADED,
  MSG_VERIFY_SINGLE_IMAGE,
  MSG_VERIFY_SINGLE_VIDEO,
  MSG_VERIFY_SINGLE_AUDIO,
  MSG_GET_HTML_COMPONENT,
  MSG_DISABLE_RIGHT_CLICK,
  MSG_ENABLE_RIGHT_CLICK,
  MSG_INJECT_C2PA_INDICATOR,
  MSG_DISABLE_LOOK_FOR_WATERMARK,
  MSG_ENABLE_LOOK_FOR_WATERMARK,
  MSG_GET_VERIFY_TRUST_SETTING,
  MSG_GET_DIGIMARC_RESIZE_SETTING,
} from '../messages.js';
import { WHITELISTED_WM_AUTO_URLS } from '../config.js';
import { DEFAULT_AUTOMATIC_SCAN, DEFAULT_WATERMARK_DETECTION } from '../settings.js';

// Utility functions
function disableMenuItem(id) {
  chrome.contextMenus.update(id, { enabled: false }, () => {
    if (chrome.runtime.lastError) {
      Logger.error('Failed to disable menu item', {
        id,
        error: chrome.runtime.lastError.message,
      });
    } else {
      Logger.info('Menu item disabled', { id });
    }
  });
}

function enableMenuItem(id) {
  chrome.contextMenus.update(id, { enabled: true }, () => {
    if (chrome.runtime.lastError) {
      Logger.error('Failed to enable menu item', {
        id,
        error: chrome.runtime.lastError.message,
      });
    } else {
      Logger.info('Menu item enabled', { id });
    }
  });
}

function setExtensionIcon(status) {
  Logger.info('Setting status icon', { status });
  const path = chrome.runtime.getURL(`assets/icons/icon-${status}.png`);
  chrome.action.setIcon({ path }, () => {
    if (chrome.runtime.lastError) {
      Logger.error('Failed to set extension icon', { error: chrome.runtime.lastError.message });
    }
  });
}

const triggerInjectC2PAIndicator = async () => {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    chrome.storage.local.get(
      { activated: DEFAULT_AUTOMATIC_SCAN, lookForWatermark: DEFAULT_WATERMARK_DETECTION },
      async (result) => {
        const tabUrl = tabs[0]?.url;

        if (result.activated) {
          if (tabs.length > 0) {
            Logger.info(`Sending ${MSG_INJECT_C2PA_INDICATOR} to the active tab`);
            chrome.tabs.sendMessage(tabs[0].id, { type: MSG_INJECT_C2PA_INDICATOR });
          }
        }

        if (WHITELISTED_WM_AUTO_URLS.some((whitelistedUrl) => tabUrl.startsWith(whitelistedUrl))) {
          Logger.info('Tab URL is whitelisted for watermark detection');
          if (tabs.length > 0) {
            if (!result.activated) {
              Logger.info(`Sending ${MSG_INJECT_C2PA_INDICATOR} to the active tab`);
              chrome.tabs.sendMessage(tabs[0].id, { type: MSG_INJECT_C2PA_INDICATOR });
            }
            Logger.info(`Sending ${MSG_ENABLE_LOOK_FOR_WATERMARK} to the active tab`);
            chrome.tabs.sendMessage(tabs[0].id, { type: MSG_ENABLE_LOOK_FOR_WATERMARK });
          }
        } else if (result.lookForWatermark) {
          Logger.info('Watermark detection is enabled');
          if (tabs.length > 0) {
            Logger.info(`Sending ${MSG_ENABLE_LOOK_FOR_WATERMARK} to the active tab`);
            chrome.tabs.sendMessage(tabs[0].id, { type: MSG_ENABLE_LOOK_FOR_WATERMARK });
          }
        } else {
          Logger.info('Watermark detection is disabled');
          if (tabs.length > 0) {
            Logger.info(`Sending ${MSG_DISABLE_LOOK_FOR_WATERMARK} to the active tab`);
            chrome.tabs.sendMessage(tabs[0].id, { type: MSG_DISABLE_LOOK_FOR_WATERMARK });
          }
        }
      },
    );
  } catch (error) {
    Logger.error('Error while triggering C2PA indicator injection', { error: error.message });
  }
};

// Context Menu handling
function handleMediaVerification(info, tabs) {
  const messageTypeMap = {
    image: MSG_VERIFY_SINGLE_IMAGE,
    video: MSG_VERIFY_SINGLE_VIDEO,
    audio: MSG_VERIFY_SINGLE_AUDIO,
  };

  const messageType = messageTypeMap[info.mediaType] || MSG_GET_HTML_COMPONENT;
  Logger.info(`Sending message ${messageType} to content script`, { srcUrl: info.srcUrl });
  chrome.tabs.sendMessage(tabs[0].id, { type: messageType, srcUrl: info.srcUrl });
}

chrome.contextMenus.onClicked.addListener(async (info) => {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if ((tabs.length > 0) && (info.menuItemId === 'verifyImage')) {
      handleMediaVerification(info, tabs);
    }
  } catch (error) {
    Logger.error('Error handling context menu click', { error: error.message });
  }
});

// Message handling

// Set badge based on whether the extension is enabled or disabled
chrome.runtime.onInstalled.addListener(async () => {
  chrome.storage.local.get({ activated: DEFAULT_AUTOMATIC_SCAN }, (result) => {
    if (result.activated) {
      Logger.info('Extension installed and activated.');
      setExtensionIcon('on');
    } else {
      Logger.info('Extension installed but not activated.');
      setExtensionIcon('off');
    }
  });

  chrome.contextMenus.create({
    id: 'verifyImage',
    title: 'Verify Content Credentials',
    contexts: ['all'],
  });
});

const messageHandlers = {
  [MSG_PAGE_LOADED]: () => triggerInjectC2PAIndicator(),
  [MSG_DISABLE_RIGHT_CLICK]: () => disableMenuItem('verifyImage'),
  [MSG_ENABLE_RIGHT_CLICK]: () => enableMenuItem('verifyImage'),
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  Logger.info('Received message', { type: message.type });

  if (message?.type === MSG_GET_VERIFY_TRUST_SETTING) {
    chrome.storage.local.get({ verifyTrust: true }, (result) => {
      sendResponse({ verifyTrust: result.verifyTrust });
    });
    return true;
  }

  if (message?.type === MSG_GET_DIGIMARC_RESIZE_SETTING) {
    chrome.storage.local.get({ resizeDigimarcImages: false }, (result) => {
      if (chrome.runtime.lastError) {
        sendResponse({ error: chrome.runtime.lastError.message });
      } else {
        sendResponse({ resizeDigimarcImages: result.resizeDigimarcImages });
      }
    });
    return true;
  }

  // Route Trustmark messages to offscreen document
  if (message?.type === 'trustmark:runTrustmark') {
    Logger.debug('Routing Trustmark request to offscreen', { senderUrl: sender.url });
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        Logger.error('Trustmark offscreen call failed', { error: chrome.runtime.lastError.message });
        sendResponse({ error: chrome.runtime.lastError.message, watermark_present: false });
      } else {
        sendResponse(response);
      }
    });
    return true; // Async response
  }

  const handler = messageHandlers[message.type];
  if (handler) handler();
  return false;
});

// Initialize the extension offscreen document
const init = async () => {
  if (await chrome.offscreen.hasDocument()) {
    Logger.info('Offscreen document already exists');
    return;
  }
  Logger.info('Creating offscreen document');
  await chrome.offscreen.createDocument({
    url: 'offscreen/offscreen.html',
    reasons: [chrome.offscreen.Reason.DOM_PARSER],
    justification: 'Private DOM access to parse HTML',
  })
    .catch((error) => {
      Logger.error('Failed to create offscreen document', { error: error.message });
    });
  Logger.info('Offscreen document created');
};

init();

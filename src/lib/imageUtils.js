/* eslint-disable no-param-reassign */
/* eslint-disable no-undef */
import {
  HANDLE_IMG_THRESHOLD,
  MAXIMAL_ID_LENGTH,
  MINIMAL_IMAGE_SIZE_IN_PIXELS,
  MIN_DISTANCE_FROM_LEFT_BORDER_IN_PIXELS,
  WHITELISTED_WM_AUTO_URLS,
} from '../config.js';
import { DEFAULT_AUTOMATIC_SCAN, DEFAULT_WATERMARK_DETECTION } from '../settings.js';
import Logger from './logger.js';
// eslint-disable-next-line
import { getC2PAManifest } from './manifestUtils.js';

// Initialize an empty array to store the IDs of handled images
let handledMedias = [];
let intersectionObserver;
let visibleMedias = [];
const imageHasOverflow = {};

/**
 * Generate a random string of 10 characters.
 * This is useful for the ID generation.
 * Only using the src isn't reliable since you might have multiple times the same image on a page.
 * @param {HTMLImageElement} imageElement - The image element to generate the base ID for.
 * @returns {string} The generated base ID.
 */
function generateBaseId(imageElement) {
  const randomString = Math.random().toString(36).substring(2, 12);
  const src = imageElement.src.length < MAXIMAL_ID_LENGTH ? imageElement.src
    : imageElement.src.substring(imageElement.src.length - (MAXIMAL_ID_LENGTH - 1));
  return `c2pa-${src}-${randomString}`;
}

/**
 * Create the C2PA indicator web component.
 * @param {string} baseId - The base ID to use for the C2PA components.
 * @returns {HTMLElement} The created C2PA popover element.
 */
export function createC2PAComponents(baseId) {
  const caiPopover = document.createElement('c2pa-popover');
  Logger.info('Creating popover', { caiPopover, library: 'c2pa-ui' });

  caiPopover.id = `popover-${baseId}`;
  caiPopover.interactive = true;
  caiPopover.style.position = 'absolute';
  caiPopover.style.top = '10px';
  caiPopover.style.right = '10px';

  const caiIndicator = document.createElement('c2pa-indicator');
  caiIndicator.id = `indicator-${baseId}`;
  caiIndicator.slot = 'trigger';

  const caiManifestSummary = document.createElement('c2pa-manifest-summary');
  caiManifestSummary.id = `manifest-${baseId}`;
  caiManifestSummary.slot = 'content';

  caiPopover.appendChild(caiIndicator);
  caiPopover.appendChild(caiManifestSummary);

  return caiPopover;
}

/**
 * Removes all popover, indicator, and manifest-summary elements from the document
 * body that are not associated with any handled images.
 */
export function removeCaiComponents() {
  const popoverElements = document.body.querySelectorAll('c2pa-popover, cai-popover-dm-plugin');
  const indicatorElements = document.body.querySelectorAll('c2pa-indicator, cai-indicator-dm-plugin');
  const manifestSummaryElements = document.body.querySelectorAll('c2pa-manifest-summary, cai-manifest-summary-dm-plugin');

  popoverElements.forEach((element) => {
    if (!handledMedias.map((id) => `popover-${id}`).includes(element.id)) {
      element.remove();
    }
  });

  indicatorElements.forEach((element) => {
    if (!handledMedias.map((id) => `indicator-${id}`).includes(element.id)) {
      element.remove();
    }
  });

  manifestSummaryElements.forEach((element) => {
    if (!handledMedias.map((id) => `manifest-${id}`).includes(element.id)) {
      element.remove();
    }
  });
}

function toDataURL(url, callback) {
  const xhr = new XMLHttpRequest();
  const fail = (reason) => {
    Logger.warn('Could not capture original media bytes', { url, reason });
    callback(null);
  };
  xhr.onload = () => {
    if (xhr.status < 200 || xhr.status >= 300) {
      fail(`HTTP ${xhr.status}`);
      return;
    }
    const reader = new FileReader();
    reader.onloadend = () => {
      callback(reader.result);
    };
    reader.onerror = () => fail('FileReader error');
    reader.readAsDataURL(xhr.response);
  };
  xhr.onerror = () => fail('network error');
  xhr.onabort = () => fail('aborted');
  xhr.open('GET', url);
  xhr.responseType = 'blob';
  xhr.send();
}

/**
 * Converts the source of an image to a data URL and returns a Promise that resolves with the data
 * URL of the original (not re-encoded) bytes, or null when they cannot be retrieved.
 *
 * @param {HTMLImageElement} image - The image element to convert.
 * @returns {Promise<string|null>} A Promise that resolves with the data URL of the image.
 */
function setImageDataURI(image) {
  const sourceUrl = image.currentSrc || image.src;
  const promise = new Promise((resolve) => {
    toDataURL(sourceUrl, (dataUrl) => {
      resolve(dataUrl);
    });
  });

  return promise;
}

/**
 * Creates a new div element to act as a container for icons.
 * The container is positioned fixed and stretched across the entire window.
 * The container is inserted as the first child of the body.
 * @returns {HTMLDivElement} The created icon container.
 */
function createIconContainer() {
  const iconContainer = document.createElement('div');
  iconContainer.id = 'icon-container';

  // Set the position to fixed and stretch the container across the entire window
  iconContainer.style.position = 'fixed';
  iconContainer.style.top = '0';
  iconContainer.style.bottom = '0';
  iconContainer.style.left = '0';
  iconContainer.style.right = '0';
  iconContainer.style.zIndex = '2147483647'; // max z-index value

  // MODIFIED: Set pointer-events to none to allow clicks to pass through the layer
  iconContainer.style.pointerEvents = 'none';

  // Insert the iconContainer as the first child of the body
  document.body.insertBefore(iconContainer, document.body.firstChild);

  return iconContainer;
}

function getVisibleRect(element) {
  if (imageHasOverflow[element.getAttribute('c2paId')] === 'false') {
    return element.getBoundingClientRect();
  }

  const c2paId = element.getAttribute('c2paId');

  const rect = element.getBoundingClientRect();
  const visibleRect = {};
  visibleRect.width = rect.width;
  visibleRect.height = rect.height;
  visibleRect.left = rect.left;
  visibleRect.right = rect.right;
  visibleRect.top = rect.top;
  visibleRect.bottom = rect.bottom;

  let flag = 'false';

  while (element.parentElement) {
    element = element.parentElement;
    const parentRect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);

    if (style.overflow === 'hidden' || style.overflowX === 'hidden') {
      flag = 'true';
      visibleRect.left = Math.max(visibleRect.left, parentRect.left);
      visibleRect.right = Math.min(visibleRect.right, parentRect.right);
    }

    if (style.overflow === 'hidden' || style.overflowY === 'hidden') {
      flag = 'true';
      visibleRect.top = Math.max(visibleRect.top, parentRect.top);
      visibleRect.bottom = Math.min(visibleRect.bottom, parentRect.bottom);
    }
  }

  visibleRect.width = visibleRect.right - visibleRect.left;
  visibleRect.height = visibleRect.bottom - visibleRect.top;

  imageHasOverflow[c2paId] = flag;

  return visibleRect;
}

/**
 * Determines the appropriate side for popover placement relative to the given element.
 *
 * This function calculates the position of an element on the screen and decides
 * whether a popover should appear on the right or left side of the element.
 * It ensures that the popover does not appear too close to the left border of the window.
 *
 * @param {HTMLElement} element - The HTML element for which the popover placement is determined.
 * @returns {string} Returns 'right' if the element is too close to the left border of the window,
 *                   otherwise returns 'left' as the default placement side.
 */
function determinePopoverPlacementSide(element) {
  const rect = getVisibleRect(element);

  // Check if the top left corner of the element is too close to the left border of the window
  if (rect.right < MIN_DISTANCE_FROM_LEFT_BORDER_IN_PIXELS) {
    return 'right';
  }
  return 'left'; // Default placement
}

/**
 * Adds an icon for the given image.
 *
 * @param {HTMLImageElement} image - The image to add the icon for.
 * @param {string} baseId - The base ID to use for the icon's ID.
 */
export const addIconForImage = (image, baseId) => {
  try {
    const iconContainer = document.getElementById('icon-container');
    // Create the icon and set its position to absolute
    const iconElement = document.createElement('div');
    iconElement.id = `icon-${baseId}`;
    iconElement.style.position = 'absolute';
    const rect = getVisibleRect(image);
    iconElement.style.top = `${rect.top}px`;
    iconElement.style.right = `${window.innerWidth - rect.right}px`;
    iconElement.style.pointerEvents = 'auto';

    const caiPopover = createC2PAComponents(baseId);
    caiPopover.placement = determinePopoverPlacementSide(image);
    iconElement.appendChild(caiPopover);

    iconElement.addEventListener('mouseenter', () => {
      caiPopover.placement = determinePopoverPlacementSide(image);
    });

    // Add the icon to the icon container
    iconContainer.appendChild(iconElement);
  } catch (e) { /* empty */ }
};

/**
 * Prepares and handles an image.
 *
 * Checks if an icon container exists and creates one if not. Generates a base ID for the image
 * and adds an icon for it.
 * Assigns the base ID to the image and adds it to the handledMedias array. Sets the crossorigin
 * attribute of the image to 'anonymous'.
 * If the image is not yet loaded, sets an onload event handler to set the image's data URI and
 * get its C2PA manifest when it loads.
 * If the image is already loaded, sets the image's data URI and gets its C2PA manifest immediately.
 *
 * @param {HTMLImageElement} image - The image to prepare and handle.
 */
function prepareAndHandleImage(imageElement, singleImageVerification, lookForWatermark) {
  let iconContainer = document.getElementById('icon-container');
  if (!iconContainer) {
    iconContainer = createIconContainer();
  }
  const baseId = generateBaseId(imageElement);

  // Add an id to the image
  imageElement.setAttribute('c2paId', baseId);
  // imageElement.id = baseId;
  handledMedias.push(baseId);

  // Convert to dataURI in case the src is not accessible
  // imageElement.setAttribute('crossorigin', 'anonymous');

  if (!imageElement.complete) {
    imageElement.onload = () => { // we make sure image is loaded to get access to it
      setImageDataURI(imageElement).then((imageDataURI) => {
        imageElement.dataURI = imageDataURI;
        getC2PAManifest(imageElement, addIconForImage, singleImageVerification, lookForWatermark);
      });
    };
    return;
  }

  setImageDataURI(imageElement).then((imageDataURI) => {
    imageElement.dataURI = imageDataURI;
    getC2PAManifest(imageElement, addIconForImage, singleImageVerification, lookForWatermark);
  });
}

function prepareAndHandleVideo(videoElement, singleImageVerification, lookForWatermark) {
  let iconContainer = document.getElementById('icon-container');
  if (!iconContainer) {
    iconContainer = createIconContainer();
  }
  const baseId = generateBaseId(videoElement);
  videoElement.setAttribute('c2paId', baseId);
  // videoElement.id = baseId;
  handledMedias.push(baseId);

  if (!videoElement.src) {
    const sourceElement = videoElement.querySelector('source');
    if (sourceElement) {
      const src = sourceElement.getAttribute('src');
      videoElement.src = src;
    }
  }

  setImageDataURI(videoElement).then((imageDataURI) => {
    videoElement.dataURI = imageDataURI;
    getC2PAManifest(videoElement, addIconForImage, singleImageVerification, lookForWatermark);
  });
}

function prepareAndHandleAudio(audioElement, singleImageVerification, lookForWatermark) {
  let iconContainer = document.getElementById('icon-container');
  if (!iconContainer) {
    iconContainer = createIconContainer();
  }
  const baseId = generateBaseId(audioElement);
  audioElement.setAttribute('c2paId', baseId);
  // videoElement.id = baseId;
  handledMedias.push(baseId);

  Logger.info('Audio element', audioElement);
  Logger.info('Base ID', baseId);

  if (!audioElement.src) {
    const sourceElement = audioElement.querySelector('source');
    Logger.info('Audio Source', sourceElement);

    if (sourceElement) {
      sourceElement.setAttribute('c2paId', baseId);
      setImageDataURI(sourceElement).then((imageDataURI) => {
        sourceElement.dataURI = imageDataURI;
        getC2PAManifest(sourceElement, addIconForImage, singleImageVerification, lookForWatermark);
      });
    }
  } else {
    setImageDataURI(audioElement).then((imageDataURI) => {
      audioElement.dataURI = imageDataURI;
      getC2PAManifest(audioElement, addIconForImage, singleImageVerification, lookForWatermark);
    });
  }
}

function showElementAndDescendants(element) {
  const caiIndicator = document.getElementById(
    `indicator-${element.getAttribute('c2paId')}`,
  );
  if (caiIndicator?.classList.contains('manifest-loaded')) {
    caiIndicator.style.visibility = 'visible';
  }
}

function hideElementAndDescendants(element) {
  const caiIndicator = document.getElementById(
    `indicator-${element.getAttribute('c2paId')}`,
  );
  caiIndicator.style.visibility = 'hidden';
}

const adjustIconPosition = (image) => {
  const icon = document.getElementById(`icon-${image.getAttribute('c2paId')}`);

  if (icon) {
    const rect = getVisibleRect(image);
    icon.style.top = `${rect.top}px`;
    icon.style.right = `${window.innerWidth - rect.right}px`;
  }
};

const makeIconInvisible = (image) => {
  visibleMedias = visibleMedias.filter((img) => img !== image);
  const icon = document.getElementById(`icon-${image.getAttribute('c2paId')}`);
  if (icon) {
    hideElementAndDescendants(image);
  }
};

// Function to place icon correctly on top of each visible image
function updateIcons() {
  visibleMedias.forEach(adjustIconPosition);
  requestAnimationFrame(updateIcons); // Sync with browser paint cycle for smooth scrolling
}

requestAnimationFrame(updateIcons); // Start the animation loop

/**
 * Filter images based on size.
 * @param {HTMLImageElement[]} imageElements - The array of image elements to filter.
 * @returns {HTMLImageElement[]} The filtered array of image elements.
 */
function filterImages(imageElements) {
  return imageElements.filter((imageElement) => {
    // Check if the area of the image is not less than 15000 pixels
    const rect = getVisibleRect(imageElement);
    const area = rect.width * rect.height;
    const isLargeEnough = area >= MINIMAL_IMAGE_SIZE_IN_PIXELS;
    return isLargeEnough;
  });
}

/**
 * Handle a single image.
 * @param {HTMLElement} imageElement - The image element to handle.
 *
 */
export function handleSingleImage(imageElement, singleImageVerification, lookForWatermark) {
  if (imageElement && !handledMedias.includes(imageElement.getAttribute('c2paId'))) {
    prepareAndHandleImage(imageElement, singleImageVerification, lookForWatermark);
    visibleMedias.push(imageElement);
  }
}

export function handleSingleVideo(videoElement, singleImageVerification, lookForWatermark) {
  if (videoElement && !handledMedias.includes(videoElement.getAttribute('c2paId'))) {
    prepareAndHandleVideo(videoElement, singleImageVerification, lookForWatermark);
    visibleMedias.push(videoElement);
  }
}

export function handleSingleAudio(audioElement, singleImageVerification, lookForWatermark) {
  if (audioElement && !handledMedias.includes(audioElement.getAttribute('c2paId'))) {
    prepareAndHandleAudio(audioElement, singleImageVerification, lookForWatermark);
    visibleMedias.push(audioElement);
  }
}

/**
 * Handle images that are loaded later.
 * This function will find all image elements on the page and call `prepareAndHandleImage`
 * for each one.
 * It also sets up a MutationObserver to handle images that are added to the DOM
 * after the initial page load.
 */
async function handleImages() {
  // filter images based on size
  const imageElements = Array.from(document.querySelectorAll('img')).filter((img) => !handledMedias.includes(img.getAttribute('c2paId')));

  const filteredImageElements = filterImages(imageElements);

  intersectionObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      chrome.storage.local.get({
        activated: DEFAULT_AUTOMATIC_SCAN,
        lookForWatermark: DEFAULT_WATERMARK_DETECTION,
      }, (result) => {
        removeCaiComponents();

        // If the image is intersecting the viewport and the plugin status is still O
        if (entry.isIntersecting
          && WHITELISTED_WM_AUTO_URLS.some(
            (whitelistedUrl) => window.location.href.startsWith(whitelistedUrl),
          )
        ) {
          if (!handledMedias.includes(entry.target.getAttribute('c2paId'))) {
            // If the image is already loaded, call the function directly
            if (entry.target.complete) {
              prepareAndHandleImage(entry.target, false, true);
            } else {
              // Otherwise, add the onload event listener
              entry.target.onload = () => {
                prepareAndHandleImage(entry.target, false, true);
              };
            }
          }
        } else if (entry.isIntersecting && result.activated) {
          // If the image is intersecting the viewport and the plugin status is still ON

          // If the image is not in the handled list
          if (!handledMedias.includes(entry.target.getAttribute('c2paId'))) {
            // If the image is already loaded, call the function directly
            if (entry.target.complete) {
              prepareAndHandleImage(entry.target, false, result.lookForWatermark);
            } else {
              // Otherwise, add the onload event listener
              entry.target.onload = () => {
                prepareAndHandleImage(entry.target, false, result.lookForWatermark);
              };
            }
          }
        }

        if (entry.isIntersecting) {
          // The image is visible, add it to the list if it's not already there
          if (!visibleMedias.includes(entry.target)) {
            visibleMedias.push(entry.target);
            showElementAndDescendants(entry.target);
          }
        } else if (visibleMedias.includes(entry.target)) {
          // The image is not visible, remove it from the list
          makeIconInvisible(entry.target);
        }
      });
    });
  }, {
    rootMargin: '0px',
    threshold: HANDLE_IMG_THRESHOLD, // as soon as 20% of the image is visible, we trigger the flow
  });

  // Observe each image element
  filteredImageElements.forEach((imageElement) => {
    intersectionObserver.observe(imageElement);
  });
}

function handleVideos() {
  const videoElements = Array.from(document.querySelectorAll('video')).filter((video) => !handledMedias.includes(video.getAttribute('c2paId')));

  const filteredVideoElements = filterImages(videoElements);

  intersectionObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      chrome.storage.local.get({
        activated: DEFAULT_AUTOMATIC_SCAN,
        lookForWatermark: DEFAULT_WATERMARK_DETECTION,
      }, (result) => {
        removeCaiComponents();
        if (entry.isIntersecting
          && WHITELISTED_WM_AUTO_URLS.some(
            (whitelistedUrl) => window.location.href.startsWith(whitelistedUrl),
          )
        ) {
          if (!handledMedias.includes(entry.target.getAttribute('c2paId'))) {
            prepareAndHandleVideo(entry.target, false, true);
          }
        } else if (entry.isIntersecting && result.activated) {
          // If the image is not in the handled list
          if (!handledMedias.includes(entry.target.getAttribute('c2paId'))) {
            prepareAndHandleVideo(entry.target, false, result.lookForWatermark);
          }
        }

        if (entry.isIntersecting) {
          // The image is visible, add it to the list if it's not already there
          if (!visibleMedias.includes(entry.target)) {
            visibleMedias.push(entry.target);
            showElementAndDescendants(entry.target);
          }
        } else if (visibleMedias.includes(entry.target)) {
          // The image is not visible, remove it from the list
          makeIconInvisible(entry.target);
        }
      });
    });
  }, {
    rootMargin: '0px',
    threshold: HANDLE_IMG_THRESHOLD, // as soon as 20% of the video is visible, we trigger the flow
  });

  // Observe each image element
  filteredVideoElements.forEach((videoElement) => {
    intersectionObserver.observe(videoElement);
  });
}

function handleAudios() {
  const audioElements = Array.from(document.querySelectorAll('audio')).filter((audio) => !handledMedias.includes(audio.getAttribute('c2paId')));

  const filteredAudioElements = filterImages(audioElements);

  intersectionObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      chrome.storage.local.get({
        activated: DEFAULT_AUTOMATIC_SCAN,
        lookForWatermark: DEFAULT_WATERMARK_DETECTION,
      }, (result) => {
        removeCaiComponents();
        // If the image is intersecting the viewport and the plugin status is still ON
        if (entry.isIntersecting && result.activated) {
          // If the image is not in the handled list
          if (!handledMedias.includes(entry.target.getAttribute('c2paId'))) {
            prepareAndHandleAudio(entry.target, false, result.lookForWatermark);
          }
        }

        if (entry.isIntersecting) {
          // The image is visible, add it to the list if it's not already there
          if (!visibleMedias.includes(entry.target)) {
            visibleMedias.push(entry.target);
            showElementAndDescendants(entry.target);
          }
        } else if (visibleMedias.includes(entry.target)) {
          // The image is not visible, remove it from the list
          makeIconInvisible(entry.target);
        }
      });
    });
  }, {
    rootMargin: '0px',
    threshold: HANDLE_IMG_THRESHOLD, // as soon as 20% of the video is visible, we trigger the flow
  });

  // Observe each image element
  filteredAudioElements.forEach((audioElement) => {
    intersectionObserver.observe(audioElement);
  });
}

/**
 * Adds C2PA indicators to image components on the webpage and sets up a timer
 * to handle newly added images dynamically.
 */
export function addC2PAIndicatorOnImgComponents() {
  handleImages();

  // Using a mutationObserver to handle
  setInterval(() => {
    handleImages();
  }, 1000);
}

export function addC2PAIndicatorOnVideoComponents() {
  handleVideos();

  // Using a mutationObserver to handle
  setInterval(() => {
    handleVideos();
  }, 1000);
}

export function addC2PAIndicatorOnAudioComponents() {
  handleAudios();

  // Using a mutationObserver to handle
  setInterval(() => {
    handleAudios();
  }, 1000);
}

export function addC2PAIndicatorOnAllComponents() {
  addC2PAIndicatorOnImgComponents();
  addC2PAIndicatorOnVideoComponents();
  addC2PAIndicatorOnAudioComponents();
}

/**
 * Revert the changes made to the images in the handledMedias list.
 */
export function removeC2PAIndicatorOnImgComponents() {
  handledMedias.forEach((id) => {
    // Find the original image
    // const image = document.getElementById(id);
    const image = document.querySelector(`img[c2paId="${id}"]`);

    if (image) {
      // Remove the special component
      const c2paComponent = document.getElementById(`popover-${id}`);
      if (c2paComponent && c2paComponent.parentNode) {
        c2paComponent.parentNode.remove();
      }
    }
  });

  // Stop observing the image to avoid adding the components again
  intersectionObserver?.disconnect();

  // Clear the handledMedias list
  // handledMedias = [];
  // visibleMedias = []; //done in removeC2PAIndicatorOnAudioComponents();
}

export function removeC2PAIndicatorOnVideoComponents() {
  handledMedias.forEach((id) => {
    // Find the original image
    // const image = document.getElementById(id);
    const video = document.querySelector(`video[c2paId="${id}"]`);

    if (video) {
      // Remove the special component
      const c2paComponent = document.getElementById(`popover-${id}`);
      if (c2paComponent && c2paComponent.parentNode) {
        c2paComponent.parentNode.remove();
      }
    }
  });

  // Stop observing the image to avoid adding the components again
  intersectionObserver?.disconnect();

  // Clear the handledMedias list
  // handledMedias = [];
  // visibleMedias = []; // done in removeC2PAIndicatorOnAudioComponents();
}

export function removeC2PAIndicatorOnAudioComponents() {
  handledMedias.forEach((id) => {
    // Find the original image
    // const image = document.getElementById(id);
    const image = document.querySelector(`audio[c2paId="${id}"]`);

    if (image) {
      // Remove the special component
      const c2paComponent = document.getElementById(`popover-${id}`);
      if (c2paComponent && c2paComponent.parentNode) {
        c2paComponent.parentNode.remove();
      }
    }
  });

  // Stop observing the image to avoid adding the components again
  intersectionObserver?.disconnect();

  // Clear the handledMedias list
  handledMedias = [];
  visibleMedias = [];
}

export function removeC2PAIndicatorOnAllComponents() {
  removeC2PAIndicatorOnImgComponents();
  removeC2PAIndicatorOnVideoComponents();
  removeC2PAIndicatorOnAudioComponents();
}

/**
 * Converts an image blob to a data URI
 * @param {*} blob
 * @returns
 */
export async function convertBlobToDataURL(blob) {
  const reader = new FileReader();
  const promise = new Promise((resolve, reject) => {
    reader.onload = () => {
      resolve(reader.result);
    };
    reader.onerror = (error) => {
      reject(error);
    };
    reader.readAsDataURL(blob);
  });
  return promise;
}

/**
 * Converts a data URL to a Blob object.
 *
 * @param {string} dataURI - The data URL to convert.
 * @returns {Promise<Blob>} A Promise that resolves with the Blob object.
 */
export async function convertDataURLtoBlob(dataURI) {
  const res = await fetch(dataURI);
  return res.blob();
}

/**
 * Checks if an image url is accessible by using a HEAD request
 * @param {*} image
 * @returns
 */
export async function isImageAccessible(imageURL) {
  let isAccessible = false;
  if (imageURL.startsWith('http')) {
    try {
      const response = await fetch(imageURL, { method: 'HEAD' });
      if (response.status === 200) {
        // The URL is accessible.
        isAccessible = true;
      } else {
        // The URL is not accessible.
        isAccessible = false;
      }
    } catch (exception) {
      isAccessible = false;
    }
  }

  if (imageURL.startsWith('blob')) {
    Logger.info(`Image ${imageURL} is a blob, marking as not accessible`);
    isAccessible = false;
  }
  return isAccessible;
}

// Function to compare dimensions within a certain percentage difference
function isDimensionSimilar(dim1, dim2, percentage) {
  const diff = Math.abs(dim1 - dim2);
  const allowedDiff = (percentage / 100) * ((dim1 + dim2) / 2);
  return diff <= allowedDiff;
}

// Function to find the largest image within the given element
export function findLargestImage(element) {
  const images = element.getElementsByTagName('img'); // Get all image elements
  let largestImage = null;
  let maxArea = 0;

  for (let i = 0; i < images.length; i += 1) {
    const img = images[i];
    const rect = getVisibleRect(img);
    const area = rect.width * rect.height; // Calculate the area of the image

    // Update the largestImage if this image has a larger area
    if (area > maxArea) {
      largestImage = img;
      maxArea = area;
    }
  }

  return largestImage; // This will be null if no images are found
}

export function getMatchingParent(element) {
  let currentElement = element;

  while (currentElement.parentNode) {
    const parentElement = currentElement.parentNode;

    // Get dimensions of the current and parent elements
    const currentRect = getVisibleRect(currentElement);
    const parentRect = getVisibleRect(parentElement);

    if (isDimensionSimilar(currentRect.width, parentRect.width, 10)
      && isDimensionSimilar(currentRect.height, parentRect.height, 10)) {
      Logger.info('Found matching parent', { parentElement });
      currentElement = parentElement;
    } else {
      Logger.warn('No matching parent found.');
      break;
    }

    // In case of reaching the top of the DOM without finding a match
    if (currentElement === document.body || currentElement === document.documentElement) {
      Logger.warn('Reached the top of the DOM. No matching parent found.');
      break;
    }
  }

  return currentElement;
}

export async function getBase64FromUrl(url) {
  const response = await fetch(url);
  const blob = await response.blob();

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result); // e.g. data:image/png;base64,iVBOR...
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export async function getBase64FromBlob(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result); // e.g. data:image/png;base64,iVBOR...
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export async function resizeImageBlob(blob, maxDimension) {
  // Step 1: Check if the Blob is an image
  if (!blob.type.startsWith('image/')) {
    throw new Error('The provided Blob is not an image!');
  }

  // Step 2: Load the Blob as an Image
  const imageUrl = URL.createObjectURL(blob);
  const img = new Image();

  // Wait for the image to load
  try {
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = imageUrl;
    });
  } finally {
    URL.revokeObjectURL(imageUrl);
  }

  // Step 3: Resize the Image
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');

  // Calculate the new dimensions
  let { width } = img;
  let { height } = img;

  if (width > height) {
    if (width > maxDimension) {
      height = (height * maxDimension) / width;
      width = maxDimension;
    }
  } else if (height > maxDimension) {
    width = (width * maxDimension) / height;
    height = maxDimension;
  }

  // Set canvas dimensions and draw the resized image
  canvas.width = width;
  canvas.height = height;
  ctx.drawImage(img, 0, 0, width, height);

  // Convert the canvas back to a Blob
  return new Promise((resolve) => {
    canvas.toBlob(
      (resizedBlob) => {
        resolve(resizedBlob);
      },
      blob.type, // Keep the same MIME type as the original image
      1.0, // High-quality compression
    );
  });
}

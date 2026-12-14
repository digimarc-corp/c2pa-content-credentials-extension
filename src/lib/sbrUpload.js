/**
 * Helpers for uploading media to the Digimarc SBR /matches/byContent endpoint.
 *
 * Original bytes are preserved unless image resizing is explicitly requested.
 */

export class OriginalMediaUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'OriginalMediaUnavailableError';
  }
}

const DATA_URL_PATTERN = /^data:([^,]*?),(.*)$/s;

/**
 * Decodes a data URL into a File containing the exact original bytes.
 *
 * @param {string|null|undefined} dataUrl - Data URL captured from the original network response.
 * @param {string} filename - Filename used for the multipart part.
 * @returns {File}
 * @throws {OriginalMediaUnavailableError} When the original bytes were not captured or are unusable.
 */
export function dataUrlToOriginalFile(dataUrl, filename) {
  if (typeof dataUrl !== 'string' || dataUrl.length === 0) {
    throw new OriginalMediaUnavailableError('Original media bytes are not available');
  }

  const match = DATA_URL_PATTERN.exec(dataUrl);
  if (!match) {
    throw new OriginalMediaUnavailableError('Original media is not a valid data URL');
  }

  const [, meta, payload] = match;
  const metaParts = meta.split(';');
  const isBase64 = metaParts.slice(1).some((part) => part.trim().toLowerCase() === 'base64');
  const mime = metaParts[0].trim() || 'application/octet-stream';

  let bytes;
  if (isBase64) {
    let binary;
    try {
      binary = atob(payload);
    } catch (error) {
      throw new OriginalMediaUnavailableError('Original media data URL has invalid base64 payload');
    }
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(payload));
  }

  if (bytes.length === 0) {
    throw new OriginalMediaUnavailableError('Original media is empty');
  }

  return new File([bytes], filename, { type: mime });
}

/**
 * Optionally resize an image before upload; other media is always left unchanged.
 *
 * @param {File} file - Original media.
 * @param {Function|null} resizeImage - Image resizing function, or null to preserve original bytes.
 * @returns {Promise<File>}
 */
export async function prepareDigimarcUpload(file, resizeImage = null) {
  if (!resizeImage || !file.type.startsWith('image/')) return file;

  const resized = await resizeImage(file);
  if (!resized || !resized.type.startsWith('image/')) {
    throw new Error('Failed to resize image for Digimarc SBR upload');
  }
  return new File([resized], file.name, { type: resized.type });
}

/**
 * Builds the fetch options for a /matches/byContent multipart upload.
 *
 * @param {Blob} file - Original media bytes.
 * @param {string} callerId - SBR bearer token.
 * @returns {RequestInit}
 */
export function buildMatchesByContentRequest(file, callerId) {
  const data = new FormData();
  data.append('file', file);
  return {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${callerId}`,
    },
    body: data,
    redirect: 'follow',
  };
}

export function extractSuccessStatuses(manifestStore) {
  if (Array.isArray(manifestStore?.validation_results?.activeManifest?.success)) {
    return manifestStore.validation_results.activeManifest.success;
  }

  if (Array.isArray(manifestStore?.validation_status)) {
    return manifestStore.validation_status.filter((status) => status.success === true);
  }

  return [];
}

export function hasStatusCode(statuses, code) {
  return Array.isArray(statuses) && statuses.some((entry) => entry?.code === code);
}

export function isTimestampTrusted(manifestStore, verifyTrust) {
  if (!verifyTrust) return false;

  const successes = extractSuccessStatuses(manifestStore);
  const results = manifestStore?.validation_results?.activeManifest;
  const issues = [
    ...(Array.isArray(results?.failure) ? results.failure : []),
    ...(Array.isArray(results?.informational) ? results.informational : []),
    ...(Array.isArray(manifestStore?.validation_status)
      ? manifestStore.validation_status.filter((status) => status.success !== true)
      : []),
  ];

  return hasStatusCode(successes, 'timeStamp.validated')
    && hasStatusCode(successes, 'timeStamp.trusted')
    && !issues.some((entry) => typeof entry?.code === 'string' && entry.code.startsWith('timeStamp.'));
}

/** The multipart upload no longer exists (aborted or already completed). */
export class StorageNoSuchUploadError extends Error {
  constructor(cause?: unknown) {
    super('Multipart upload does not exist', { cause });
    this.name = 'StorageNoSuchUploadError';
  }
}

/** The part list sent to complete a multipart upload was rejected. */
export class StorageInvalidPartsError extends Error {
  constructor(cause?: unknown) {
    super('Multipart upload parts were rejected by the storage', { cause });
    this.name = 'StorageInvalidPartsError';
  }
}

const INVALID_PARTS_ERROR_NAMES = new Set([
  'InvalidPart',
  'InvalidPartOrder',
  'EntityTooSmall',
]);

function errorName(error: unknown): string | undefined {
  return error instanceof Error ? error.name : undefined;
}

/**
 * Translates S3 SDK errors into storage-module errors. Errors without a
 * module-level meaning are returned unchanged.
 */
export function translateStorageError(error: unknown): unknown {
  const name = errorName(error);
  if (name === 'NoSuchUpload') {
    return new StorageNoSuchUploadError(error);
  }
  if (name !== undefined && INVALID_PARTS_ERROR_NAMES.has(name)) {
    return new StorageInvalidPartsError(error);
  }
  return error;
}

export function isNotFoundError(error: unknown): boolean {
  const name = errorName(error);
  return name === 'NotFound' || name === 'NoSuchKey';
}

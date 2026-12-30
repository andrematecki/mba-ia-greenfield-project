export abstract class DomainException extends Error {
  constructor(
    public readonly errorCode: string,
    public readonly httpStatus: number,
    message: string,
  ) {
    super(message);
    this.name = this.constructor.name;
  }
}

export class EmailAlreadyExistsException extends DomainException {
  constructor() {
    super('EMAIL_ALREADY_EXISTS', 409, 'Email is already registered');
  }
}

export class InvalidCredentialsException extends DomainException {
  constructor() {
    super('INVALID_CREDENTIALS', 401, 'Invalid email or password');
  }
}

export class EmailNotConfirmedException extends DomainException {
  constructor() {
    super('EMAIL_NOT_CONFIRMED', 403, 'Email address has not been confirmed');
  }
}

export class InvalidTokenException extends DomainException {
  constructor() {
    super('INVALID_TOKEN', 401, 'Token is invalid');
  }
}

export class TokenExpiredException extends DomainException {
  constructor() {
    super('TOKEN_EXPIRED', 401, 'Token has expired');
  }
}

export class TokenReuseDetectedException extends DomainException {
  constructor() {
    super(
      'TOKEN_REUSE_DETECTED',
      401,
      'Token reuse detected — all sessions revoked',
    );
  }
}

export class UnsupportedVideoFormatException extends DomainException {
  constructor() {
    super(
      'UNSUPPORTED_VIDEO_FORMAT',
      422,
      'Only MP4 (video/mp4) and WebM (video/webm) files are accepted, with matching extension and content type',
    );
  }
}

export class UploadTooLargeException extends DomainException {
  constructor(maxBytes: number) {
    super(
      'UPLOAD_TOO_LARGE',
      422,
      `File size exceeds the maximum of ${maxBytes} bytes`,
    );
  }
}

export class VideoNotFoundException extends DomainException {
  constructor() {
    super('VIDEO_NOT_FOUND', 404, 'Video not found');
  }
}

export class VideoAccessDeniedException extends DomainException {
  constructor() {
    super(
      'VIDEO_ACCESS_DENIED',
      403,
      'Only the owner of the video channel can access this resource',
    );
  }
}

export class UploadAlreadyCompletedException extends DomainException {
  constructor() {
    super(
      'UPLOAD_ALREADY_COMPLETED',
      409,
      'The upload of this video has already been completed',
    );
  }
}

export class UploadIncompleteException extends DomainException {
  constructor() {
    super(
      'UPLOAD_INCOMPLETE',
      422,
      'The storage rejected the list of parts: a part is missing, has an invalid ETag or is below the minimum size',
    );
  }
}

export class UploadSizeMismatchException extends DomainException {
  constructor(expectedBytes: number, actualBytes: number) {
    super(
      'UPLOAD_SIZE_MISMATCH',
      422,
      `Uploaded file has ${actualBytes} bytes but ${expectedBytes} bytes were declared`,
    );
  }
}

export class UploadNotCompletedException extends DomainException {
  constructor() {
    super(
      'UPLOAD_NOT_COMPLETED',
      409,
      'The upload of this video has not been completed yet',
    );
  }
}

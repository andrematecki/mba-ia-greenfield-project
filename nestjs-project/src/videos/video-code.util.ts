import { randomBytes } from 'crypto';

// 8 random bytes → 11 base64url chars (64 bits of entropy, no padding).
const CODE_BYTES = 8;

export const VIDEO_CODE_PATTERN = /^[A-Za-z0-9_-]{11}$/;

export function generateVideoCode(): string {
  return randomBytes(CODE_BYTES).toString('base64url');
}

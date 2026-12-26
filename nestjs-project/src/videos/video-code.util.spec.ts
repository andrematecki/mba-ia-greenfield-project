import { VIDEO_CODE_PATTERN, generateVideoCode } from './video-code.util';

describe('generateVideoCode', () => {
  it('returns an 11-char base64url code matching VIDEO_CODE_PATTERN', () => {
    for (let i = 0; i < 200; i++) {
      const code = generateVideoCode();
      expect(code).toHaveLength(11);
      expect(code).toMatch(VIDEO_CODE_PATTERN);
    }
  });

  it('returns distinct codes across calls', () => {
    const codes = new Set(
      Array.from({ length: 1000 }, () => generateVideoCode()),
    );
    expect(codes.size).toBe(1000);
  });
});

describe('VIDEO_CODE_PATTERN', () => {
  it('rejects codes with the wrong length or non-base64url chars', () => {
    expect(VIDEO_CODE_PATTERN.test('abc')).toBe(false);
    expect(VIDEO_CODE_PATTERN.test('abcdefghijkl')).toBe(false);
    expect(VIDEO_CODE_PATTERN.test('abcde+ghij/')).toBe(false);
  });
});

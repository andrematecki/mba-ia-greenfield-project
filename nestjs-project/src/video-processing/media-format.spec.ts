import { isSupportedMedia } from './media-format';
import type { MediaProbe } from './media.service';

const MP4_FORMAT = 'mov,mp4,m4a,3gp,3g2,mj2';
const WEBM_FORMAT = 'matroska,webm';

function probe(
  formatName: string,
  videoCodec: string,
  audioCodec: string | null,
): MediaProbe {
  return {
    formatName,
    durationSeconds: 3,
    video: { codec: videoCodec, width: 640, height: 360 },
    audio: audioCodec === null ? null : { codec: audioCodec },
  };
}

describe('isSupportedMedia', () => {
  it.each([
    ['MP4 H.264 + AAC', MP4_FORMAT, 'h264', 'aac'],
    ['WebM VP9 + Opus', WEBM_FORMAT, 'vp9', 'opus'],
    ['WebM VP8 + Vorbis', WEBM_FORMAT, 'vp8', 'vorbis'],
    ['WebM VP9 + Vorbis', WEBM_FORMAT, 'vp9', 'vorbis'],
    ['WebM VP8 + Opus', WEBM_FORMAT, 'vp8', 'opus'],
  ])('accepts %s', (_label, formatName, videoCodec, audioCodec) => {
    expect(isSupportedMedia(probe(formatName, videoCodec, audioCodec))).toBe(
      true,
    );
  });

  it.each([
    ['MP4', MP4_FORMAT, 'h264'],
    ['WebM', WEBM_FORMAT, 'vp9'],
  ])('accepts %s without an audio track', (_label, formatName, videoCodec) => {
    expect(isSupportedMedia(probe(formatName, videoCodec, null))).toBe(true);
  });

  it.each([
    ['MP4 with mpeg4 video', MP4_FORMAT, 'mpeg4', 'aac'],
    ['MP4 with hevc video', MP4_FORMAT, 'hevc', 'aac'],
    ['WebM with av1 video', WEBM_FORMAT, 'av1', 'opus'],
  ])('rejects %s', (_label, formatName, videoCodec, audioCodec) => {
    expect(isSupportedMedia(probe(formatName, videoCodec, audioCodec))).toBe(
      false,
    );
  });

  it.each([
    ['MP4 with mp3 audio', MP4_FORMAT, 'h264', 'mp3'],
    ['WebM with aac audio', WEBM_FORMAT, 'vp9', 'aac'],
  ])(
    'rejects %s (audio codec outside the list)',
    (_label, formatName, videoCodec, audioCodec) => {
      expect(isSupportedMedia(probe(formatName, videoCodec, audioCodec))).toBe(
        false,
      );
    },
  );

  it.each([
    ['H.264 + AAC in a WebM container', WEBM_FORMAT, 'h264', 'aac'],
    ['VP9 + Opus in an MP4 container', MP4_FORMAT, 'vp9', 'opus'],
    ['H.264 + AAC in an AVI container', 'avi', 'h264', 'aac'],
  ])(
    'rejects %s (codecs valid only for another container)',
    (_label, formatName, videoCodec, audioCodec) => {
      expect(isSupportedMedia(probe(formatName, videoCodec, audioCodec))).toBe(
        false,
      );
    },
  );
});

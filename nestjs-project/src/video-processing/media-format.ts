import type { MediaProbe } from './media.service';

interface SupportedContainer {
  /** Name that must appear in ffprobe's comma-separated `format_name`. */
  formatName: string;
  videoCodecs: ReadonlySet<string>;
  audioCodecs: ReadonlySet<string>;
}

/**
 * Closed list of accepted containers and codecs. ffprobe reports demuxer
 * families (`mov,mp4,m4a,3gp,3g2,mj2`, `matroska,webm`), so the container is
 * matched by membership in that list.
 */
const SUPPORTED_CONTAINERS: readonly SupportedContainer[] = [
  {
    formatName: 'mp4',
    videoCodecs: new Set(['h264']),
    audioCodecs: new Set(['aac']),
  },
  {
    formatName: 'webm',
    videoCodecs: new Set(['vp8', 'vp9']),
    audioCodecs: new Set(['opus', 'vorbis']),
  },
];

/**
 * Whether the probed container and codecs are in the closed list. A video
 * without an audio track is accepted; an audio track outside the list is not.
 */
export function isSupportedMedia(probe: MediaProbe): boolean {
  const formatNames = probe.formatName.split(',');
  return SUPPORTED_CONTAINERS.some(
    (container) =>
      formatNames.includes(container.formatName) &&
      container.videoCodecs.has(probe.video.codec) &&
      (probe.audio === null || container.audioCodecs.has(probe.audio.codec)),
  );
}

import { spawn } from 'child_process';
import { Injectable } from '@nestjs/common';
import {
  MediaProbeError,
  MediaThumbnailError,
  MediaTimeoutError,
} from './media.errors';
import {
  MEDIA_COMMAND_TIMEOUT_MS,
  THUMBNAIL_CANDIDATE_FRAMES,
  THUMBNAIL_OFFSET_SECONDS,
  THUMBNAIL_WIDTH,
} from './video-processing.constants';

export interface MediaProbe {
  /** ffprobe's comma-separated demuxer names (e.g. `matroska,webm`). */
  formatName: string;
  /** `null` when neither the container nor the video stream declares it. */
  durationSeconds: number | null;
  video: { codec: string; width: number; height: number };
  audio: { codec: string } | null;
}

interface ProcessResult {
  exitCode: number | null;
  stdout: Buffer;
  stderr: string;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  duration?: string;
}

interface FfprobeOutput {
  format?: { format_name?: string; duration?: string };
  streams?: FfprobeStream[];
}

/** Keeps only the tail of stderr so error messages stay bounded. */
const STDERR_TAIL_CHARS = 2000;

/**
 * Runs `command` without a shell and with a fixed argument list, collecting
 * stdout as bytes. Never rejects on a non-zero exit: callers map it to their
 * own error. Kills the process and rejects with {@link MediaTimeoutError} when
 * it runs longer than `timeoutMs`.
 */
export function runMediaCommand(
  command: string,
  args: readonly string[],
  timeoutMs: number = MEDIA_COMMAND_TIMEOUT_MS,
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    const stdout: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_TAIL_CHARS);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new MediaTimeoutError(command, timeoutMs));
        return;
      }
      resolve({ exitCode, stdout: Buffer.concat(stdout), stderr });
    });
  });
}

function parseSeconds(value: string | undefined): number | null {
  if (value === undefined) return null;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

@Injectable()
export class MediaService {
  /**
   * Reads container and stream metadata with ffprobe. `url` is read by Range
   * requests, so the file is never downloaded whole.
   */
  async probe(url: string): Promise<MediaProbe> {
    let result: ProcessResult;
    try {
      result = await runMediaCommand('ffprobe', [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        url,
      ]);
    } catch (error) {
      if (error instanceof MediaTimeoutError) throw error;
      throw new MediaProbeError('ffprobe could not be started', error);
    }
    if (result.exitCode !== 0) {
      throw new MediaProbeError(
        `ffprobe exited with code ${result.exitCode}: ${result.stderr.trim()}`,
      );
    }

    let output: FfprobeOutput;
    try {
      output = JSON.parse(result.stdout.toString('utf8')) as FfprobeOutput;
    } catch (error) {
      throw new MediaProbeError('ffprobe returned invalid JSON', error);
    }

    const streams = output.streams ?? [];
    const video = streams.find((stream) => stream.codec_type === 'video');
    if (!video?.codec_name || !video.width || !video.height) {
      throw new MediaProbeError('No video stream found');
    }
    const audio = streams.find((stream) => stream.codec_type === 'audio');
    const formatName = output.format?.format_name;
    if (!formatName) {
      throw new MediaProbeError('ffprobe reported no container format');
    }

    return {
      formatName,
      durationSeconds:
        parseSeconds(output.format?.duration) ?? parseSeconds(video.duration),
      video: {
        codec: video.codec_name,
        width: video.width,
        height: video.height,
      },
      audio: audio?.codec_name ? { codec: audio.codec_name } : null,
    };
  }

  /**
   * Picks the most representative frame among the first candidates after the
   * offset and returns it as a JPEG of {@link THUMBNAIL_WIDTH} px width, aspect
   * ratio preserved (height rounded to an even number).
   */
  async extractThumbnail(
    url: string,
    durationSeconds: number | null,
  ): Promise<Buffer> {
    const offset = Math.min(
      THUMBNAIL_OFFSET_SECONDS,
      (durationSeconds ?? 0) / 2,
    );
    let result: ProcessResult;
    try {
      result = await runMediaCommand('ffmpeg', [
        '-v',
        'error',
        '-ss',
        offset.toFixed(3),
        '-i',
        url,
        '-vf',
        `thumbnail=${THUMBNAIL_CANDIDATE_FRAMES},scale=${THUMBNAIL_WIDTH}:-2`,
        '-frames:v',
        '1',
        '-f',
        'image2pipe',
        '-c:v',
        'mjpeg',
        'pipe:1',
      ]);
    } catch (error) {
      if (error instanceof MediaTimeoutError) throw error;
      throw new MediaThumbnailError('ffmpeg could not be started', error);
    }
    if (result.exitCode !== 0) {
      throw new MediaThumbnailError(
        `ffmpeg exited with code ${result.exitCode}: ${result.stderr.trim()}`,
      );
    }
    if (result.stdout.length === 0) {
      throw new MediaThumbnailError('ffmpeg produced no frame');
    }
    return result.stdout;
  }
}

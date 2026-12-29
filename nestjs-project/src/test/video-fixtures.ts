import { execFile } from 'child_process';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import type { StorageService } from '../storage/storage.service';

const execFileAsync = promisify(execFile);

/** Source video every fixture is encoded from: 3 s, 640x360, 30 fps. */
export const FIXTURE_DURATION_SECONDS = 3;
export const FIXTURE_WIDTH = 640;
export const FIXTURE_HEIGHT = 360;

const VIDEO_SOURCE = `testsrc2=size=${FIXTURE_WIDTH}x${FIXTURE_HEIGHT}:rate=30:duration=${FIXTURE_DURATION_SECONDS}`;
const AUDIO_SOURCE = `sine=frequency=440:duration=${FIXTURE_DURATION_SECONDS}`;

export type VideoFixtureName =
  | 'mp4H264Aac'
  | 'webmVp9Opus'
  | 'mp4Mpeg4'
  | 'corrupt';

interface FixtureRecipe {
  file: string;
  contentType: string;
  /** ffmpeg arguments after the lavfi inputs; `null` writes junk bytes. */
  encodeArgs: string[] | null;
  withAudio: boolean;
}

const RECIPES: Record<VideoFixtureName, FixtureRecipe> = {
  mp4H264Aac: {
    file: 'h264-aac.mp4',
    contentType: 'video/mp4',
    encodeArgs: ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac'],
    withAudio: true,
  },
  webmVp9Opus: {
    file: 'vp9-opus.webm',
    contentType: 'video/webm',
    encodeArgs: [
      '-c:v',
      'libvpx-vp9',
      '-deadline',
      'realtime',
      '-c:a',
      'libopus',
    ],
    withAudio: true,
  },
  mp4Mpeg4: {
    file: 'mpeg4.mp4',
    contentType: 'video/mp4',
    encodeArgs: ['-c:v', 'mpeg4'],
    withAudio: false,
  },
  corrupt: {
    file: 'corrupt.mp4',
    contentType: 'video/mp4',
    encodeArgs: null,
    withAudio: false,
  },
};

export interface VideoFixture {
  key: string;
  /** Internal presigned GET URL, readable from inside the container. */
  url: string;
}

async function encode(dir: string, recipe: FixtureRecipe): Promise<string> {
  const path = join(dir, recipe.file);
  if (recipe.encodeArgs === null) {
    await writeFile(path, Buffer.alloc(64 * 1024, 'not a video '));
    return path;
  }
  const inputs = ['-f', 'lavfi', '-i', VIDEO_SOURCE];
  if (recipe.withAudio) inputs.push('-f', 'lavfi', '-i', AUDIO_SOURCE);
  await execFileAsync('ffmpeg', [
    '-v',
    'error',
    '-y',
    ...inputs,
    ...recipe.encodeArgs,
    '-shortest',
    path,
  ]);
  return path;
}

/**
 * Encodes every fixture from ffmpeg's synthetic sources in a temporary
 * directory, uploads it to the test bucket under `prefix` and returns an
 * internal presigned URL for each. No video binary is versioned.
 */
export async function createVideoFixtures(
  storage: StorageService,
  prefix: string,
  ttlSeconds = 600,
): Promise<Record<VideoFixtureName, VideoFixture>> {
  const dir = await mkdtemp(join(tmpdir(), 'video-fixtures-'));
  try {
    const entries = await Promise.all(
      (Object.keys(RECIPES) as VideoFixtureName[]).map(async (name) => {
        const recipe = RECIPES[name];
        const path = await encode(dir, recipe);
        const key = `${prefix}/${recipe.file}`;
        await storage.putObject(key, await readFile(path), recipe.contentType);
        const url = await storage.presignGetObject(key, {
          ttlSeconds,
          signer: 'internal',
        });
        return [name, { key, url }] as const;
      }),
    );
    return Object.fromEntries(entries) as Record<
      VideoFixtureName,
      VideoFixture
    >;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_PHOTO_BYTES, MAX_PHOTO_PIXELS, PACK_NAME, PROTOCOLS, TRANSPARENT_PADDING } from '../constants.ts';
import { checkFileSize, ffmpeg, probeMedia } from '../libs/ffmpeg.ts';
import { frameFilter } from '../utils/frameFilter.ts';
import type { ConversionResult, Options } from '../types.ts';
import { METADATA_RESERVE_BYTES, writePackMetadata } from '../webp/index.ts';


export async function convertPhoto(input: string, options: Options): Promise<ConversionResult> {
  await checkFileSize(input);
  await probeMedia(input, MAX_PHOTO_PIXELS);
  const directory = await mkdtemp(join(tmpdir(), 'sticker-'));
  try {
    const filters = [frameFilter(options.fullFrame), ...(options.fullFrame ? TRANSPARENT_PADDING : []), 'setsar=1'].join(',');
    for (const quality of [80, 65, 50, 35, 20]) {
      const output = join(directory, `${quality}.webp`);
      await ffmpeg(['-loglevel', 'error', ...PROTOCOLS, '-i', input, '-frames:v', '1', '-vf', filters,
        '-c:v', 'libwebp', '-quality', String(quality), '-compression_level', '6', '-f', 'webp', output], 30_000);
      if ((await stat(output)).size <= MAX_PHOTO_BYTES - METADATA_RESERVE_BYTES)
        return { webp: writePackMetadata(await readFile(output), PACK_NAME), seconds: 0, animated: false };
    }
    throw new Error('Could not fit the sticker within 100 KB.');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

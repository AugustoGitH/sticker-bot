import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIMITS, PACK_NAME, PARALLEL_ENCODERS, PROTOCOLS, QUALITY_LEVELS, TRANSPARENT_PADDING } from '../constants.ts';
import { checkFileSize, extractAudio, ffmpeg, probeMedia } from '../libs/index.ts';
import { ClipRequiredError, frameFilter, selectClip } from '../utils/index.ts';
import type { ConversionResult, Options } from '../types.ts';
import { measureAnimation, writePackMetadata } from '../webp/index.ts';


export async function convertVideo(input: string, options: Options): Promise<ConversionResult> {
  await checkFileSize(input);
  const directory = await mkdtemp(join(tmpdir(), 'sticker-'));
  try {
    const info = await probeMedia(input);
    const { start, seconds } = selectClip(options, info.duration);
    const trimArgs = ['-ss', start.toFixed(3), '-t', seconds.toFixed(3)];

    let warning: string | undefined;
    let audio: Buffer | undefined;
    if (!options.muted && !info.hasAudio) warning = 'the video has no audio';
    else if (!options.muted) {
      audio = await extractAudio(input, trimArgs, seconds, join(directory, 'audio.ogg'))
        .catch((error: Error) => { warning = error.message; return undefined; });
      if (!audio) warning ??= 'the audio in this clip is silent';
    }

    const base = join(directory, 'base.mkv');
    await ffmpeg(['-loglevel', 'error', ...PROTOCOLS, ...trimArgs, '-i', input, '-map', '0:v:0', '-an',
      '-vf', `fps=15,${frameFilter(options.fullFrame)},setsar=1`, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '10', '-pix_fmt', 'yuv444p', base]);

    const encode = async ([fps, quality, resolution]: typeof QUALITY_LEVELS[number]): Promise<Buffer> => {
      const output = join(directory, `${resolution}-${quality}.webp`);
      const factor = resolution / 512;
      const filters = [`fps=${fps}`];
      if (factor < 1) filters.push(`scale=trunc(iw*${factor}/2)*2:trunc(ih*${factor}/2)*2:flags=area`);
      // Restore the final dimensions after reducing detail.
      filters.push('scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bicubic');
      if (options.fullFrame) filters.push(...TRANSPARENT_PADDING, 'format=yuva420p');
      await ffmpeg(['-loglevel', 'error', '-i', base, '-an', '-vf', filters.join(','), '-c:v', 'libwebp_anim',
        '-quality', String(quality), '-compression_level', '4', '-loop', '0', '-f', 'webp', output]);
      return readFile(output);
    };
    const visualBudget = LIMITS.bytes - (audio?.length ?? 0);
    // Each encoder uses one core. Try several levels concurrently and keep the best one that fits.
    for (let i = 0; i < QUALITY_LEVELS.length; i += PARALLEL_ENCODERS) {
      for (const webp of await Promise.all(QUALITY_LEVELS.slice(i, i + PARALLEL_ENCODERS).map(encode))) {
        const { frames, ms } = measureAnimation(webp);
        if (webp.length > visualBudget || ms > LIMITS.ms) continue;
        const packed = writePackMetadata(webp, PACK_NAME);
        if (packed.length > visualBudget) continue;
        if (frames < 2) throw new Error('This video is too short or still to animate.');
        return { webp: packed, audio, seconds, warning, animated: true };
      }
    }
    throw new ClipRequiredError(`This clip exceeds the ${LIMITS.bytes / 1000} KB sticker budget after compression. Choose a shorter section.`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Convert videos and GIFs to animated 512×512 WebP with optional Ogg/Opus audio, and photos to static WebP. */
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Sticker } from './sticker-with-audio.ts';
import { formatTime, type Options } from './options.ts';
import { run } from './process.ts';
import { writePackMetadata, measureAnimation, METADATA_RESERVE_BYTES } from './webp.ts';

/**
 * Apply the animated sticker limits to stickers with audio as well. The reference project
 * confirmed playback of larger files, but did not verify saving or forwarding them.
 */
export const LIMITS = { ms: 10_000, bytes: 500_000 };
/** Leave room for the audio encoder to extend the requested clip by a few milliseconds. */
const CLIP_SECONDS = 9.9;
const PACK_NAME = 'Sticker Bot';
const PARALLEL_ENCODERS = Math.max(1, Math.min(3, Math.floor(availableParallelism() / 2)));
/** Linked videos can exceed the 16 MB limit for direct WhatsApp media. */
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_PIXELS = 4096 * 2304;
const MAX_PHOTO_PIXELS = 100_000_000;
const MAX_PHOTO_BYTES = 100_000;
const SILENCE_DB = -50;

/** Quality levels from highest to smallest, with frame rate, quality and working resolution. */
const QUALITY_LEVELS = [[15, 60, 512], [12, 50, 512], [10, 45, 448], [10, 35, 384], [8, 30, 320], [6, 25, 256], [5, 20, 192]] as const;

// Restrict FFmpeg to local input so media files cannot initiate network requests.
const PROTOCOLS = ['-protocol_whitelist', 'file,pipe'];
const ffmpeg = (args: string[], timeoutMs = 120_000) => run('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...args], timeoutMs);

async function probeMedia(file: string, maxPixels = MAX_PIXELS) {
  const { stdout } = await run('ffprobe', ['-v', 'error', ...PROTOCOLS, '-show_entries',
    'format=duration:stream=codec_type,width,height', '-of', 'json', file], 20_000);
  const data = JSON.parse(stdout) as { streams?: { codec_type?: string; width?: number; height?: number }[]; format?: { duration?: string } };
  const video = data.streams?.find(s => s.codec_type === 'video');
  if (!video?.width || !video.height) throw new Error('No video or image stream found in this file.');
  if (video.width * video.height > maxPixels) throw new Error(`The resolution is too high (${video.width}×${video.height}).`);
  const duration = Number(data.format?.duration);
  return { hasAudio: !!data.streams?.some(s => s.codec_type === 'audio'), duration: duration > 0 ? duration : undefined };
}

async function extractAudio(input: string, trimArgs: string[], seconds: number, output: string): Promise<Buffer | undefined> {
  // Some devices require the Ogg stream to start at time zero.
  const { stderr } = await ffmpeg(['-loglevel', 'info', ...PROTOCOLS, ...trimArgs, '-i', input, '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '48000',
    '-af', `aresample=async=1:first_pts=0,afade=t=in:d=0.02,afade=t=out:st=${Math.max(0, seconds - 0.12).toFixed(3)}:d=0.12,volumedetect`,
    '-c:a', 'libopus', '-b:a', '64k', '-map_metadata', '-1', '-f', 'ogg', output], 60_000);
  const volume = /max_volume:\s*(-?[\d.]+|-inf) dB/.exec(stderr)?.[1];
  const muted = volume === '-inf' || (volume !== undefined && Number(volume) <= SILENCE_DB);
  return muted ? undefined : readFile(output);
}

export type ConversionResult = Sticker & {
  /** Reason for sending without audio. */
  warning?: string;
};

/** Ask the owner to choose or correct a clip before trimming. */
export class ClipRequiredError extends Error {}

export function selectClip({ clip }: Options, duration: number | undefined): { start: number; seconds: number } {
  const maximum = LIMITS.ms / 1000;
  const start = clip?.start ?? 0;
  if (duration !== undefined && start >= duration - 0.2) throw new ClipRequiredError(`The clip starts after the end of the video. Video length: ${formatTime(duration)}.`);
  const remaining = (duration ?? Infinity) - start;
  const request = clip?.end !== undefined ? Math.min(clip.end - start, remaining)
    : clip || duration === undefined ? Math.min(remaining, maximum) : remaining;
  if (request > maximum + 0.1) throw new ClipRequiredError(clip
    ? `This clip is ${formatTime(request)} long. Stickers support up to ${maximum} s.`
    : `This video is ${formatTime(request)} long. Stickers support up to ${maximum} s.`);
  if (request < 0.2) throw new ClipRequiredError('The clip is too short.');
  return { start, seconds: Math.min(request, CLIP_SECONDS) };
}

async function checkFileSize(input: string): Promise<void> {
  if ((await stat(input)).size > MAX_FILE_BYTES) throw new Error('The file exceeds 100 MB.');
}

const frameFilter = (fullFrame: boolean) => fullFrame
  ? 'scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos'
  : 'scale=512:512:force_original_aspect_ratio=increase:flags=lanczos,crop=512:512';
const TRANSPARENT_PADDING = ['format=rgba', 'pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0'];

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
    // Each encoder uses one core. Try several levels concurrently and keep the best one that fits.
    for (let i = 0; i < QUALITY_LEVELS.length; i += PARALLEL_ENCODERS) {
      for (const webp of await Promise.all(QUALITY_LEVELS.slice(i, i + PARALLEL_ENCODERS).map(encode))) {
        const { frames, ms } = measureAnimation(webp);
        if (webp.length > LIMITS.bytes - METADATA_RESERVE_BYTES || ms > LIMITS.ms) continue;
        if (frames < 2) throw new Error('This video is too short or still to animate.');
        return { webp: writePackMetadata(webp, PACK_NAME), audio, seconds, warning, animated: true };
      }
    }
    throw new Error(`Could not fit the sticker within ${LIMITS.bytes / 1000} KB. Try a shorter clip.`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

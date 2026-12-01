import { readFile, stat } from 'node:fs/promises';
import { run } from '../../../runtime/process.ts';
import { MAX_FILE_BYTES, MAX_PIXELS, PROTOCOLS, SILENCE_DB } from '../constants.ts';

export const ffmpeg = (args: string[], timeoutMs = 120_000) => run('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...args], timeoutMs);

export async function probeMedia(file: string, maxPixels = MAX_PIXELS) {
  const { stdout } = await run('ffprobe', ['-v', 'error', ...PROTOCOLS, '-show_entries',
    'format=duration:stream=codec_type,width,height', '-of', 'json', file], 20_000);
  const data = JSON.parse(stdout) as { streams?: { codec_type?: string; width?: number; height?: number }[]; format?: { duration?: string } };
  const video = data.streams?.find(s => s.codec_type === 'video');
  if (!video?.width || !video.height) throw new Error('No video or image stream found in this file.');
  if (video.width * video.height > maxPixels) throw new Error(`The resolution is too high (${video.width}×${video.height}).`);
  const duration = Number(data.format?.duration);
  return { hasAudio: !!data.streams?.some(s => s.codec_type === 'audio'), duration: duration > 0 ? duration : undefined };
}

export async function extractAudio(input: string, trimArgs: string[], seconds: number, output: string): Promise<Buffer | undefined> {
  // Some devices require the Ogg stream to start at time zero.
  const { stderr } = await ffmpeg(['-loglevel', 'info', ...PROTOCOLS, ...trimArgs, '-i', input, '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '48000',
    '-af', `aresample=async=1:first_pts=0,afade=t=in:d=0.02,afade=t=out:st=${Math.max(0, seconds - 0.12).toFixed(3)}:d=0.12,volumedetect`,
    '-c:a', 'libopus', '-b:a', '64k', '-map_metadata', '-1', '-f', 'ogg', output], 60_000);
  const volume = /max_volume:\s*(-?[\d.]+|-inf) dB/.exec(stderr)?.[1];
  const muted = volume === '-inf' || (volume !== undefined && Number(volume) <= SILENCE_DB);
  return muted ? undefined : readFile(output);
}

export async function checkFileSize(input: string): Promise<void> {
  if ((await stat(input)).size > MAX_FILE_BYTES) throw new Error('The file exceeds 100 MB.');
}

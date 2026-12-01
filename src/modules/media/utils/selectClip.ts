import { CLIP_SECONDS, LIMITS } from '../constants.ts';
import { formatTime } from './parseOptions.ts';
import type { Options } from '../types.ts';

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

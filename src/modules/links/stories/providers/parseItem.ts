import { DAY_MS } from '../constants.ts';
import type { Item, Story } from './types.ts';

export function parseItem(item: Item): Story {
  const start = typeof item.taken_at === 'string' ? Date.parse(item.taken_at) : NaN;
  return {
    id: String(item.pk ?? ''),
    video: typeof item.video_url === 'string' ? item.video_url : null,
    end: Number.isNaN(start) ? undefined : start + DAY_MS,
  };
}

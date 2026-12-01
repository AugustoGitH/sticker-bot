import { LinkError } from '../../errors/LinkError.ts';
import type { StoryQuery } from '../providers/types.ts';

/** Parse the username and story ID from a story URL. */
export function parseStory(url: URL): StoryQuery | undefined {
  if (/^\/(stories\/highlights|s)\//.test(url.pathname)) throw new LinkError('Highlights are not supported. Use an active Instagram story.');
  if (!url.pathname.startsWith('/stories/')) return undefined;
  const parts = /^\/stories\/([\w.]{1,30})\/(\d{5,25})\/?$/.exec(url.pathname);
  if (!parts) throw new LinkError('Open the story and copy its link. It must end with the story ID.');
  return { username: parts[1]!, id: parts[2]! };
}

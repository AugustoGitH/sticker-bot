import { INSTAGRAM_HOSTS, TIKTOK_HOSTS } from '../constants.ts';

export function parseUrl(text: string): URL | undefined {
  try {
    const url = new URL(text);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return undefined;
    url.protocol = 'https:';
    return TIKTOK_HOSTS.has(url.hostname) || INSTAGRAM_HOSTS.has(url.hostname) ? url : undefined;
  } catch { return undefined; }
}

/** Return the first supported URL exactly as written. */
export function findLink(text: string | null | undefined): string | undefined {
  return (text ?? '').match(/https?:\/\/\S+/gi)?.find(parseUrl);
}

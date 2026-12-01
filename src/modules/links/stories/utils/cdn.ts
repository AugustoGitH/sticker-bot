import { CDN, DEFAULT_TTL_MS } from '../constants.ts';

export function parseCdnUrl(text: string): URL | undefined {
  const url = URL.parse(text);
  if (url?.protocol !== 'https:' || url.port || !CDN.test(url.hostname)) return undefined;
  // Regional ISP caches only serve their region. The global CDN accepts the same signed path.
  if (url.hostname.endsWith('.fna.fbcdn.net')) url.hostname = 'scontent.cdninstagram.com';
  return url;
}

/** Expire the cache when either the signed link or the story expires. */
export function cacheExpiry(url: URL, end: number | undefined, now: number): number {
  const expires = parseInt(url.searchParams.get('oe') ?? '', 16) * 1000;
  return Math.min(Number.isNaN(expires) ? Infinity : expires, end ?? now + DEFAULT_TTL_MS);
}

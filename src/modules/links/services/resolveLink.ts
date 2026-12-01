import { MAX_REDIRECTS, TIKTOK_HOSTS, USER_AGENT } from '../constants.ts';
import { LinkError } from '../errors/LinkError.ts';
import { parseStory } from '../stories/index.ts';
import { parseUrl } from '../utils/findLink.ts';

/** Return a canonical post URL without tracking parameters, or undefined for short links and other paths. */
function canonicalPostUrl(url: URL): string | undefined {
  if (TIKTOK_HOSTS.has(url.hostname)) {
    if (/^\/@[^/]*\/photo\/\d+/.test(url.pathname)) throw new LinkError('This is a photo post. Only video links are supported.');
    const video = /^\/(@[^/]*)\/video\/(\d+)/.exec(url.pathname);
    return video ? `https://www.tiktok.com/${video[1]}/video/${video[2]}` : undefined;
  }
  // Instagram redirects anonymous story requests to its login page.
  if (parseStory(url)) return `https://www.instagram.com${url.pathname}`;
  const post = /^\/(?:[\w.]+\/)?(p|reel|reels|tv)\/([\w-]+)/.exec(url.pathname);
  return post && post[2] !== 'audio' && !url.pathname.startsWith('/share/') ? `https://www.instagram.com/${post[1] === 'reels' ? 'reel' : post[1]}/${post[2]}/` : undefined;
}

/** Validate the destination of each redirect before following it. */
export async function resolveLink(text: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  let url = parseUrl(text);
  for (let hop = 0; url && hop < MAX_REDIRECTS; hop++) {
    const final = canonicalPostUrl(url);
    if (final) return final;
    const response = await fetchImpl(url, { redirect: 'manual', headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(15_000) })
      .catch(() => { throw new LinkError('The social network did not respond. Try again shortly.'); });
    await response.body?.cancel();
    const destination = response.headers.get('location');
    url = destination ? parseUrl(new URL(destination, url).href) : undefined;
  }
  throw new LinkError('This link does not lead to a TikTok or Instagram video.');
}

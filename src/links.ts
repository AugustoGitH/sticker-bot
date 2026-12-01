/** Resolve TikTok and Instagram links. Download posts with yt-dlp and stories through the provider pool. */
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { LinkError } from './errors.ts';
import { run } from './process.ts';
import { parseStory, providerPool } from './stories.ts';

const TIKTOK_HOSTS = new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com']);
const INSTAGRAM_HOSTS = new Set(['instagram.com', 'www.instagram.com']);
const MAX_REDIRECTS = 5;
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function parseUrl(text: string): URL | undefined {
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

const TRANSIENT_FAILURE = /Unexpected response|timed out|unreachable|Unable to download|HTTP Error 5\d\d|Connection/i;

/** Retry transient failures. Retrying a 429 can prolong rate limiting. */
export async function withRetries<T>(task: () => Promise<T>, delayMs = 1500, maximum = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await task(); }
    catch (error) {
      const text = (error as Error).message;
      if (attempt >= maximum || !TRANSIENT_FAILURE.test(text) || /HTTP Error 429/.test(text)) throw error;
      await delay(delayMs * attempt);
    }
  }
}

export function explainFailure(output: string): string {
  if (/IP address is blocked/i.test(output)) return 'TikTok blocked this video on your network.';
  if (/no video|No video formats/i.test(output)) return 'This post has no video. Only video links are supported.';
  if (/log ?in|empty media response|authentication|private|not available|unavailable/i.test(output)) return 'The post is private, was deleted, or requires a login.';
  if (TRANSIENT_FAILURE.test(output) || /HTTP Error 429/.test(output)) return 'The social network did not respond. Try again shortly.';
  return 'Could not download this link. If all links fail, update the downloader with pipx upgrade yt-dlp';
}

/** Download a linked video into the given directory and return its path. */
export async function downloadLink(link: string, directory: string): Promise<string> {
  const url = await resolveLink(link);
  const story = parseStory(new URL(url));
  if (story) return providerPool().download(story, directory);
  const { stdout } = await withRetries(() => run('yt-dlp', [
    '--ignore-config', '--force-ipv4', '--no-cache-dir', '--no-warnings', '--no-progress', '--no-playlist', '--playlist-items', '1',
    // Disable the generic extractor to restrict downloads to the supported platforms.
    '--use-extractors', 'TikTok,Instagram,-generic',
    '--socket-timeout', '20', '--retries', '2', '--extractor-retries', '2', '--max-filesize', '100M',
    // Allow separate audio and video streams. A 720p source is sufficient for 512×512 output.
    '-f', 'bv*+ba/b', '-S', 'res:720,vcodec:h264,acodec:aac', '--merge-output-format', 'mp4',
    '--no-simulate', '--print', 'after_move:filepath', '-o', resolve(directory, 'video.%(ext)s'), '--', url,
  ], 60_000, { ...process.env, PATH: `${process.env.PATH ?? ''}:${homedir()}/.local/bin` })).catch((error: Error) => {
    throw /is not installed|timed out after/.test(error.message) ? error : new LinkError(explainFailure(error.message));
  });
  const file = stdout.trim().split('\n').at(-1) ?? '';
  // yt-dlp can skip oversized files without returning an error.
  if (!file) throw new LinkError('The linked video exceeds 100 MB.');
  if (dirname(resolve(file)) !== resolve(directory)) throw new Error('File is outside the expected directory.');
  return file;
}

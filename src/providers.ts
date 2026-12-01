/**
 * Third-party providers for public stories, each with its own account and quota.
 * Try providers with renewable quotas first.
 */
export type StoryQuery = { username: string; id: string };
/** A null video denotes a photo. The end timestamp is the story expiration time. */
export type Story = { id: string; video: string | null; end?: number };

/** Move to the next provider and let this quota recover. */
export class QuotaExceededError extends Error {}
export class InvalidKeyError extends Error {}
/** A confirmed missing story ends the lookup without spending other providers’ quotas. */
export class StoryNotFoundError extends Error {}
/** An invalid response or temporary outage allows trying the next provider. */
export class ProviderError extends Error {}

type ProviderTools = { key: string; fetchImpl: typeof fetch; notify: (text: string) => void };
export type Provider = {
  name: string;
  file: string;
  /** Cooldown after quota exhaustion. */
  cooldownMs: number;
  /** A response can include additional stories from the same profile at no extra cost. */
  query: (storyQuery: StoryQuery, tools: ProviderTools) => Promise<Story[]>;
};

const DAY_MS = 24 * 60 * 60_000;

async function requestProvider(fetchImpl: typeof fetch, url: string, options: RequestInit, timeoutMs = 30_000): Promise<Response> {
  return fetchImpl(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) }).catch(() => { throw new ProviderError('no response'); });
}

/** Common status codes. Providers handle their exceptions before calling this function. */
function checkStatus({ status, ok }: Response): void {
  if (ok) return;
  if (status === 402 || status === 429) throw new QuotaExceededError();
  if (status === 401 || status === 403) throw new InvalidKeyError();
  if (status === 404) throw new StoryNotFoundError();
  throw new ProviderError(`status ${status}`);
}

async function readJson(response: Response): Promise<unknown> {
  return response.json().catch(() => { throw new ProviderError('unreadable response'); });
}

type Item = { pk?: unknown; video_url?: unknown; taken_at?: unknown };
function parseItem(item: Item): Story {
  const start = typeof item.taken_at === 'string' ? Date.parse(item.taken_at) : NaN;
  return {
    id: String(item.pk ?? ''),
    video: typeof item.video_url === 'string' ? item.video_url : null,
    end: Number.isNaN(start) ? undefined : start + DAY_MS,
  };
}

const instagapi: Provider = {
  name: 'InstaGapi', file: 'instagapi', cooldownMs: DAY_MS,
  async query({ username, id }, { key, fetchImpl, notify }) {
    const callApi = async (path: string) => {
      const response = await requestProvider(fetchImpl, `https://api.instagapi.com/api/v1/${path}`, { headers: { 'X-Api-Key': key } });
      const used = response.headers.get('x-quota-used'), total = response.headers.get('x-quota-limit');
      if (used && total) notify(`${used} of ${total} monthly requests used`);
      checkStatus(response);
      return readJson(response);
    };
    // A profile listing costs the same as one story and returns them all.
    const list = await callApi(`user/stories/by/username?username=${username}`) as { items?: Item[] };
    const stories = (Array.isArray(list?.items) ? list.items : []).map(parseItem);
    if (stories.some(s => s.id === id)) return stories;
    // Looking up an expired story by ID returns 503 without consuming quota.
    return [...stories, parseItem(await callApi(`story/by/id?id=${id}`) as Item)];
  },
};

type ApifyItem = { type?: string; download_url?: unknown; thumbnail_url?: unknown };
/** Instagram embeds the base64 media ID in the thumbnail URL ig_cache_key. */
export function storyIdFromThumbnail(address: unknown): string | undefined {
  const value = typeof address === 'string' ? URL.parse(address)?.searchParams.get('ig_cache_key') : undefined;
  const numberValue = value ? Buffer.from(value.split('.')[0]!, 'base64').toString('latin1') : '';
  return /^\d{5,25}$/.test(numberValue) ? numberValue : undefined;
}

const apify: Provider = {
  name: 'Apify', file: 'apify', cooldownMs: DAY_MS,
  async query({ username, id }, { key, fetchImpl }) {
    // Cap each run so a failed actor cannot consume the monthly credit.
    const response = await requestProvider(fetchImpl, 'https://api.apify.com/v2/actors/coder2077~instagram-downloader/run-sync-get-dataset-items?timeout=90&maxTotalChargeUsd=0.02', {
      method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ urls: [`https://www.instagram.com/stories/${username}/${id}/`] }),
    }, 100_000);
    checkStatus(response);
    const records = await readJson(response) as (ApifyItem & { ok?: boolean; items?: ApifyItem[] })[];
    const record = Array.isArray(records) ? records[0] : undefined;
    if (!record?.ok) throw new ProviderError('provider returned no story');
    // Responses can contain one story or a whole profile. Recover each ID from its thumbnail.
    const stories = (Array.isArray(record.items) ? record.items : [record]).flatMap((item): Story[] => {
      const numberValue = storyIdFromThumbnail(item.thumbnail_url);
      if (!numberValue) return [];
      if (item.type !== 'video') return [{ id: numberValue, video: null }];
      return typeof item.download_url === 'string' ? [{ id: numberValue, video: item.download_url }] : [];
    });
    // Deliver only a verified match for the requested ID.
    if (!stories.some(s => s.id === id)) throw new ProviderError('requested story missing from response');
    return stories;
  },
};

const hikerapi: Provider = {
  // Keep HikerAPI last because its 100 free signup requests do not renew.
  name: 'HikerAPI', file: 'hikerapi', cooldownMs: DAY_MS,
  async query({ username, id }, { key, fetchImpl }) {
    const target = encodeURIComponent(`https://www.instagram.com/stories/${username}/${id}/`);
    const response = await requestProvider(fetchImpl, `https://api.hikerapi.com/v1/story/by/url?url=${target}`, { headers: { 'x-access-key': key } });
    // This provider charges for the request and returns 403 for a private profile.
    if (response.status === 403) throw new StoryNotFoundError();
    checkStatus(response);
    return [parseItem(await readJson(response) as Item)];
  },
};

export const PROVIDERS: readonly Provider[] = [instagapi, apify, hikerapi];

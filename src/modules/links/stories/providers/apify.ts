import { DAY_MS } from '../constants.ts';
import { ProviderError } from './errors.ts';
import { checkStatus, readJson, requestProvider } from './http.ts';
import type { ApifyItem, Provider, Story } from './types.ts';

/** Instagram embeds the base64 media ID in the thumbnail URL ig_cache_key. */
export function storyIdFromThumbnail(address: unknown): string | undefined {
  const value = typeof address === 'string' ? URL.parse(address)?.searchParams.get('ig_cache_key') : undefined;
  const storyId = value ? Buffer.from(value.split('.')[0]!, 'base64').toString('latin1') : '';
  return /^\d{5,25}$/.test(storyId) ? storyId : undefined;
}

export const apify: Provider = {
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
      const storyId = storyIdFromThumbnail(item.thumbnail_url);
      if (!storyId) return [];
      if (item.type !== 'video') return [{ id: storyId, video: null }];
      return typeof item.download_url === 'string' ? [{ id: storyId, video: item.download_url }] : [];
    });
    // Deliver only a verified match for the requested ID.
    if (!stories.some(s => s.id === id)) throw new ProviderError('requested story missing from response');
    return stories;
  },
};

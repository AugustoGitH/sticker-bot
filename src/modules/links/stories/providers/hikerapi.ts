import { DAY_MS } from '../constants.ts';
import { StoryNotFoundError } from './errors.ts';
import { checkStatus, readJson, requestProvider } from './http.ts';
import { parseItem } from './parseItem.ts';
import type { Item, Provider } from './types.ts';

export const hikerapi: Provider = {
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

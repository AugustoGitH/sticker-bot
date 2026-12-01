import { DAY_MS } from '../constants.ts';
import { checkStatus, readJson, requestProvider } from './http.ts';
import { parseItem } from './parseItem.ts';
import type { Item, Provider } from './types.ts';

export const instagapi: Provider = {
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

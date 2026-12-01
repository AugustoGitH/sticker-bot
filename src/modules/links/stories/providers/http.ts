import { InvalidKeyError, ProviderError, QuotaExceededError, StoryNotFoundError } from './errors.ts';

export async function requestProvider(fetchImpl: typeof fetch, url: string, options: RequestInit, timeoutMs = 30_000): Promise<Response> {
  return fetchImpl(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) }).catch(() => { throw new ProviderError('no response'); });
}

/** Common status codes. Providers handle their exceptions before calling this function. */
export function checkStatus({ status, ok }: Response): void {
  if (ok) return;
  if (status === 402 || status === 429) throw new QuotaExceededError();
  if (status === 401 || status === 403) throw new InvalidKeyError();
  if (status === 404) throw new StoryNotFoundError();
  throw new ProviderError(`status ${status}`);
}

export async function readJson(response: Response): Promise<unknown> {
  return response.json().catch(() => { throw new ProviderError('unreadable response'); });
}

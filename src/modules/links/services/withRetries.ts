import { setTimeout as delay } from 'node:timers/promises';
import { TRANSIENT_FAILURE } from '../constants.ts';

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

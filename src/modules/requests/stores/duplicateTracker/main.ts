/** Suppress consecutive duplicate stickers. */

import type { StickerRequest } from '../../types.ts';
import { MAX_IDS, WINDOW_MS } from './constants.ts';

export class DuplicateTracker {
  readonly #ids = new Set<string>();
  /** Map media, options and destination to expiry. Infinity marks an in-flight request. */
  readonly #requests = new Map<string, number>();

  /**
   * Compare message IDs alone because redelivery in the self-chat can use
   * a different address (phone number or LID).
   */
  isDuplicateMessage(id: string): boolean {
    if (this.#ids.has(id)) return true;
    this.#ids.add(id);
    if (this.#ids.size > MAX_IDS) this.#ids.delete(this.#ids.values().next().value!);
    return false;
  }

  /** Detect an in-flight or recently completed request, otherwise mark it in flight. */
  isDuplicateRequest(request: StickerRequest, now = Date.now()): boolean {
    for (const [key, expiresAt] of this.#requests) if (expiresAt <= now) this.#requests.delete(key);
    const key = this.#key(request);
    if (this.#requests.has(key)) return true;
    this.#requests.set(key, Infinity);
    return false;
  }

  /** Release failed requests for immediate retry. */
  finish(request: StickerRequest, succeeded: boolean, now = Date.now()): void {
    if (succeeded) this.#requests.set(this.#key(request), now + WINDOW_MS);
    else this.#requests.delete(this.#key(request));
  }

  #key({ destination, media, options }: StickerRequest): string {
    return JSON.stringify([destination, media, options.muted, options.fullFrame, options.clip?.start, options.clip?.end]);
  }
}

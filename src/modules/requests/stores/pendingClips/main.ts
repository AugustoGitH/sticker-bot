/** Track long videos awaiting clip selection. */

import { parseOptions, type Options } from '@sticker-bot/modules/media';
import type { StickerRequest } from '../../types.ts';
import { MAX_PENDING, TTL_MS } from './constants.ts';

export class PendingClips {
  readonly #byPrompt = new Map<string, { request: StickerRequest; expiresAt: number }>();

  store(promptId: string, request: StickerRequest, now = Date.now()): void {
    this.forget(request);
    this.#byPrompt.set(promptId, { request, expiresAt: now + TTL_MS });
    if (this.#byPrompt.size > MAX_PENDING) this.#byPrompt.delete(this.#byPrompt.keys().next().value!);
  }

  /** Forget earlier prompts when the owner requests the same media in the same chat. */
  forget({ media, destination }: StickerRequest): void {
    for (const [id, { request }] of this.#byPrompt) if (request.media === media && request.destination === destination) this.#byPrompt.delete(id);
  }

  /** Match a quoted prompt or apply a standalone clip range to the latest prompt. */
  reply({ text, quotedId }: { text: string; quotedId?: string }, now = Date.now()): { request: StickerRequest } | { error: string; selfChat: true } | undefined {
    for (const [id, { expiresAt }] of this.#byPrompt) if (expiresAt <= now) this.#byPrompt.delete(id);
    const id = quotedId ?? [...this.#byPrompt.keys()].at(-1);
    const stored = id === undefined ? undefined : this.#byPrompt.get(id);
    if (!stored) return undefined;

    let newOptions: Options | undefined;
    try { newOptions = parseOptions(text.replace(/^!sticker(?=\s|$)/i, '').split(/\s+/).filter(Boolean)); } catch { /* No clip range found. */ }
    if (!newOptions?.clip) return quotedId ? { error: 'Reply with just a clip range, for example 0:12-0:20.', selfChat: true } : undefined;

    this.#byPrompt.delete(id!);
    const { options } = stored.request;
    return { request: { ...stored.request, options: { muted: options.muted || newOptions.muted, fullFrame: options.fullFrame || newOptions.fullFrame, clip: newOptions.clip } } };
  }
}

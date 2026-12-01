import type { StickerRequest } from '../../types.ts';

/** Return errors only for explicit commands. Ignore unrelated messages silently. */
export type ParseResult = { request: StickerRequest } | { error: string; selfChat: boolean };

export type Media = { kind: StickerRequest['kind']; size: number; hash?: string; caption: string; viewOnce: boolean; expiration?: number; isLink?: boolean };

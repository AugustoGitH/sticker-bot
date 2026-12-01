/** Convert videos and GIFs to animated 512×512 WebP with optional Ogg/Opus audio, and photos to static WebP. */

import { availableParallelism } from 'node:os';

/**
 * Apply the animated sticker limits to stickers with audio as well. The reference project
 * confirmed playback of larger files, but did not verify saving or forwarding them.
 */
export const LIMITS = { ms: 10_000, bytes: 500_000 };

/** Leave room for the audio encoder to extend the requested clip by a few milliseconds. */
export const CLIP_SECONDS = 9.9;

export const PACK_NAME = 'Sticker Bot';

export const PARALLEL_ENCODERS = Math.max(1, Math.min(3, Math.floor(availableParallelism() / 2)));

/** Linked videos can exceed the 16 MB limit for direct WhatsApp media. */
export const MAX_FILE_BYTES = 100 * 1024 * 1024;

export const MAX_PIXELS = 4096 * 2304;

export const MAX_PHOTO_PIXELS = 100_000_000;

export const MAX_PHOTO_BYTES = 100_000;

export const SILENCE_DB = -50;

/** Quality levels from highest to smallest, with frame rate, quality and working resolution. */
export const QUALITY_LEVELS = [[15, 60, 512], [12, 50, 512], [10, 45, 448], [10, 35, 384], [8, 30, 320], [6, 25, 256], [5, 20, 192]] as const;

// Restrict FFmpeg to local input so media files cannot initiate network requests.
export const PROTOCOLS = ['-protocol_whitelist', 'file,pipe'];

export const TRANSPARENT_PADDING = ['format=rgba', 'pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0'];

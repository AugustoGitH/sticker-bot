export const MAX_INPUT_BYTES = 16 * 1024 * 1024;

export const MAX_QUEUE_SIZE = 5;

export const REQUEST_TIMEOUT_MS = 180_000;

/** Hourly send limit across all other chats. */
export const MAX_EXTERNAL_SENDS_PER_HOUR = 20;

export const HOUR_MS = 60 * 60_000;

export const STICKER_HELP = [
  '🎨 *Make a sticker*',
  'Send a photo, GIF, video, or TikTok or Instagram link here.',
  '',
  '*Make it yours*',
  '• `mute` drops the audio.',
  '• `full` keeps the whole frame.',
  '• `0:02-0:06` uses just those four seconds.',
  '',
  'Try replying to a video with `!sticker mute 0:02-0:06`.',
  'In other chats, reply with `!sticker` to send the sticker there.',
].join('\n');

/**
 * Send a sticker with sound using the unofficial, reverse-engineered wire format.
 *
 * Upload the sticker and audio separately, then send both in a single message.
 *
 *   Message
 *    └─ 134 FutureProofMessage
 *         └─ 1 Message
 *              └─ 26 StickerMessage (animated WebP)
 *                   └─ 26 AudioMessage (Ogg/Opus + streamingSidecar)
 *
 * Baileys does not define field 134 or StickerMessage field 26, so build their wire bytes here.
 * Adapted from MIT-licensed code. See THIRD-PARTY-LICENSES.md.
 */

import { generateWAMessageFromContent, prepareWAMessageMedia, type WASocket } from '@whiskeysockets/baileys';
import type { Sticker } from '#modules/media';
import { STICKER_AUDIO_BYTES } from './constants.ts';
import { createSidecar } from './utils/createSidecar.ts';
import { buildEnvelope } from './utils/envelope.ts';
import { installEncoder } from './libs/installEncoder.ts';
import type { TaggedMessage } from './types.ts';

/** Build the message with optional sound. The caller caches and relays the content. */
export async function prepareSticker(socket: WASocket, jid: string, sticker: Sticker, expiration?: number) {
  if (!socket.user?.id) throw new Error('WhatsApp is not connected yet.');
  const options = { upload: socket.waUploadToServer, mediaUploadTimeoutMs: 60_000 };
  const visual = await prepareWAMessageMedia({ sticker: sticker.webp, isAnimated: sticker.animated, width: 512, height: 512 }, options);
  const message = generateWAMessageFromContent(jid, visual, { userJid: socket.user.id, ephemeralExpiration: expiration });
  const content = message.message as TaggedMessage | null | undefined;
  if (!content?.stickerMessage || !message.key.id) throw new Error('Failed to build the sticker.');
  content.stickerMessage.isAnimated = sticker.animated;

  if (sticker.audio) {
    const sound = await prepareWAMessageMedia({ audio: sticker.audio, mimetype: 'audio/ogg; codecs=opus', seconds: 1 }, options);
    const audio = sound.audioMessage;
    if (!audio?.mediaKey || !audio.fileEncSha256) throw new Error('Failed to prepare the audio.');
    audio.streamingSidecar = await createSidecar(sticker.audio, audio.mediaKey, audio.fileEncSha256);
    audio.seconds = Math.max(1, Math.ceil(sticker.seconds));
    content[STICKER_AUDIO_BYTES] = buildEnvelope(content.stickerMessage, audio);
    installEncoder();
  }
  return { id: message.key.id, content };
}

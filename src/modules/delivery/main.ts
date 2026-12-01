/** Convert and send, retrying without audio if WhatsApp rejects the audio format. */

import { convertPhoto, convertVideo, type ConversionResult } from '@sticker-bot/modules/media';
import type { Connection } from '@sticker-bot/modules/whatsapp';
import { SendError } from './errors/index.ts';
import { relaySticker } from './services/index.ts';
import { shouldRetryWithoutAudio } from './utils/index.ts';
import type { SendRequest } from './types.ts';

export async function convertAndSend(activeConnection: Connection, sendRequest: SendRequest): Promise<ConversionResult> {
  const convert = (options: SendRequest['options']) => sendRequest.kind === 'photo' ? convertPhoto(sendRequest.file, options) : convertVideo(sendRequest.file, options);
  let sticker = await convert(sendRequest.options);
  let acknowledgment = await relaySticker(activeConnection, sticker, sendRequest);
  if (shouldRetryWithoutAudio(acknowledgment, !!sticker.audio)) {
    const warning = `WhatsApp rejected the audio (error ${acknowledgment.error})`;
    sticker = { ...await convert({ ...sendRequest.options, muted: true }), warning };
    acknowledgment = await relaySticker(activeConnection, sticker, sendRequest);
  }
  if (acknowledgment.result !== 'accepted') throw new SendError(acknowledgment);
  return sticker;
}

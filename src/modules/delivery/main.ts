/** Convert and send, retrying without audio if WhatsApp rejects the audio format. */

import { convertPhoto, convertVideo, type ConversionResult } from '#modules/media';
import { isAllowedDestination, waitForAck, type Acknowledgment, type Connection } from '#modules/whatsapp';
import { SendError } from './errors/SendError.ts';
import { prepareSticker } from './prepareSticker/index.ts';
import { shouldRetryWithoutAudio } from './utils/shouldRetryWithoutAudio.ts';
import type { SendRequest } from './types.ts';

async function send({ socket, remember }: Connection, sticker: ConversionResult, { destination, expiration }: SendRequest): Promise<Acknowledgment> {
  if (!isAllowedDestination(destination)) throw new Error('This destination is not allowed.');
  const { id, content } = await prepareSticker(socket, destination, sticker, expiration);
  remember(id, content);
  const acknowledgment = waitForAck(socket.ws, id);
  await socket.relayMessage(destination, content, { messageId: id });
  return acknowledgment;
}

export async function convertAndSend(activeConnection: Connection, sendRequest: SendRequest): Promise<ConversionResult> {
  const convert = (options: SendRequest['options']) => sendRequest.kind === 'photo' ? convertPhoto(sendRequest.file, options) : convertVideo(sendRequest.file, options);
  let sticker = await convert(sendRequest.options);
  let acknowledgment = await send(activeConnection, sticker, sendRequest);
  if (shouldRetryWithoutAudio(acknowledgment, !!sticker.audio)) {
    const warning = `WhatsApp rejected the audio (error ${acknowledgment.error})`;
    sticker = { ...await convert({ ...sendRequest.options, muted: true }), warning };
    acknowledgment = await send(activeConnection, sticker, sendRequest);
  }
  if (acknowledgment.result !== 'accepted') throw new SendError(acknowledgment);
  return sticker;
}

import type { ConversionResult } from '@sticker-bot/modules/media';
import { isAllowedDestination, waitForAck, type Acknowledgment, type Connection } from '@sticker-bot/modules/whatsapp';
import { prepareSticker } from '../prepareSticker/index.ts';
import type { SendRequest } from '../types.ts';

export async function relaySticker({ socket, remember }: Connection, sticker: ConversionResult, { destination, expiration }: SendRequest): Promise<Acknowledgment> {
  if (!isAllowedDestination(destination)) throw new Error('This destination is not allowed.');
  const { id, content } = await prepareSticker(socket, destination, sticker, expiration);
  remember(id, content);
  const acknowledgment = waitForAck(socket.ws, id);
  await socket.relayMessage(destination, content, { messageId: id });
  return acknowledgment;
}

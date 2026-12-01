/** Convert and send, retrying without audio if WhatsApp rejects the audio format. */
import { convertVideo, convertPhoto, type ConversionResult } from './converter.ts';
import { prepareSticker } from './sticker-with-audio.ts';
import { isAllowedDestination, type StickerRequest } from './request.ts';
import { waitForAck, type Connection, type Acknowledgment } from './whatsapp.ts';

/** WhatsApp restricted the account or chat. Further attempts can worsen the restriction. */
export const RESTRICTION_CODE = '463';

export class SendError extends Error {
  readonly code: string | undefined;
  constructor(acknowledgment: Acknowledgment) {
    super(acknowledgment.error === RESTRICTION_CODE
      ? 'WhatsApp restricted this send (error 463).'
      : `WhatsApp did not acknowledge the sticker (${acknowledgment.result}${acknowledgment.error ? `, error ${acknowledgment.error}` : ''}).`);
    this.code = acknowledgment.error;
  }
}

/** Retry format rejections without audio. Account restrictions block retries. */
export const shouldRetryWithoutAudio = ({ result, error }: Acknowledgment, hasAudio: boolean): boolean =>
  hasAudio && result === 'rejected' && error !== RESTRICTION_CODE;

export type SendRequest = Pick<StickerRequest, 'kind' | 'options' | 'destination' | 'expiration'> & { file: string };

async function send({ socket, remember }: Connection, sticker: ConversionResult, { destination, expiration }: SendRequest): Promise<Acknowledgment> {
  if (!isAllowedDestination(destination)) throw new Error('This destination is not allowed.');
  const { id, content } = await prepareSticker(socket, destination, sticker, expiration);
  remember(id, content);
  const acknowledgment = waitForAck(socket.ws, id);
  await socket.relayMessage(destination, content, { messageId: id });
  return acknowledgment;
}

export async function convertAndSend(connectionRef: Connection, sendRequest: SendRequest): Promise<ConversionResult> {
  const convert = (options: SendRequest['options']) => sendRequest.kind === 'photo' ? convertPhoto(sendRequest.file, options) : convertVideo(sendRequest.file, options);
  let sticker = await convert(sendRequest.options);
  let acknowledgment = await send(connectionRef, sticker, sendRequest);
  if (shouldRetryWithoutAudio(acknowledgment, !!sticker.audio)) {
    const warning = `WhatsApp rejected the audio (error ${acknowledgment.error})`;
    sticker = { ...await convert({ ...sendRequest.options, muted: true }), warning };
    acknowledgment = await send(connectionRef, sticker, sendRequest);
  }
  if (acknowledgment.result !== 'accepted') throw new SendError(acknowledgment);
  return sticker;
}

export function describeSticker(sticker: ConversionResult): string {
  const kb = (bytes: Buffer) => `${(bytes.length / 1000).toFixed(0)} KB`;
  if (!sticker.animated) return `photo, ${kb(sticker.webp)}`;
  const sound = sticker.audio ? `with sound (${kb(sticker.audio)})` : `without sound${sticker.warning ? ` (${sticker.warning})` : ''}`;
  return `${sticker.seconds.toFixed(1)} s, ${kb(sticker.webp)}, ${sound}`;
}

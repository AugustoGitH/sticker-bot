import type { Acknowledgment } from '@sticker-bot/modules/whatsapp';
import { RESTRICTION_CODE } from '../constants.ts';

export class SendError extends Error {
  readonly code: string | undefined;
  constructor(acknowledgment: Acknowledgment) {
    super(acknowledgment.error === RESTRICTION_CODE
      ? 'WhatsApp restricted this send (error 463).'
      : `WhatsApp did not acknowledge the sticker (${acknowledgment.result}${acknowledgment.error ? `, error ${acknowledgment.error}` : ''}).`);
    this.code = acknowledgment.error;
  }
}

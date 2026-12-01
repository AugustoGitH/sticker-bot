import type { Options } from '@sticker-bot/modules/media';

export type SendRequest = {
  file: string;
  kind: 'photo' | 'animated';
  options: Options;
  destination: string;
  /** Match the disappearing-message duration of the destination chat. */
  expiration?: number;
};

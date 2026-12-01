import type { WAMessage } from '@whiskeysockets/baileys';
import type { SendRequest, convertAndSend } from '@sticker-bot/modules/delivery';
import type { downloadLink } from '@sticker-bot/modules/links';
import type { Connection } from '@sticker-bot/modules/whatsapp';

export type Dependencies = {
  send: typeof convertAndSend;
  downloadLink: typeof downloadLink;
  downloadMedia: (message: WAMessage, activeConnection: Connection) => Promise<Buffer>;
  log: (text: string) => void;
  requestDelayMs: number;
};

export type StickerRequest = Omit<SendRequest, 'file'> & {
  size: number;
  /** TikTok or Instagram link in place of attached media. */
  link?: string;
  /** Message containing the media or link, either direct or quoted. */
  message: WAMessage;
  /** Media identity used for duplicate detection. */
  media: string;
  /** Whether the request originated in the self-chat. */
  selfChat: boolean;
};

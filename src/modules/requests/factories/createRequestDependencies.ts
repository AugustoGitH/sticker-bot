import { downloadMediaMessage } from '@whiskeysockets/baileys';
import { convertAndSend } from '@sticker-bot/modules/delivery';
import { downloadLink } from '@sticker-bot/modules/links';
import { logger } from '@sticker-bot/modules/whatsapp';
import { log } from '../../../runtime/terminal.ts';
import type { Dependencies } from '../types.ts';

export function createRequestDependencies(overrides: Partial<Dependencies> = {}): Dependencies {
  return {
    send: convertAndSend,
    downloadLink,
    downloadMedia: (message, { socket }) => downloadMediaMessage(message, 'buffer', {}, {
      logger,
      reuploadRequest: media => socket.updateMediaMessage(media),
    }),
    log,
    requestDelayMs: 2000,
    ...overrides,
  };
}

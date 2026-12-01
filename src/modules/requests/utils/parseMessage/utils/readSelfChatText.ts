import { normalizeMessageContent, type WAMessage } from '@whiskeysockets/baileys';
import { isSelfChat, type Owner } from '@sticker-bot/modules/whatsapp';
import { MAX_MESSAGE_AGE_MS } from '../constants.ts';

/** Read an owner-authored self-chat message as a possible reply to a clip prompt. */
export function readSelfChatText({ key, message, messageTimestamp }: WAMessage, owner: Owner | undefined, now = Date.now()): { text: string; quotedId?: string } | undefined {
  if (!key.fromMe || !(isSelfChat(key.remoteJid, owner) || isSelfChat(key.remoteJidAlt, owner))) return undefined;
  if (now - Number(String(messageTimestamp ?? 0)) * 1000 > MAX_MESSAGE_AGE_MS) return undefined;
  const content = normalizeMessageContent(message);
  const text = (content?.extendedTextMessage?.text ?? content?.conversation ?? '').trim();
  return text ? { text, quotedId: content?.extendedTextMessage?.contextInfo?.stanzaId ?? undefined } : undefined;
}

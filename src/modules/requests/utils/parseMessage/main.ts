/**
 * Identify sticker requests sent by the account owner.
 *
 * - In self-chat, accept media or a link alone or with options, and replies containing options.
 *   Treat other captions as notes.
 * - In other chats, require !sticker on the media, on the link, or in a reply.
 *
 * Ignore commands from other people.
 */

import { jidNormalizedUser, normalizeMessageContent, proto, type WAMessage } from '@whiskeysockets/baileys';
import { findLink } from '#modules/links';
import { parseOptions, type Options } from '#modules/media';
import { isAllowedDestination, isSelfChat, type Owner } from '#modules/whatsapp';
import { COMMAND, MAX_MESSAGE_AGE_MS, SECONDARY_UPLOADS } from './constants.ts';
import type { Media, ParseResult } from './types.ts';

const linkAsMedia = (): Media => ({ kind: 'animated', size: 0, caption: '', viewOnce: false, isLink: true });

function findMedia(raw: proto.IMessage | undefined | null): Media | undefined {
  const { imageMessage: photo, videoMessage: video, documentMessage: document } = normalizeMessageContent(raw) ?? {};
  const media = photo ?? video ?? document;
  if (!media) return undefined;
  const mimeType = media.mimetype ?? '';
  const kind = video || /^video\/|^image\/gif/.test(mimeType) ? 'animated' : photo || mimeType.startsWith('image/') ? 'photo' : undefined;
  return kind && {
    kind,
    size: Number(String(media.fileLength ?? 0)),
    hash: media.fileSha256?.length ? Buffer.from(media.fileSha256).toString('base64') : undefined,
    caption: media.caption ?? '',
    viewOnce: !!(raw?.viewOnceMessage ?? raw?.viewOnceMessageV2 ?? raw?.viewOnceMessageV2Extension ?? photo?.viewOnce ?? video?.viewOnce),
    expiration: media.contextInfo?.expiration || undefined,
  };
}

function isSecondaryUpload(message: proto.IMessage | null | undefined): boolean {
  return [message, message?.associatedChildMessage?.message]
    .some(m => SECONDARY_UPLOADS.has(m?.messageContextInfo?.messageAssociation?.associationType ?? -1));
}

/** Read an owner-authored self-chat message as a possible reply to a clip prompt. */
export function readSelfChatText({ key, message, messageTimestamp }: WAMessage, owner: Owner | undefined, now = Date.now()): { text: string; quotedId?: string } | undefined {
  if (!key.fromMe || !(isSelfChat(key.remoteJid, owner) || isSelfChat(key.remoteJidAlt, owner))) return undefined;
  if (now - Number(String(messageTimestamp ?? 0)) * 1000 > MAX_MESSAGE_AGE_MS) return undefined;
  const content = normalizeMessageContent(message);
  const text = (content?.extendedTextMessage?.text ?? content?.conversation ?? '').trim();
  return text ? { text, quotedId: content?.extendedTextMessage?.contextInfo?.stanzaId ?? undefined } : undefined;
}

export function parseMessage(message: WAMessage, owner: Owner | undefined, now = Date.now()): ParseResult | undefined {
  const { key, messageTimestamp } = message;
  if (!owner || !key.fromMe || !isAllowedDestination(key.remoteJid)) return undefined;
  if (now - Number(String(messageTimestamp ?? 0)) * 1000 > MAX_MESSAGE_AGE_MS) return undefined;
  if (isSecondaryUpload(message.message)) return undefined;
  const selfChat = isSelfChat(key.remoteJid, owner) || isSelfChat(key.remoteJidAlt, owner);

  const content = normalizeMessageContent(message.message);
  const direct = findMedia(message.message);
  const response = content?.extendedTextMessage;
  const text = (direct?.caption ?? response?.text ?? content?.conversation ?? '').trim();
  const command = COMMAND.test(text);
  if (!command && !selfChat) return undefined;

  const context = response?.contextInfo;
  const directLink = direct ? undefined : findLink(text);
  const directMedia = direct ?? (directLink && linkAsMedia());
  const quotedContent = normalizeMessageContent(context?.quotedMessage);
  const quotedLink = directMedia ? undefined : findLink(quotedContent?.extendedTextMessage?.text ?? quotedContent?.conversation);
  const media = directMedia ?? findMedia(context?.quotedMessage) ?? (quotedLink && linkAsMedia());
  const words = text.replace(COMMAND, '').replace(directLink ?? '', ' ').split(/\s+/).filter(Boolean);
  // An empty self-chat reply to a media message is not a request.
  if (!command && (!media || (!directMedia && !words.length))) return undefined;
  if (!media) return {
    error: /https?:\/\//i.test(text) ? 'Only TikTok and Instagram links are supported.' : 'Reply to a video, GIF, photo, or TikTok or Instagram link with !sticker.', selfChat,
  };
  if (media.viewOnce) return command ? { error: 'View-once media cannot be converted to a sticker.', selfChat } : undefined;

  let options: Options;
  try { options = parseOptions(words); }
  catch (error) { return command ? { error: (error as Error).message, selfChat } : undefined; }

  const link = directLink ?? (media.isLink ? quotedLink : undefined);
  const target: WAMessage = directMedia ? message : {
    ...message,
    key: {
      remoteJid: context?.remoteJid ?? key.remoteJid,
      id: context?.stanzaId,
      participant: key.remoteJid?.endsWith('@g.us') ? context?.participant : undefined,
      fromMe: selfChat || isSelfChat(context?.participant, owner),
    },
    message: context!.quotedMessage,
  };
  return {
    request: {
      kind: media.kind, size: media.size, link, media: link ? `link ${link}` : media.hash ?? `id ${target.key.id}`, options, message: target, selfChat,
      destination: selfChat ? jidNormalizedUser(owner.id) : key.remoteJid!,
      expiration: (direct ? direct.expiration : context?.expiration) || undefined,
    },
  };
}

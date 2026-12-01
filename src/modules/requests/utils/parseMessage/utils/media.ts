import { normalizeMessageContent, type proto } from '@whiskeysockets/baileys';
import { SECONDARY_UPLOADS } from '../constants.ts';
import type { Media } from '../types.ts';

export const linkAsMedia = (): Media => ({ kind: 'animated', size: 0, caption: '', viewOnce: false, isLink: true });

export function findMedia(raw: proto.IMessage | undefined | null): Media | undefined {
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

export function isSecondaryUpload(message: proto.IMessage | null | undefined): boolean {
  return [message, message?.associatedChildMessage?.message]
    .some(m => SECONDARY_UPLOADS.has(m?.messageContextInfo?.messageAssociation?.associationType ?? -1));
}

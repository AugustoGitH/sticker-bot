import type { proto } from '@whiskeysockets/baileys';

export const OWNER = { id: '5511999999999:7@s.whatsapp.net', lid: '123456:7@lid' };
export const SELF = '5511999999999@s.whatsapp.net', FRIEND = '5511888888888@s.whatsapp.net', GROUP = '123-456@g.us';
export const VIDEO = { videoMessage: { mimetype: 'video/mp4', fileLength: 1234 } };

export const reply = (text: string, quotedMessage: proto.IMessage = VIDEO, extra: proto.IContextInfo = {}) =>
  ({ extendedTextMessage: { text, contextInfo: { stanzaId: 'ORIGINAL', participant: FRIEND, quotedMessage, ...extra } } });

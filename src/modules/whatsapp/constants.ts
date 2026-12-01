import { DisconnectReason } from '@whiskeysockets/baileys';

/** Reconnecting cannot resolve these disconnect reasons. */
export const FATAL_DISCONNECTS: Record<number, string> = {
  [DisconnectReason.loggedOut]: 'Your phone disconnected the bot. Run "npm run logout", then reconnect.',
  [DisconnectReason.connectionReplaced]: 'Another bot instance is using this session. Close the other instance.',
  [DisconnectReason.forbidden]: 'WhatsApp refused the connection (403). Your account may be restricted. Stop retrying.',
};

export const MAX_SENT_MESSAGES = 50;

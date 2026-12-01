/**
 * Connect to the account as a linked device.
 *
 * Baileys decrypts messages in memory like WhatsApp Web. Only owner-authored messages
 * reach the handler. Using shouldIgnoreJid would avoid decryption but send a NACK 500
 * for each ignored message, unlike a regular client.
 */
import {
  DEFAULT_CONNECTION_CONFIG, DisconnectReason, fetchLatestWaWebVersion, jidNormalizedUser, makeWASocket,
  type BinaryNode, type Contact, type WAMessage, type WASocket, type proto,
} from '@whiskeysockets/baileys';
import { pino } from 'pino';
import qrcode from 'qrcode-terminal';
import { qrWithSecret, handleQrRefresh } from './pairing.ts';
import { printLine, clearScreen, log } from './terminal.ts';
import { openSession } from './session.ts';
import { lockSession } from './session-lock.ts';

export const logger = pino({ level: 'silent' }) as never;

export type Owner = Pick<Contact, 'id' | 'lid'>;

/** Match the owner by normalized phone JID or LID. */
export function isSelfChat(jid: string | null | undefined, owner: Owner | undefined): boolean {
  if (!jid || !owner) return false;
  const target = jidNormalizedUser(jid);
  return [owner.id, owner.lid].some(mine => !!mine && jidNormalizedUser(mine) === target);
}

/** Query the current client version because WhatsApp rejects outdated versions with 405. */
async function currentVersion() {
  const response = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(8000) }).catch(() => undefined);
  return response?.isLatest ? response.version : DEFAULT_CONNECTION_CONFIG.version;
}

/** Reconnecting cannot resolve these disconnect reasons. */
const FATAL_DISCONNECTS: Record<number, string> = {
  [DisconnectReason.loggedOut]: 'Your phone disconnected the bot. Run "npm run logout", then reconnect.',
  [DisconnectReason.connectionReplaced]: 'Another bot instance is using this session. Close the other instance.',
  [DisconnectReason.forbidden]: 'WhatsApp refused the connection (403). Your account may be restricted. Stop retrying.',
};
const MAX_SENT_MESSAGES = 50;

export type Connection = {
  /** The active socket changes on reconnect. */
  socket: WASocket;
  ownerJid: string;
  owner: Owner;
  /** Cache sent messages for devices that request a resend. */
  remember: (id: string, content: proto.IMessage) => void;
  close: () => void;
};

type Options = {
  /** Receive only messages authored by the owner. */
  onMessage?: (message: WAMessage) => void;
  /** Enable reconnects and notify the caller when the connection fails permanently. */
  onDisconnect?: (reason: string) => void;
};

/** Connect and show the pairing QR code if needed. */
export function connect({ onMessage, onDisconnect }: Options = {}): Promise<Connection> {
  const release = lockSession();
  const { state, save } = openSession();
  const sentMessages = new Map<string, proto.IMessage>();
  let connectionRef: Connection | undefined;
  let closed = false;
  let disconnects = 0;

  return new Promise((resolve, reject) => {
    const giveUp = (reason: string) => {
      closed = true;
      if (connectionRef) onDisconnect?.(reason);
      else reject(new Error(reason));
    };
    const reopen = (waitMs: number) => setTimeout(() => { if (!closed) open().catch((error: Error) => giveUp(error.message)); }, waitMs);

    const open = async () => {
      const socket = makeWASocket({
        version: await currentVersion(),
        auth: state,
        logger,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        shouldSyncHistoryMessage: () => false,
        generateHighQualityLinkPreview: false,
        emitOwnEvents: false,
        getMessage: async key => (key.id ? sentMessages.get(key.id) : undefined),
      });
      let currentQr: string | undefined;
      const showQr = (warning = '') => {
        if (!currentQr) return;
        // Clear expired QR codes from the terminal.
        clearScreen();
        if (warning) printLine(warning);
        printLine('\nOn your phone: Settings > Linked devices > Link a device\n');
        qrcode.generate(qrWithSecret(currentQr, state.creds.advSecretKey), { small: true }, printLine);
      };
      const { ws, sendNode } = socket;
      handleQrRefresh({ ws, sendNode, creds: state.creds }, () => showQr('WhatsApp requested a new QR code. Scan this one:'));
      socket.ev.on('creds.update', save);

      socket.ev.on('messages.upsert', ({ messages }) => {
        for (const message of messages) if (message.key.fromMe) onMessage?.(message);
      });

      socket.ev.on('connection.update', ({ connection, lastDisconnect, qr, isNewLogin }) => {
        if (qr) {
          currentQr = qr;
          showQr();
        }
        if (isNewLogin) printLine('QR code accepted. Finishing connection...');
        if (connection === 'open') {
          disconnects = 0;
          const current = { socket, ownerJid: jidNormalizedUser(socket.user!.id), owner: socket.user! };
          if (connectionRef) {
            Object.assign(connectionRef, current);
            log('Reconnected');
            return;
          }
          connectionRef = {
            ...current,
            remember: (id, content) => {
              sentMessages.set(id, content);
              if (sentMessages.size > MAX_SENT_MESSAGES) sentMessages.delete(sentMessages.keys().next().value!);
            },
            close: () => { closed = true; connectionRef?.socket.end(undefined); release(); },
          };
          resolve(connectionRef);
        }
        if (connection === 'close' && !closed) {
          const code = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
          // Status 515 is a normal restart after QR pairing.
          if (code === DisconnectReason.restartRequired) return void reopen(500);
          if (code !== undefined && FATAL_DISCONNECTS[code]) return giveUp(FATAL_DISCONNECTS[code]);
          disconnects++;
          // Retry indefinitely only for a paired device running in persistent mode.
          if (!(onDisconnect && state.creds.me) && disconnects >= 3) return giveUp(`Could not connect (code ${code ?? 'unknown'}).`);
          const waitMs = Math.min(60_000, 1000 * 2 ** Math.min(disconnects, 6));
          if (connectionRef) log(`Connection lost (code ${code ?? 'unknown'}). Retrying in ${waitMs / 1000} s`);
          reopen(waitMs);
        }
      });
    };
    open().catch(reject);
  });
}

export type Acknowledgment = { result: 'accepted' | 'rejected' | 'no response'; error?: string };

/** Wait for the server acknowledgment. Successful sends do not emit messages.update. */
export function waitForAck(ws: Pick<WASocket['ws'], 'on' | 'off'>, id: string, timeoutMs = 20_000): Promise<Acknowledgment> {
  return new Promise(resolve => {
    const finish = (acknowledgment: Acknowledgment) => {
      clearTimeout(timer);
      ws.off('CB:ack,class:message', listen);
      resolve(acknowledgment);
    };
    const listen = ({ attrs }: BinaryNode) => {
      if (attrs.id !== id) return;
      finish(attrs.error ? { result: 'rejected', error: attrs.error } : { result: 'accepted' });
    };
    const timer = setTimeout(() => finish({ result: 'no response' }), timeoutMs);
    ws.on('CB:ack,class:message', listen);
  });
}

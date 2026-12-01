/**
 * Connect to the account as a linked device.
 *
 * Baileys decrypts messages in memory like WhatsApp Web. Only owner-authored messages
 * reach the handler. Using shouldIgnoreJid would avoid decryption but send a NACK 500
 * for each ignored message, unlike a regular client.
 */

import { DEFAULT_CONNECTION_CONFIG, DisconnectReason, fetchLatestWaWebVersion, jidNormalizedUser, makeWASocket, type proto } from '@whiskeysockets/baileys';
import { clearScreen, log, printLine } from '../../runtime/terminal.ts';
import { lockSession } from '../../storage/session-lock.ts';
import { openSession } from '../../storage/session.ts';
import { FATAL_DISCONNECTS, MAX_SENT_MESSAGES } from './constants.ts';
import { logger } from './libs/logger.ts';
import { handleQrRefresh, qrWithSecret } from './pairing/index.ts';
import type { Connection, Options } from './types.ts';
import qrcode from 'qrcode-terminal';

/** Query the current client version because WhatsApp rejects outdated versions with 405. */
async function currentVersion() {
  const response = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(8000) }).catch(() => undefined);
  return response?.isLatest ? response.version : DEFAULT_CONNECTION_CONFIG.version;
}

/** Connect and show the pairing QR code if needed. */
export function connect({ onMessage, onDisconnect }: Options = {}): Promise<Connection> {
  const release = lockSession();
  const { state, save } = openSession();
  const sentMessages = new Map<string, proto.IMessage>();
  let activeConnection: Connection | undefined;
  let closed = false;
  let disconnects = 0;

  return new Promise((resolve, reject) => {
    const giveUp = (reason: string) => {
      closed = true;
      if (activeConnection) onDisconnect?.(reason);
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
          if (activeConnection) {
            Object.assign(activeConnection, current);
            log('Reconnected');
            return;
          }
          activeConnection = {
            ...current,
            remember: (id, content) => {
              sentMessages.set(id, content);
              if (sentMessages.size > MAX_SENT_MESSAGES) sentMessages.delete(sentMessages.keys().next().value!);
            },
            close: () => { closed = true; activeConnection?.socket.end(undefined); release(); },
          };
          resolve(activeConnection);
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
          if (activeConnection) log(`Connection lost (code ${code ?? 'unknown'}). Retrying in ${waitMs / 1000} s`);
          reopen(waitMs);
        }
      });
    };
    open().catch(reject);
  });
}

/**
 * QR pairing refresh workaround.
 *
 * Since July 2026 WhatsApp has sent companion_reg_refresh to unpaired devices to retire the
 * advertised QR secret. Baileys rc14 and 7.0.0 ignore the notification, leaving the phone
 * unable to connect. Rotate the secret and redraw the QR code with the same reference.
 *
 * Track the upstream fix at https://github.com/WhiskeySockets/Baileys/pull/2765.
 */
import { randomBytes } from 'node:crypto';
import { printLine } from './terminal.ts';
import type { AuthenticationCreds, BinaryNode, WASocket } from '@whiskeysockets/baileys';

const ACCEPTED_CHILDREN = ['companion_reg_refresh', 'pair-device-rotate-qr'];
/** QR fields are the reference, noise key, identity key, advertising secret and platform. */
const SECRET_INDEX = 3;

/** Baileys captures the secret at connection time. Always render the current secret. */
export function qrWithSecret(qr: string, secret: string): string {
  const fields = qr.split(',');
  if (fields.length !== 5) throw new Error('The QR code format has changed.');
  fields[SECRET_INDEX] = secret;
  return fields.join(',');
}

type Target = Pick<WASocket, 'sendNode'> & { ws: Pick<WASocket['ws'], 'on'>; creds: AuthenticationCreds };

export function handleQrRefresh({ ws, sendNode, creds }: Target, onRefresh: () => void): void {
  ws.on('CB:notification,type:companion_reg_refresh', (warning: BinaryNode) => {
    // Rotating the secret of a paired device would break its session.
    if (creds.me) return;
    const children = Array.isArray(warning.content) ? warning.content : [];
    if (!children.some(child => ACCEPTED_CHILDREN.includes(child.tag))) return;
    creds.advSecretKey = randomBytes(32).toString('base64');
    // Before pairing, the Baileys acknowledgment fails because creds.me.id is unavailable.
    const { id, from, type } = warning.attrs;
    sendNode({ tag: 'ack', attrs: { id: id!, to: from!, class: 'notification', type: type! } })
      .catch((error: Error) => printLine(`Could not acknowledge the QR code refresh: ${error.message}`));
    onRefresh();
  });
}

import { SECRET_INDEX } from '../constants.ts';

/** Baileys captures the secret at connection time. Always render the current secret. */
export function qrWithSecret(qr: string, secret: string): string {
  const fields = qr.split(',');
  if (fields.length !== 5) throw new Error('The QR code format has changed.');
  fields[SECRET_INDEX] = secret;
  return fields.join(',');
}

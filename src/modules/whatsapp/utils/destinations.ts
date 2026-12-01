import { jidNormalizedUser } from '@whiskeysockets/baileys';
import type { Owner } from '../types.ts';

/** Allow contacts and groups. Exclude status, channels and broadcast lists. */
export const isAllowedDestination = (jid: string | null | undefined): boolean => /@(s\.whatsapp\.net|lid|g\.us)$/.test(jid ?? '');

/** Match the owner by normalized phone JID or LID. */
export function isSelfChat(jid: string | null | undefined, owner: Owner | undefined): boolean {
  if (!jid || !owner) return false;
  const target = jidNormalizedUser(jid);
  return [owner.id, owner.lid].some(mine => !!mine && jidNormalizedUser(mine) === target);
}

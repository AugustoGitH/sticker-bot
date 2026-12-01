import type { BinaryNode, WASocket } from '@whiskeysockets/baileys';
import type { Acknowledgment } from '../types.ts';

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

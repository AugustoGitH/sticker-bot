import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { initAuthCreds } from '@whiskeysockets/baileys';
import { handleQrRefresh, qrWithSecret } from '../pairing/index.ts';
import { isSelfChat, waitForAck } from '../index.ts';

test('only the account owner matches the self-chat', () => {
  const owner = { id: '5511999999999:7@s.whatsapp.net', lid: '123456:7@lid' };
  assert.equal(isSelfChat('5511999999999@s.whatsapp.net', owner), true);
  assert.equal(isSelfChat('123456@lid', owner), true);
  assert.equal(isSelfChat('5511888888888@s.whatsapp.net', owner), false);
  assert.equal(isSelfChat('123-456@g.us', owner), false);
  assert.equal(isSelfChat('5511999999999@s.whatsapp.net', undefined), false);
});

test('pairing refreshes the secret, acknowledges the notification and redraws the QR code', async () => {
  const prepare = () => {
    const ws = new EventEmitter(), sentNodes: unknown[] = [], creds = initAuthCreds();
    let refreshes = 0;
    handleQrRefresh({ ws: ws as never, creds, sendNode: async node => { sentNodes.push(node); } }, () => { refreshes++; });
    const notify = (child: string) => ws.emit('CB:notification,type:companion_reg_refresh', {
      tag: 'notification', attrs: { from: 's.whatsapp.net', id: '7', type: 'companion_reg_refresh' }, content: [{ tag: child, attrs: {} }],
    });
    return { creds, sentNodes, notify, refreshes: () => refreshes };
  };

  const fresh = prepare(), oldSecret = fresh.creds.advSecretKey;
  fresh.notify('companion_reg_refresh');
  assert.notEqual(fresh.creds.advSecretKey, oldSecret);
  assert.equal(Buffer.from(fresh.creds.advSecretKey, 'base64').length, 32);
  assert.equal(fresh.refreshes(), 1);
  assert.deepEqual(fresh.sentNodes, [{ tag: 'ack', attrs: { id: '7', to: 's.whatsapp.net', class: 'notification', type: 'companion_reg_refresh' } }]);
  fresh.notify('pair-device-rotate-qr');
  assert.equal(fresh.refreshes(), 2);
  fresh.notify('something-else');
  assert.equal(fresh.refreshes(), 2);

  const paired = prepare();
  paired.creds.me = { id: '5511999999999:7@s.whatsapp.net' };
  const retained = paired.creds.advSecretKey;
  paired.notify('companion_reg_refresh');
  assert.equal(paired.creds.advSecretKey, retained);

  const prefix = 'https://wa.me/settings/linked_devices#';
  assert.equal(qrWithSecret(`${prefix}2@ref,noise,identity,old,1`, 'new'), `${prefix}2@ref,noise,identity,new,1`);
  assert.throws(() => qrWithSecret('a,b', 'new'), /QR code format has changed/);
});

test('acknowledgments handle success, rejection and timeout without leaking listeners', async () => {
  const ws = new EventEmitter();
  const ack = (attrs: Record<string, string>) => ws.emit('CB:ack,class:message', { tag: 'ack', attrs });
  const accepted = waitForAck(ws as never, 'A'), rejected = waitForAck(ws as never, 'B');
  ack({ id: 'other', error: '500' });
  ack({ id: 'A' });
  ack({ id: 'B', error: '479' });
  assert.deepEqual(await accepted, { result: 'accepted' });
  assert.deepEqual(await rejected, { result: 'rejected', error: '479' });
  assert.deepEqual(await waitForAck(ws as never, 'C', 20), { result: 'no response' });
  assert.equal(ws.listenerCount('CB:ack,class:message'), 0);
});

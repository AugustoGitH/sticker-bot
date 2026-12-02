import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { proto, WAMessage } from '@whiskeysockets/baileys';
import { ClipRequiredError } from '@sticker-bot/modules/media';
import { RequestHandler } from '../index.ts';
import { MAX_EXTERNAL_SENDS_PER_HOUR } from '../constants.ts';
import { RESTRICTION_CODE, SendError, type SendRequest } from '@sticker-bot/modules/delivery';
import { OWNER, SELF, FRIEND, GROUP, VIDEO, reply } from './messages.ts';

/** Exercise the handler with simulated downloads, delivery and WhatsApp feedback. */
function makeBot(options: { send?: (sendRequest: SendRequest) => Promise<void>; warning?: string } = {}) {
  const outgoing: string[] = [], sends: SendRequest[] = [], texts: { to: string; text: string }[] = [], reactions: string[] = [], lines: string[] = [];
  let n = 0;
  const socket = { sendMessage: async (jid: string, c: { text?: string; react?: { text: string } }) => {
    outgoing.push(jid);
    if (c.react) reactions.push(c.react.text); else texts.push({ to: jid, text: c.text! });
    return { key: { id: `BOT${n++}` } };
  } };
  const activeConnection = { socket, ownerJid: SELF, owner: OWNER } as never;
  const bot = new RequestHandler(() => activeConnection, {
    requestDelayMs: 0, log: t => { lines.push(t); }, downloadMedia: async () => Buffer.from('video'), downloadLink: async () => '/tmp/x',
    send: async (_connection, sendRequest) => {
      await options.send?.(sendRequest);
      sends.push(sendRequest);
      return { webp: Buffer.alloc(1000), animated: true, seconds: 3, warning: options.warning, audio: options.warning ? undefined : Buffer.alloc(10) };
    },
  });
  let id = 0;
  const receive = async (message: proto.IMessage, remoteJid = SELF, key: Partial<WAMessage['key']> = {}) => {
    bot.receive({ key: { fromMe: true, remoteJid, id: `M${id++}`, ...key }, message, messageTimestamp: Math.floor(Date.now() / 1000) } as WAMessage);
    await bot.waitUntilIdle();
  };
  return { bot, receive, outgoing, sends, texts, reactions, lines };
}
const media = (hash: string) => ({ videoMessage: { ...VIDEO.videoMessage, fileSha256: Buffer.from(hash) } });

test('bot serves self-chat requests, reacts and ignores duplicates', async () => {
  const b = makeBot();
  await b.receive(media('a'));
  assert.deepEqual([b.sends.length, b.sends[0]!.destination, b.reactions], [1, SELF, ['⏳', '✅']]);
  await b.receive(media('a'));
  await b.receive(media('b'), SELF, { id: 'M0' });
  assert.equal(b.sends.length, 1);
  assert.deepEqual(b.lines.slice(1), ['Ignored: duplicate request (same media and options)', 'Ignored: WhatsApp delivered the same message again']);
  await b.receive({ conversation: 'buy bread' });
  await b.receive(media('c'), FRIEND);
  await b.receive(reply('!sticker', media('d')), FRIEND, { fromMe: false });
  assert.equal(b.sends.length, 1, 'none of these are requests');
  const mutedResult = makeBot({ warning: 'the video has no audio' });
  await mutedResult.receive(media('a'));
  assert.deepEqual(mutedResult.texts, [{ to: SELF, text: '🔇 *Sticker sent without sound*\nthe video has no audio' }]);
});

test('help answers once in self-chat without queuing a conversion', async () => {
  const b = makeBot();
  const help = { conversation: '!sticker help' };
  await b.receive(help, SELF, { fromMe: false });
  await b.receive(help, SELF, { id: 'HELP' });
  await b.receive(help, SELF, { id: 'HELP' });
  assert.equal(b.texts.length, 1);
  assert.equal(b.texts[0]!.to, SELF);
  assert.match(b.texts[0]!.text, /!sticker mute 0:02-0:06/);
  assert.equal(b.sends.length, 0);
});

test('other chats receive only the sticker and notices go to self-chat', async () => {
  const b = makeBot({ send: async ({ options }) => { if (options.muted) throw new Error('conversion failed'); } });
  await b.receive(reply('!sticker', media('a')), FRIEND);
  assert.deepEqual([b.sends[0]!.destination, b.outgoing], [FRIEND, []], 'no reactions or text');
  await b.receive(reply('!sticker mute', media('a')), GROUP);
  await b.receive({ conversation: '!sticker' }, GROUP);
  assert.ok(b.outgoing.length === 2 && b.outgoing.every(jid => jid === SELF));
  assert.equal(b.texts[0]!.text, '⚠️ *Sticker couldn’t be sent*\nconversion failed\n\n_Request from another chat_');
  assert.equal(b.sends.length, 1);
});

test('bot asks for the clip range and sends to the original destination', async () => {
  const b = makeBot({ send: async ({ options }) => { if (!options.clip) throw new ClipRequiredError('This video is 0:34 long. Stickers support up to 10 s.'); } });
  await b.receive(reply('!sticker mute', media('a')), FRIEND);
  assert.match(b.texts[0]!.text, /Choose your clip\*\nThis video is 0:34/);
  assert.deepEqual([b.texts[0]!.to, b.sends.length], [SELF, 0]);
  await b.receive(reply('0:12-0:20', undefined, { stanzaId: 'BOT0', quotedMessage: { conversation: 'prompt' } }));
  assert.deepEqual([b.sends[0]!.destination, b.sends[0]!.options], [FRIEND, { muted: true, fullFrame: false, clip: { start: 12, end: 20 } }]);
  await b.receive(media('b'));
  assert.ok(b.reactions.includes('✂️'));
  await b.receive({ conversation: '0:05' });
  assert.deepEqual([b.sends[1]!.destination, b.sends[1]!.options.clip], [SELF, { start: 5 }]);
});

test('hourly limit and restriction pause apply only to other chats', async () => {
  const b = makeBot();
  for (let i = 0; i <= MAX_EXTERNAL_SENDS_PER_HOUR; i++) await b.receive(reply('!sticker', media(`v${i}`)), FRIEND);
  assert.equal(b.sends.length, MAX_EXTERNAL_SENDS_PER_HOUR);
  assert.match(b.texts.at(-1)!.text, /Limit of 20 stickers per hour/);
  await b.receive(media('self'));
  assert.equal(b.sends.length, MAX_EXTERNAL_SENDS_PER_HOUR + 1);

  let restricted = true;
  const r = makeBot({ send: async ({ destination }) => { if (restricted && destination === FRIEND) throw new SendError({ result: 'rejected', error: RESTRICTION_CODE }); } });
  await r.receive(reply('!sticker', media('a')), FRIEND);
  assert.match(r.texts[0]!.text, /error 463.*until you restart/);
  restricted = false;
  await r.receive(reply('!sticker', media('b')), GROUP);
  assert.match(r.texts[1]!.text, /paused until you restart/);
  assert.equal(r.sends.length, 0);
  await r.receive(media('c'));
  assert.equal(r.sends.length, 1, 'self-chat keeps working');
});

test('a full queue sends a notice and failures do not block later requests', async () => {
  let release = () => {};
  const blocked = new Promise<void>(ok => { release = ok; });
  const b = makeBot({ send: async ({ options }) => { await blocked; if (options.fullFrame) throw new Error('broken'); } });
  const allRequests = Array.from({ length: 7 }, (_, i) => b.receive(i === 1 ? { videoMessage: { ...media('x').videoMessage, caption: 'full' } } : media(`f${i}`)));
  release();
  await Promise.all(allRequests);
  assert.equal(b.sends.length, 4);
  assert.equal(b.reactions.filter(emoji => emoji === '🕒').length, 4);
  assert.equal(b.texts.filter(t => /All 5 slots are busy/.test(t.text)).length, 2);
  assert.ok(b.reactions.includes('❌') && b.lines.includes('Failed: broken'));
  await b.receive(media('later'));
  assert.equal(b.sends.length, 5);
});

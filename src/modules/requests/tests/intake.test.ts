import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proto, type WAMessage } from '@whiskeysockets/baileys';
import { parseMessage, readSelfChatText } from '../utils/index.ts';
import { DuplicateTracker, PendingClips } from '../stores/index.ts';
import { OWNER, SELF, FRIEND, GROUP, VIDEO, reply } from './messages.ts';

function read(message: proto.IMessage, key: Partial<WAMessage['key']> = {}, ageMs = 0) {
  const now = Date.now();
  return parseMessage({ key: { fromMe: true, remoteJid: SELF, id: 'A', ...key }, message, messageTimestamp: Math.floor((now - ageMs) / 1000) } as WAMessage, OWNER, now);
}
const request = (...args: Parameters<typeof read>) => { const l = read(...args); return l && 'request' in l ? l.request : undefined; };
const error = (...args: Parameters<typeof read>) => { const l = read(...args); return l && 'error' in l ? l.error : undefined; };

const withCaption = (caption: string) => ({ videoMessage: { ...VIDEO.videoMessage, caption } });

test('self-chat accepts media with no caption or with options alone', () => {
  const basic = request(VIDEO)!;
  assert.deepEqual([basic.kind, basic.size, basic.options.muted, basic.selfChat, basic.destination], ['animated', 1234, false, true, SELF]);
  assert.equal(request(VIDEO, { remoteJid: '123456@lid' })?.destination, SELF);
  assert.equal(request({ imageMessage: { mimetype: 'image/jpeg' } })?.kind, 'photo');
  assert.equal(request({ documentMessage: { mimetype: 'image/gif' } })?.kind, 'animated');
  assert.equal(request({ documentWithCaptionMessage: { message: { documentMessage: { mimetype: 'image/png', caption: 'full' } } } })?.options.fullFrame, true);
  assert.deepEqual(request(withCaption('mute 0:02-0:05'))?.options, { muted: true, fullFrame: false, clip: { start: 2, end: 5 } });
  assert.equal(request(withCaption('!sticker mute'))?.options.muted, true);
  assert.equal(request(reply('mute'))?.message.key.id, 'ORIGINAL');
  for (const ignored of [reply('how cool'), reply(''), withCaption('Anna birthday party'), withCaption('2024'),
    { documentMessage: { mimetype: 'application/pdf' } }, { conversation: 'mute' }]) assert.equal(read(ignored), undefined);
  assert.equal(read(VIDEO, {}, 11 * 60_000), undefined, 'old');
});

test('other chats require the owner to use !sticker and keep the same destination', () => {
  for (const jid of [FRIEND, GROUP, '777@lid']) {
    const p = request(reply('!sticker mute 0:01-0:03'), { remoteJid: jid })!;
    assert.deepEqual([p.destination, p.selfChat, p.options.muted, p.options.clip?.end, p.message.key.id, p.message.key.fromMe], [jid, false, true, 3, 'ORIGINAL', false]);
  }
  assert.equal(request(reply('!sticker'), { remoteJid: GROUP })?.message.key.participant, FRIEND);
  assert.equal(request(reply('!sticker', VIDEO, { participant: SELF }), { remoteJid: FRIEND })?.message.key.fromMe, true);
  assert.equal(request(withCaption('!STICKER full'), { remoteJid: FRIEND })?.options.fullFrame, true);
  assert.equal(request(reply('!sticker', VIDEO, { expiration: 86400 }), { remoteJid: FRIEND })?.expiration, 86400);

  for (const ignored of [VIDEO, reply('mute'), reply('!stickers'), reply('look !sticker'), withCaption('mute')])
    assert.equal(read(ignored, { remoteJid: FRIEND }), undefined);
  assert.equal(read(reply('!sticker'), { remoteJid: FRIEND, fromMe: false }), undefined, 'someone else cannot issue commands');
  for (const jid of ['status@broadcast', '1@newsletter', '1@broadcast']) assert.equal(read(reply('!sticker'), { remoteJid: jid }), undefined, jid);
  assert.match(error({ conversation: '!sticker' }, { remoteJid: FRIEND })!, /Reply to a video, GIF, photo, or/);
  assert.match(error(reply('!sticker rotate'), { remoteJid: FRIEND })!, /Unknown option/);
  for (const onceOnly of [{ viewOnceMessageV2: { message: VIDEO } }, { videoMessage: { ...VIDEO.videoMessage, viewOnce: true } }])
    assert.match(error(reply('!sticker', onceOnly), { remoteJid: FRIEND })!, /View-once/);
});

test('repeated messages, identical media and secondary HD uploads are deduplicated', () => {
  const video = { videoMessage: { ...VIDEO.videoMessage, fileSha256: Buffer.from('video-hash') } };
  const r = new DuplicateTracker();
  assert.equal(r.isDuplicateMessage('A'), false);
  assert.equal(r.isDuplicateMessage('A'), true, 'same ID via phone number or LID');
  assert.equal(r.isDuplicateMessage('B'), false);

  const direct = request(video)!, response = request(reply('!sticker', video))!;
  assert.equal(direct.media, response.media);
  assert.equal(r.isDuplicateRequest(direct, 0), false);
  assert.equal(r.isDuplicateRequest(response, 1_000), true, 'in progress');
  assert.equal(r.isDuplicateRequest(request(reply('!sticker mute', video))!, 1_000), false, 'different option');
  assert.equal(r.isDuplicateRequest(request(reply('!sticker', video), { remoteJid: FRIEND })!, 1_000), false, 'another chat');
  r.finish(direct, true, 10_000);
  assert.equal(r.isDuplicateRequest(response, 69_000), true, 'within 60 seconds');
  assert.equal(r.isDuplicateRequest(response, 70_000), false, 'can repeat after expiry');
  r.finish(response, false, 71_000);
  assert.equal(r.isDuplicateRequest(direct, 71_000), false, 'can retry immediately after failure');

  const { AssociationType } = proto.MessageAssociation;
  for (const associationType of [AssociationType.HD_VIDEO_DUAL_UPLOAD, AssociationType.HEVC_VIDEO_DUAL_UPLOAD]) {
    const context = { messageContextInfo: { messageAssociation: { associationType } } };
    assert.equal(read({ ...video, ...context }), undefined);
    assert.equal(read({ associatedChildMessage: { message: { ...video, ...context } } }), undefined);
    assert.equal(read({ associatedChildMessage: { message: video }, ...context }), undefined);
  }
  assert.ok(request({ ...video, messageContextInfo: { messageAssociation: { associationType: AssociationType.MEDIA_ALBUM } } }), 'albums still qualify');
});

const TIKTOK = 'https://vm.tiktok.com/ZMabc/', REEL = 'https://www.instagram.com/reel/Chunk8-jurw/?igsh=x';

test('links work alone in self-chat and require !sticker elsewhere', () => {
  assert.deepEqual([request({ conversation: TIKTOK })?.link, request({ conversation: TIKTOK })?.media], [TIKTOK, `link ${TIKTOK}`]);
  assert.deepEqual(request({ extendedTextMessage: { text: `${REEL} mute 0:01-0:05` } })?.options, { muted: true, fullFrame: false, clip: { start: 1, end: 5 } });
  assert.equal(read({ conversation: `great recipe ${TIKTOK}` }), undefined, 'note');
  assert.equal(read({ conversation: 'https://youtube.com/x' }), undefined);
  assert.equal(read({ conversation: TIKTOK }, { remoteJid: FRIEND }), undefined, 'another chat without a command');

  const quotedMedia = { conversation: `look ${TIKTOK} haha` };
  const p = request(reply('!sticker full', quotedMedia), { remoteJid: FRIEND })!;
  assert.deepEqual([p.link, p.destination, p.options.fullFrame, p.message.key.id], [TIKTOK, FRIEND, true, 'ORIGINAL']);
  assert.equal(request(reply('mute', quotedMedia))?.link, TIKTOK);
  assert.equal(request({ conversation: `!sticker ${REEL}` }, { remoteJid: GROUP })?.link, REEL);
  assert.equal(request(reply(`!sticker ${REEL}`, VIDEO), { remoteJid: FRIEND })?.link, REEL, 'explicit link takes precedence over quoted media');
  assert.equal(request(reply('!sticker', VIDEO), { remoteJid: FRIEND })?.link, undefined);
  assert.match(error({ conversation: '!sticker https://youtube.com/x' }, { remoteJid: FRIEND })!, /Only TikTok and Instagram links/);
});

test('clip prompts handle quoted and standalone replies, errors, expiry and other chats', () => {
  const longVideo = request(reply('!sticker mute', VIDEO), { remoteJid: FRIEND })!;
  const p = new PendingClips();
  const quote = (text: string, quotedId?: string) => ({ text, quotedId });
  assert.equal(p.reply(quote('0:12-0:20')), undefined, 'nothing pending');

  p.store('PROMPT', longVideo, 0);
  assert.equal(p.reply(quote('0:12-0:20', 'OTHER'), 1), undefined, 'quoted another message');
  assert.equal(p.reply(quote('buy bread'), 1), undefined, 'ordinary text');
  assert.deepEqual(p.reply(quote('no idea', 'PROMPT'), 1), { error: 'Reply with just a clip range, for example 0:12-0:20.', selfChat: true });
  const r = p.reply(quote('0:12-0:20 full', 'PROMPT'), 1);
  assert.ok(r && 'request' in r);
  assert.deepEqual([r.request.destination, r.request.options], [FRIEND, { muted: true, fullFrame: true, clip: { start: 12, end: 20 } }]);
  assert.equal(p.reply(quote('0:12-0:20', 'PROMPT'), 1), undefined, 'already answered');

  p.store('A', longVideo, 0);
  p.store('B', request(VIDEO)!, 0);
  const standalone = p.reply(quote('0:03'), 1);
  assert.ok(standalone && 'request' in standalone && standalone.request.destination === SELF, 'applies to the most recent request');
  p.forget(longVideo);
  assert.equal(p.reply(quote('0:03', 'A'), 1), undefined);
  p.store('C', longVideo, 0);
  assert.equal(p.reply(quote('0:03', 'C'), 61 * 60_000), undefined, 'expired');

  const text = (key: Partial<WAMessage['key']>) => readSelfChatText({ key: { fromMe: true, remoteJid: SELF, id: 'A', ...key },
    message: reply('0:12'), messageTimestamp: Math.floor(Date.now() / 1000) } as WAMessage, OWNER);
  assert.deepEqual(text({}), { text: '0:12', quotedId: 'ORIGINAL' });
  assert.equal(text({ remoteJid: FRIEND }), undefined);
  assert.equal(text({ fromMe: false }), undefined);
});

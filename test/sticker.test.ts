import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { initAuthCreds, proto, type WAMessage } from '@whiskeysockets/baileys';
import { ClipRequiredError, convertPhoto, convertVideo, parseOptions } from '@sticker-bot/modules/media';
import { selectClip } from '../src/modules/media/utils/index.ts';
import { LIMITS } from '../src/modules/media/constants.ts';
import { RequestHandler } from '@sticker-bot/modules/requests';
import { MAX_EXTERNAL_SENDS_PER_HOUR } from '../src/modules/requests/constants.ts';
import { STICKER_AUDIO_BYTES } from '../src/modules/delivery/prepareSticker/constants.ts';
import { installEncoder } from '../src/modules/delivery/prepareSticker/libs/index.ts';
import { buildEnvelope, readEnvelope, readFields } from '../src/modules/delivery/prepareSticker/utils/envelope.ts';
import type { TaggedMessage } from '../src/modules/delivery/prepareSticker/types.ts';
import { findLink } from '@sticker-bot/modules/links';
import { resolveLink, withRetries } from '../src/modules/links/services/index.ts';
import { explainFailure } from '../src/modules/links/utils/index.ts';
import { storyIdFromThumbnail } from '../src/modules/links/stories/providers/apify.ts';
import { parseStory } from '../src/modules/links/stories/utils/index.ts';
import { ProviderPool } from '../src/modules/links/stories/main.ts';
import { handleQrRefresh, qrWithSecret } from '../src/modules/whatsapp/pairing/index.ts';
import { RESTRICTION_CODE, SendError, type SendRequest } from '@sticker-bot/modules/delivery';
import { shouldRetryWithoutAudio } from '../src/modules/delivery/utils/index.ts';
import { parseMessage, readSelfChatText } from '../src/modules/requests/utils/index.ts';
import { DuplicateTracker, PendingClips } from '../src/modules/requests/stores/index.ts';
import { measureAnimation } from '../src/modules/media/webp/index.ts';
import { readPackMetadata } from '../src/modules/media/webp/utils/readPackMetadata.ts';
import { isSelfChat, waitForAck } from '@sticker-bot/modules/whatsapp';
import { lockSession } from '../src/storage/session-lock.ts';
import { storagePaths } from '../src/storage/storage-paths.ts';
import { openSession, openVault } from '../src/storage/session.ts';

const fields = readFields;

const sticker = { url: 'https://example.test/f', mimetype: 'image/webp', isAnimated: true, width: 512, height: 512 };
const audio = { url: 'https://example.test/a', mimetype: 'audio/ogg; codecs=opus', seconds: 3, streamingSidecar: Buffer.from('sidecar') };
const tagged = (): TaggedMessage => ({ stickerMessage: sticker, [STICKER_AUDIO_BYTES]: buildEnvelope(sticker, audio) });

function verifyEnvelope(message: Uint8Array): void {
  const root = fields(message);
  assert.equal(root.has(26), false, 'the plain sticker must be excluded');
  const bytes = fields(fields(root.get(134)!).get(1)!).get(26)!;
  assert.equal(proto.Message.StickerMessage.decode(bytes).url, sticker.url);
  const sound = proto.Message.AudioMessage.decode(fields(bytes).get(26)!);
  assert.equal(sound.seconds, 3);
  assert.equal(Buffer.from(sound.streamingSidecar!).toString(), 'sidecar');
}

test('installing the encoder preserves ordinary messages byte for byte', () => {
  const plain = { stickerMessage: sticker };
  const before = Buffer.from(proto.Message.encode(plain).finish());
  installEncoder();
  assert.deepEqual(Buffer.from(proto.Message.encode(plain).finish()), before);
});

test('a tagged sticker uses envelope 134 > 1 > 26 > 26', () => {
  installEncoder();
  verifyEnvelope(proto.Message.encode(tagged()).finish());
});

test('the deviceSentMessage copy keeps the envelope', () => {
  installEncoder();
  const bytes = proto.Message.encode({ deviceSentMessage: { destinationJid: '1@s.whatsapp.net', message: { ...tagged() } } }).finish();
  verifyEnvelope(fields(fields(bytes).get(31)!).get(2)!);
});

test('options accept mute, full and a clip range', () => {
  assert.deepEqual(parseOptions(['MUTE', 'full', '0:12-0:18']), { muted: true, fullFrame: true, clip: { start: 12, end: 18 } });
  assert.deepEqual(parseOptions(['1:05']), { muted: false, fullFrame: false, clip: { start: 65 } });
  assert.throws(() => parseOptions(['9-3']), /after its start/);
  for (const old of ['rotate', 'silent', 'uncropped']) assert.throws(() => parseOptions([old]), /Unknown option/);
});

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

const OWNER = { id: '5511999999999:7@s.whatsapp.net', lid: '123456:7@lid' };
const SELF = '5511999999999@s.whatsapp.net', FRIEND = '5511888888888@s.whatsapp.net', GROUP = '123-456@g.us';
const VIDEO = { videoMessage: { mimetype: 'video/mp4', fileLength: 1234 } };
function read(message: proto.IMessage, key: Partial<WAMessage['key']> = {}, ageMs = 0) {
  const now = Date.now();
  return parseMessage({ key: { fromMe: true, remoteJid: SELF, id: 'A', ...key }, message, messageTimestamp: Math.floor((now - ageMs) / 1000) } as WAMessage, OWNER, now);
}
const request = (...args: Parameters<typeof read>) => { const l = read(...args); return l && 'request' in l ? l.request : undefined; };
const error = (...args: Parameters<typeof read>) => { const l = read(...args); return l && 'error' in l ? l.error : undefined; };
const reply = (text: string, quotedMessage: proto.IMessage = VIDEO, extra: proto.IContextInfo = {}) =>
  ({ extendedTextMessage: { text, contextInfo: { stanzaId: 'ORIGINAL', participant: FRIEND, quotedMessage, ...extra } } });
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

test('links recognize only TikTok and Instagram', () => {
  assert.equal(findLink(`look at this ${TIKTOK} haha`), TIKTOK);
  assert.equal(findLink(`https://youtube.com/watch?v=1 ${REEL}`), REEL);
  for (const invalid of ['https://youtube.com/x', 'https://tiktok.com.evil.com/@a/video/1', 'https://evil.com/?u=https://tiktok.com', 'https://user:pw@www.tiktok.com/x',
    'https://www.tiktok.com:8080/x', 'ftp://tiktok.com/x', 'http://127.0.0.1/', 'tiktok', '', undefined]) assert.equal(findLink(invalid), undefined, String(invalid));
});

test('short links resolve only within allowed domains', async () => {
  const route = (routes: Record<string, string>) => {
    const visited: string[] = [];
    const fetchImpl = (async (url: URL) => { visited.push(url.href); return new Response(null, { status: 302, headers: routes[url.href] ? { location: routes[url.href]! } : {} }); }) as unknown as typeof fetch;
    return { visited, fetchImpl };
  };
  const never = route({});
  assert.equal(await resolveLink('http://www.tiktok.com/@ana.b/video/123?_r=1#x', never.fetchImpl), 'https://www.tiktok.com/@ana.b/video/123');
  assert.equal(await resolveLink(REEL, never.fetchImpl), 'https://www.instagram.com/reel/Chunk8-jurw/');
  assert.equal(await resolveLink('https://instagram.com/natgeo/reels/AbC_1/', never.fetchImpl), 'https://www.instagram.com/reel/AbC_1/');
  assert.deepEqual(never.visited, [], 'direct link needs no network access');

  const shortVideo = route({ [TIKTOK]: 'https://www.tiktok.com/@ana/video/9?x=1', 'https://www.instagram.com/share/reel/Q1': '/reel/Z9/?igsh=1' });
  assert.equal(await resolveLink(TIKTOK, shortVideo.fetchImpl), 'https://www.tiktok.com/@ana/video/9');
  assert.equal(await resolveLink('https://www.instagram.com/share/reel/Q1', shortVideo.fetchImpl), 'https://www.instagram.com/reel/Z9/');

  for (const destination of ['http://127.0.0.1/a', 'http://169.254.169.254/', 'https://evil.com/@a/video/1', 'file:///etc/passwd']) {
    const escape = route({ [TIKTOK]: destination });
    await assert.rejects(resolveLink(TIKTOK, escape.fetchImpl), /does not lead to a/);
    assert.deepEqual(escape.visited, [TIKTOK], 'destination was never visited');
  }
  const redirectBack = route({ [TIKTOK]: TIKTOK });
  await assert.rejects(resolveLink(TIKTOK, redirectBack.fetchImpl), /does not lead to a/);
  assert.equal(redirectBack.visited.length, 5);
  await assert.rejects(resolveLink('https://www.tiktok.com/@a/photo/1', never.fetchImpl), /photo post/);
});

test('downloader errors explain link failures', () => {
  assert.match(explainFailure('ERROR: [TikTok] 1: Your IP address is blocked from accessing this post'), /blocked this video/);
  assert.match(explainFailure('ERROR: [Instagram] x: Instagram sent an empty media response. use --cookies'), /private, was deleted, or/);
  assert.match(explainFailure('ERROR: Unable to download webpage: The read operation timed out'), /did not respond/);
  assert.match(explainFailure('ERROR: [Instagram] x: There is no video in this post'), /has no video/);
  assert.match(explainFailure('something new'), /pipx upgrade yt-dlp/);
});

test('only transient link failures are retried', async () => {
  const count = async (messages: string[]) => {
    let calls = 0;
    const task = async () => { const m = messages[calls++]; if (m) throw new Error(m); return 'ok'; };
    return [await withRetries(task, 1).catch(() => 'error'), calls];
  };
  assert.deepEqual(await count(['Unexpected response from webpage request', 'Network is unreachable']), ['ok', 3]);
  assert.deepEqual(await count(['timed out', 'timed out', 'timed out', 'timed out']), ['error', 3]);
  assert.deepEqual(await count(['Your IP address is blocked']), ['error', 1]);
  assert.deepEqual(await count(['Unable to download webpage: HTTP Error 429']), ['error', 1]);
  assert.match(explainFailure('ERROR: [TikTok] 1: Unexpected response from webpage request'), /did not respond/);
});

test('story URLs require an ID and exclude highlights', async () => {
  const read = (path: string) => parseStory(new URL(`https://www.instagram.com${path}`));
  assert.deepEqual(read('/stories/nasa/4042000923579315781/'), { username: 'nasa', id: '4042000923579315781' });
  assert.deepEqual(read('/stories/ana.b_1/4042000923579315781'), { username: 'ana.b_1', id: '4042000923579315781' });
  assert.equal(read('/reel/Chunk8-jurw/'), undefined);
  assert.throws(() => read('/stories/nasa/'), /must end with the story ID/);
  assert.throws(() => read('/stories/nasa/abc'), /must end with the story ID/);
  assert.throws(() => read('/stories/highlights/18090946048123978/'), /Highlights/);
  assert.throws(() => read('/s/aGlnaGxpZ2h0'), /Highlights/);
  const never = (async () => { throw new Error('unexpected network access'); }) as unknown as typeof fetch;
  assert.equal(await resolveLink('https://www.instagram.com/stories/nasa/4042000923579315781?utm_source=ig&igsh=x', never), 'https://www.instagram.com/stories/nasa/4042000923579315781');
});

const CDN_VIDEO = 'https://scontent-lga3-3.cdninstagram.com/v/x.mp4';
const KEYS = { instagapi: 'sk_live_SECRET1', apify: 'apify_SECRET2', hikerapi: 'SECRET3' };
type Service = 'api.instagapi.com' | 'api.apify.com' | 'api.hikerapi.com';

/** Mock three providers and the CDN. Return the pool and a record of the calls. */
function makeProviderPool(root: string, responses: Partial<Record<Service, (url: URL) => Response>>, keys: Partial<typeof KEYS> = KEYS, cdnStatus = 200) {
  const keysDir = mkdtempSync(join(root, 'keys-')), stateFile = join(keysDir, 'state', 'stories.json');
  for (const [name, key] of Object.entries(keys)) writeFileSync(join(keysDir, name), `${key}\n`);
  const calls: string[] = [], notices: string[] = [];
  const fetchImpl = (async (address: string, options: RequestInit) => {
    const url = new URL(address);
    assert.equal(options.redirect, 'error');
    calls.push(url.hostname.replace(/^api\.|\.com$/g, ''));
    const sentPayload = JSON.stringify([...new Headers(options.headers)]) + String(options.body ?? '') + address;
    for (const [name, key] of Object.entries(KEYS)) assert.equal(sentPayload.includes(key), url.hostname === `api.${name}.com`, `key for ${name} in ${url.hostname}`);
    if (!url.hostname.startsWith('api.')) return new Response('video-bytes', { status: cdnStatus });
    const reply = responses[url.hostname as Service];
    if (!reply) throw new Error('offline');
    return reply(url);
  }) as unknown as typeof fetch;
  const open = (env: NodeJS.ProcessEnv = {}) => new ProviderPool({ env, keysDir, stateFile, fetchImpl, notify: t => { notices.push(t); } });
  return { open, calls, notices, stateFile };
}
const thumbnail = (id: string) => `https://a.cdninstagram.com/c.jpg?ig_cache_key=${encodeURIComponent(`${btoa(id)}.3-ccb7-5`)}`;
const json = (body: unknown, status = 200, headers = {}) => () => new Response(JSON.stringify(body), { status, headers });
const TARGET = { username: 'nasa', id: '70001' };

test('story provider keys use the environment and fall back to private files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'story-env-test-'));
  try {
    const pool = makeProviderPool(root, {
      'api.instagapi.com': json({}, 429),
      'api.apify.com': json({}, 402),
      'api.hikerapi.com': json({ pk: TARGET.id, video_url: CDN_VIDEO }),
    }, { instagapi: 'old-file-key', apify: KEYS.apify });
    await pool.open({
      INSTAGAPI_API_KEY: KEYS.instagapi,
      APIFY_API_KEY: '',
      HIKERAPI_API_KEY: KEYS.hikerapi,
    }).download(TARGET, root);
    assert.deepEqual(pool.calls, ['instagapi', 'apify', 'hikerapi', 'scontent-lga3-3.cdninstagram']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('providers rotate as quotas run out until all are exhausted', async () => {
  const root = mkdtempSync(join(tmpdir(), 'provider-pool-test-'));
  try {
    const t = makeProviderPool(root, {
      'api.instagapi.com': json({}, 429),
      'api.apify.com': json({}, 402),
      'api.hikerapi.com': url => json({ pk: new URL(url.searchParams.get('url')!).pathname.split('/')[3], video_url: CDN_VIDEO })(),
    });
    const r = t.open();
    assert.equal(r.summary(), 'InstaGapi active, Apify active, HikerAPI active');
    assert.equal(readFileSync(await r.download(TARGET, root), 'utf8'), 'video-bytes');
    assert.deepEqual(t.calls.splice(0), ['instagapi', 'apify', 'hikerapi', 'scontent-lga3-3.cdninstagram']);
    assert.equal(r.summary(), 'InstaGapi out of quota, Apify out of quota, HikerAPI active');

    await t.open().download({ ...TARGET, id: '70002' }, root);
    assert.deepEqual(t.calls.splice(0), ['hikerapi', 'scontent-lga3-3.cdninstagram'], 'exhausted providers stay on cooldown after restart');
    await t.open().download({ ...TARGET, id: '70003' }, root, Date.now() + 25 * 60 * 60_000);
    assert.deepEqual(t.calls.splice(0), ['instagapi', 'apify', 'hikerapi', 'scontent-lga3-3.cdninstagram'], 'retries the following day');

    const end = makeProviderPool(root, { 'api.instagapi.com': json({}, 429), 'api.apify.com': json({}, 402), 'api.hikerapi.com': json({}, 402) });
    for (let i = 0; i < 2; i++) await assert.rejects(end.open().download(TARGET, root), /All story providers are out of quota/);
    assert.equal(end.calls.length, 3, 'second attempt skips the provider');
    assert.equal(statSync(end.stateFile).mode & 0o077, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('one request caches all profile stories on disk until expiry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'provider-pool-test-'));
  try {
    const now = Date.now(), recent = new Date(now - 60_000).toISOString(), nearExpiry = new Date(now - 23.5 * 60 * 60_000).toISOString();
    const t = makeProviderPool(root, {
      'api.instagapi.com': url => url.pathname.endsWith('by/username')
        ? json({ items: [{ pk: '70001', video_url: CDN_VIDEO, taken_at: recent }, { pk: '70002', video_url: `${CDN_VIDEO}?oe=ffffffff`, taken_at: nearExpiry }, { pk: '70003', video_url: null, taken_at: recent }] },
          200, { 'x-quota-used': '5', 'x-quota-limit': '30' })()
        : json({}, 503)(),
    }, { instagapi: KEYS.instagapi });
    await t.open().download(TARGET, root, now);
    await t.open().download({ ...TARGET, id: '70002' }, root, now);
    await assert.rejects(t.open().download({ ...TARGET, id: '70003' }, root, now), /is a photo/);
    assert.equal(t.calls.filter(c => c === 'instagapi').length, 1, 'one request for three stories even across restarts');
    assert.deepEqual(t.notices, ['stories: InstaGapi, 5 of 30 monthly requests used']);
    await t.open().download({ ...TARGET, id: '70002' }, root, now + 60 * 60_000).catch(() => undefined);
    assert.equal(t.calls.filter(c => c === 'instagapi').length, 2, 'expired stories are removed from the cache');
    assert.equal(readFileSync(t.stateFile, 'utf8').includes('SECRET'), false);

    const outside = makeProviderPool(root, { 'api.instagapi.com': url => url.pathname.endsWith('by/username') ? json({ items: [] })() : json({ pk: '70001', video_url: CDN_VIDEO })() }, { instagapi: KEYS.instagapi });
    await outside.open().download(TARGET, root);
    assert.equal(outside.calls.filter(c => c === 'instagapi').length, 2, 'looks up the ID if missing from the list');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Apify only delivers the story matching its thumbnail ID', async () => {
  assert.equal(storyIdFromThumbnail(thumbnail('4042000923579315781')), '4042000923579315781');
  for (const bad of [undefined, 5, 'garbage', 'https://a.cdninstagram.com/c.jpg', 'https://a.cdninstagram.com/c.jpg?ig_cache_key=%%', thumbnail('abcdef')]) assert.equal(storyIdFromThumbnail(bad), undefined);
  const root = mkdtempSync(join(tmpdir(), 'provider-pool-test-'));
  const single = { apify: KEYS.apify };
  const item = (id: string, type = 'video', download_url = `${CDN_VIDEO}?story=${id}`) => ({ type, download_url, thumbnail_url: thumbnail(id) });
  try {
    const album = makeProviderPool(root, { 'api.apify.com': json([{ ok: true, type: 'album', items: [item('70009', 'image'), item('70002'), item('70001')] }]) }, single);
    await album.open().download(TARGET, root);
    assert.equal(JSON.parse(readFileSync(album.stateFile, 'utf8')).videos['70001'].url, `${CDN_VIDEO}?story=70001`);
    await album.open().download({ ...TARGET, id: '70002' }, root);
    await assert.rejects(album.open().download({ ...TARGET, id: '70009' }, root), /is a photo/);
    assert.equal(album.calls.filter(c => c === 'apify').length, 1, 'other album entries need no extra request');

    const regional = makeProviderPool(root, { 'api.apify.com': json([{ ok: true, ...item('70001', 'video', 'https://instagram.fhan5-1.fna.fbcdn.net/v/x.mp4?oh=signature') }]) }, single);
    for (let i = 0; i < 2; i++) await regional.open().download(TARGET, root);
    assert.deepEqual(regional.calls, ['apify', 'scontent.cdninstagram', 'scontent.cdninstagram'], 'regional cache is replaced with the global server');
    assert.equal(JSON.parse(readFileSync(regional.stateFile, 'utf8')).videos['70001'].url, 'https://scontent.cdninstagram.com/v/x.mp4?oh=signature');

    for (const response of [{ ok: true, ...item('70002') }, { ok: true, type: 'video', download_url: CDN_VIDEO }, { ok: true, type: 'album', items: [item('70002'), item('70003')] }, { ok: true, type: 'album', items: [] }]) {
      const t = makeProviderPool(root, { 'api.apify.com': json([response]) }, single);
      await assert.rejects(t.open().download(TARGET, root), /unavailable/);
      assert.deepEqual(t.calls, ['apify'], 'no video downloaded');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('provider rotation handles errors, keys and addresses', async () => {
  const root = mkdtempSync(join(tmpdir(), 'provider-pool-test-'));
  const apifySuccess = json([{ ok: true, type: 'video', download_url: CDN_VIDEO, thumbnail_url: thumbnail('70001') }]);
  const failure = async (expected: RegExp, ...args: [Parameters<typeof makeProviderPool>[1], Parameters<typeof makeProviderPool>[2]?, number?]) => {
    const t = makeProviderPool(root, ...args);
    await assert.rejects(t.open().download(TARGET, root), (error: Error) => expected.test(error.message) && !/SECRET/.test(error.message));
    assert.equal(t.notices.some(a => /SECRET/.test(a)), false);
    return t;
  };
  try {
    for (const broken of [json({}, 503), json({}, 401), () => new Response('<html>'), undefined]) {
      const t = makeProviderPool(root, { 'api.instagapi.com': broken, 'api.apify.com': apifySuccess });
      await t.open().download(TARGET, root);
      assert.deepEqual(t.calls.filter(c => c === 'apify'), ['apify'], 'temporary failure or invalid key advances to the next provider');
      assert.match(t.open().summary(), /InstaGapi active/, 'temporary failure does not consume quota');
    }
    const noVideo = await failure(/Story not found/, { 'api.instagapi.com': json({}, 404), 'api.apify.com': apifySuccess });
    assert.deepEqual(noVideo.calls, ['instagapi'], 'missing stories do not consume other providers’ quotas');
    await failure(/Story not found/, { 'api.hikerapi.com': json({}, 403) }, { hikerapi: KEYS.hikerapi });
    await failure(/is a photo/, { 'api.apify.com': json([{ ok: true, type: 'image', download_url: CDN_VIDEO, thumbnail_url: thumbnail('70001') }]) }, { apify: KEYS.apify });
    await failure(/expired, or the providers may be unavailable/, { 'api.apify.com': json([{ ok: false, error: 'x' }]) }, { apify: KEYS.apify });
    await failure(/was rejected/, { 'api.apify.com': json({}, 401) }, { apify: KEYS.apify });
    const none = await failure(/None are configured/, {}, {});
    assert.equal(none.calls.length, 0);
    for (const url of ['https://evil.com/x.mp4', 'http://a.cdninstagram.com/x', 'https://127.0.0.1/x', 'https://cdninstagram.com.evil.com/x', 'https://a.cdninstagram.com:8080/x', 'garbage']) {
      const t = await failure(/unavailable/, { 'api.apify.com': json([{ ok: true, type: 'video', download_url: url, thumbnail_url: thumbnail('70001') }]) }, { apify: KEYS.apify });
      assert.deepEqual(t.calls, ['apify'], 'the address was never visited');
    }
    const cdn = await failure(/Could not download the story video/, { 'api.apify.com': apifySuccess }, { apify: KEYS.apify }, 403);
    await assert.rejects(cdn.open().download(TARGET, root));
    assert.equal(cdn.calls.filter(c => c === 'apify').length, 2, 'expired URL is requested again');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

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

test('clip selection requires an explicit choice for long videos', () => {
  const t = (words: string[], duration?: number) => selectClip(parseOptions(words), duration);
  assert.deepEqual(t([], 7.5), { start: 0, seconds: 7.5 });
  assert.deepEqual(t([], 10), { start: 0, seconds: 9.9 });
  assert.throws(() => t([], 34), /This video is 0:34 long\. Stickers support up to 10 s/);
  assert.deepEqual(t(['0:12-0:20'], 34), { start: 12, seconds: 8 });
  assert.deepEqual(t(['0:12'], 34), { start: 12, seconds: 9.9 });
  assert.deepEqual(t(['0:30'], 34), { start: 30, seconds: 4 });
  assert.deepEqual(t(['0:30-0:50'], 34), { start: 30, seconds: 4 }, 'until the video ends');
  assert.throws(() => t(['0:05-0:25'], 34), /This clip is 0:20/);
  assert.throws(() => t(['1:00'], 34), ClipRequiredError);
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

/** Run the bot against a mock WhatsApp connection and record outgoing messages and destinations. */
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

test('lock enforces one process per session even after a crash', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lock-test-')), file = join(root, 'in-use');
  try {
    const other = join(root, 'other.ts');
    writeFileSync(other, 'setTimeout(() => {}, 20000);');
    const childProcess = spawn(process.execPath, [other]);
    writeFileSync(file, String(childProcess.pid));
    await new Promise(ok => setTimeout(ok, 300));
    assert.throws(() => lockSession(file), new RegExp(`already running \\(process ${childProcess.pid}\\)`));
    childProcess.kill('SIGKILL');
    await new Promise(ok => childProcess.once('exit', ok));
    const release = lockSession(file);
    assert.equal(readFileSync(file, 'utf8'), String(process.pid));
    release();
    assert.equal(readdirSync(root).includes('in-use'), false);
    writeFileSync(file, '1');
    lockSession(file)();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('encoded envelope can be decoded', () => {
  const decoded = readEnvelope(buildEnvelope(sticker, audio));
  assert.deepEqual([decoded.sticker.url, decoded.sticker.width, decoded.audio?.seconds], [sticker.url, 512, 3]);
});

test('sound rejection permits a retry while account restriction prevents it', () => {
  assert.equal(shouldRetryWithoutAudio({ result: 'rejected', error: '479' }, true), true);
  assert.equal(shouldRetryWithoutAudio({ result: 'rejected', error: RESTRICTION_CODE }, true), false);
  assert.equal(shouldRetryWithoutAudio({ result: 'rejected', error: '479' }, false), false);
  assert.equal(shouldRetryWithoutAudio({ result: 'no response' }, true), false);
});

test('group resend with senderKey preserves the envelope', () => {
  installEncoder();
  verifyEnvelope(proto.Message.encode({ ...tagged(), senderKeyDistributionMessage: { groupId: GROUP } }).finish());
});

test('dependency console output is suppressed', () => {
  const code = "await import('./src/runtime/terminal.ts'); for (const m of ['log','info','warn','error','debug','trace','dir']) console[m]('Closing session: SECRET');";
  const { stdout, stderr, status } = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  assert.equal(status, 0);
  assert.doesNotMatch(stdout + stderr, /SECRET/);
});

test('new installations use English paths and existing sessions keep their key and lock', () => {
  const home = mkdtempSync(join(tmpdir(), 'storage-test-'));
  try {
    const project = join(home, 'checkout');
    const fresh = storagePaths(home, project);
    assert.equal(fresh.sessionDir, join(project, 'session'));
    const previous = join(home, '.local/state/sticker-bot/session');
    mkdirSync(project);
    symlinkSync(previous, fresh.sessionDir);
    assert.equal(storagePaths(home, project).sessionDir, previous);
    mkdirSync(previous, { recursive: true });
    assert.equal(storagePaths(home, project).sessionDir, previous);
    assert.equal(fresh.keyFile, join(home, '.config/sticker-bot/key'));
    const oldConfig = join(home, '.config/figurinha-bot');
    const oldState = join(home, '.local/state/figurinha-bot');
    const original = openSession(join(oldState, 'sessao'), join(oldConfig, 'chave'));
    original.save();

    const existing = storagePaths(home, project);
    assert.equal(existing.lockFile, join(oldState, 'em-uso'));
    assert.equal(existing.keysDir, oldConfig);
    assert.equal(existing.storyStateFile, join(oldState, 'stories.json'));
    const restored = openSession(existing.sessionDir, existing.keyFile);
    assert.deepEqual(restored.state.creds.noiseKey, original.state.creds.noiseKey);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('legacy story cache retains provider cooldowns and video expiry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'story-cache-test-'));
  try {
    const pool = makeProviderPool(root, {});
    const now = Date.now();
    mkdirSync(dirname(pool.stateFile), { recursive: true });
    writeFileSync(pool.stateFile, JSON.stringify({
      descansos: { InstaGapi: now + 1000 },
      videos: { [TARGET.id]: { url: CDN_VIDEO, ate: now + 1000 } },
    }));
    const restored = pool.open();
    assert.match(restored.summary(now), /InstaGapi out of quota/);
    await restored.download(TARGET, root, now);
    assert.deepEqual(pool.calls, ['scontent-lga3-3.cdninstagram']);
    assert.match(restored.summary(now + 1000), /InstaGapi active/);
    await assert.rejects(restored.download(TARGET, root, now + 1000), /providers may be unavailable/);
    assert.ok(pool.calls.includes('instagapi'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('session is encrypted, private, recoverable and tamper-evident', async () => {
  const root = mkdtempSync(join(tmpdir(), 'session-test-'));
  try {
    const directory = join(root, 'session'), key = join(root, 'config', 'key');
    const first = openSession(directory, key);
    first.save();
    await first.state.keys.set({ session: { '5511888888888.0': Buffer.from('contact-secret') } });
    const second = openSession(directory, key);
    assert.equal(second.state.creds.registrationId, first.state.creds.registrationId);
    const loaded = await second.state.keys.get('session', ['5511888888888.0']);
    assert.equal(Buffer.from(loaded['5511888888888.0']!).toString(), 'contact-secret');

    for (const name of readdirSync(directory)) {
      assert.match(name, /^[0-9a-f]{64}$/);
      assert.equal(statSync(join(directory, name)).mode & 0o077, 0);
      const content = readFileSync(join(directory, name));
      assert.equal(content.includes('secret') || content.includes('noiseKey'), false);
    }
    assert.equal(statSync(key).mode & 0o077, 0);

    const target = join(directory, readdirSync(directory)[0]!);
    const bytes = readFileSync(target);
    bytes[bytes.length - 1]! ^= 1;
    writeFileSync(target, bytes);
    const vault = openVault(directory, key);
    assert.throws(() => { vault.read('creds'); vault.read('session-5511888888888.0'); });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const missingFfmpeg = spawnSync('ffmpeg', ['-version']).error ? 'FFmpeg is not installed' : false;

test('conversion handles sound, muting, missing audio, full frame and clips', { skip: missingFfmpeg, timeout: 180_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'conversion-test-'));
  try {
    const video = join(root, 'video.mp4'), noAudio = join(root, 'no-audio.mp4'), silent = join(root, 'silent.mp4');
    const save = (data: Buffer, name: string) => { const file = join(root, name); writeFileSync(file, data); return file; };
    /** Check the size and duration limits for the sticker and its audio. */
    const checkLimits = ({ webp, audio }: { webp: Buffer; audio?: Buffer }) => {
      const { frames, ms } = measureAnimation(webp);
      assert.ok(frames > 2 && ms <= LIMITS.ms && webp.length + (audio?.length ?? 0) <= LIMITS.bytes, `${frames} frames, ${ms} ms, ${webp.length} visual bytes, ${audio?.length ?? 0} audio bytes`);
      assert.equal(webp.readUInt32LE(4) + 8, webp.length);
      assert.equal(readPackMetadata(webp)?.['sticker-pack-name'], 'Sticker Bot');
      if (!audio) return;
      const duration = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', save(audio, 'audio.ogg')]));
      assert.ok(duration <= LIMITS.ms / 1000 && Math.abs(duration * 1000 - ms) < 150, `audio ${duration} s, image ${ms} ms`);
    };
    const generateVideo = (args: string[]) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args]);
    const image = ['-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=30:duration=14'];
    generateVideo([...image, '-f', 'lavfi', '-i', 'sine=frequency=440:duration=14', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video]);
    generateVideo([...image, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', noAudio]);
    generateVideo([...image, '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', silent]);

    await assert.rejects(convertVideo(video, parseOptions([])), ClipRequiredError);
    const normal = await convertVideo(video, parseOptions(['0:00-0:10']));
    assert.ok(normal.audio && normal.audio.toString('ascii', 0, 4) === 'OggS');
    checkLimits(normal);
    assert.ok(normal.seconds > 9.5);
    checkLimits(await convertVideo(video, parseOptions(['0:03'])));
    await assert.rejects(convertVideo(video, parseOptions(['0:01-0:13'])), ClipRequiredError);

    const muted = await convertVideo(video, parseOptions(['mute', 'full', '0-10']));
    assert.equal(muted.audio, undefined);
    checkLimits(muted);

    assert.match((await convertVideo(noAudio, parseOptions(['0-2']))).warning!, /has no audio/);
    assert.match((await convertVideo(silent, parseOptions(['0-2']))).warning!, /silent/);
    assert.equal((await convertVideo(video, parseOptions(['2-5']))).seconds, 3);
    await assert.rejects(convertVideo(video, parseOptions(['0:50'])), /after the end/);

    // At the old visual-only budget this eight-second fixture exceeded 500 KB with audio.
    const story = join(root, 'story.mp4');
    generateVideo(['-f', 'lavfi', '-i', 'testsrc2=size=512x512:rate=15', '-f', 'lavfi', '-i', 'sine=frequency=440',
      '-t', '8', '-c:v', 'libx264', '-threads', '2', '-c:a', 'aac', story]);
    const shortSticker = await convertVideo(story, parseOptions([]));
    assert.ok(shortSticker.audio);
    assert.equal(shortSticker.seconds, 8);
    checkLimits(shortSticker);

    const photo = join(root, 'photo.png'), gif = join(root, 'animated.gif');
    generateVideo(['-f', 'lavfi', '-i', 'testsrc2=size=900x400', '-frames:v', '1', photo]);
    generateVideo(['-f', 'lavfi', '-i', 'testsrc2=size=300x300:rate=10:duration=2', gif]);
    for (const words of [[], ['full']]) {
      const staticSticker = await convertPhoto(photo, parseOptions(words));
      assert.ok(!staticSticker.animated && staticSticker.webp.length <= 100_000 && measureAnimation(staticSticker.webp).frames === 0);
      assert.equal(readPackMetadata(staticSticker.webp)?.['sticker-pack-name'], 'Sticker Bot');
      assert.match(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', save(staticSticker.webp, 'photo.webp')]).toString(), /512,512/);
    }
    const gifSticker = await convertVideo(gif, parseOptions([]));
    assert.ok(gifSticker.animated && !gifSticker.audio && measureAnimation(gifSticker.webp).frames > 2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

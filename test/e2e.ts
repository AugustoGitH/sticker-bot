/**
 * Run with an authenticated session using npm run e2e [-- --story <link>].
 *
 * Exercise real uploads, downloads, sends and acknowledgments in the self-chat.
 * Stop the bot first because the session accepts one process at a time.
 *
 * Construct incoming requests locally because a session does not receive its own messages.
 * Phone-originated delivery, rendering on devices and sending to others require separate checks.
 */
import { errorMessage, printLine } from '../src/runtime/terminal.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { downloadContentFromMessage, generateMessageIDV2, prepareWAMessageMedia, type BinaryNode, type WAMessage, type proto } from '@whiskeysockets/baileys';
import { RequestHandler } from '@sticker-bot/modules/requests';
import { LIMITS } from '../src/modules/media/constants.ts';
import { STICKER_AUDIO_BYTES } from '../src/modules/delivery/prepareSticker/constants.ts';
import { readEnvelope } from '../src/modules/delivery/prepareSticker/utils/envelope.ts';
import type { TaggedMessage } from '../src/modules/delivery/prepareSticker/types.ts';
import { measureAnimation } from '../src/modules/media/webp/index.ts';
import { readPackMetadata } from '../src/modules/media/webp/utils/readPackMetadata.ts';
import { connect, isSelfChat } from '@sticker-bot/modules/whatsapp';
import { openSession } from '../src/storage/session.ts';

const TIKTOK = 'https://www.tiktok.com/@patroxofficial/video/6742501081818877190';
const REEL = 'https://www.instagram.com/reel/CDUMkliABpa/';

const directory = mkdtempSync(join(tmpdir(), 'sticker-e2e-'));
const generateVideo = (name: string, args: string[]) => {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args, join(directory, name)]);
  return readFileSync(join(directory, name));
};
const video = (name: string, seconds: number, frequency: number) => generateVideo(name, ['-f', 'lavfi', '-i', `testsrc2=size=480x854:rate=30:duration=${seconds}`,
  '-f', 'lavfi', '-i', `sine=frequency=${frequency}:duration=${seconds}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest']);

async function main(): Promise<void> {
  if (!openSession().state.creds.me) throw new Error('No authenticated session. Connect first with npm start');
  const storyArg = process.argv.indexOf('--story');
  const story = storyArg > 0 ? process.argv[storyArg + 1] : undefined;

  printLine('Connecting with the authenticated session...');
  const activeConnection = await connect();
  const { socket, ownerJid, owner } = activeConnection;
  await delay(4000);

  // Refuse sends to any destination outside the self-chat.
  const requireSelfChat = (jid: string) => { if (!isSelfChat(jid, owner)) throw new Error('E2E: sending outside the self-chat is blocked.'); };
  const texts: { id: string; text: string }[] = [], reactions: string[] = [], sentMessages: { id: string; content: TaggedMessage }[] = [];
  const retries = new Set<string>(), delivered = new Set<string>();
  const sendMessage = socket.sendMessage.bind(socket), relayMessage = socket.relayMessage.bind(socket);
  socket.sendMessage = async (jid, content, options) => {
    requireSelfChat(jid);
    const sent = await sendMessage(jid, content, options);
    if ('text' in content) texts.push({ id: sent?.key.id ?? '', text: content.text });
    if ('react' in content) reactions.push(content.react.text ?? '');
    return sent;
  };
  socket.relayMessage = async (jid, content, options) => { requireSelfChat(jid); return relayMessage(jid, content, options); };
  const remember = activeConnection.remember;
  activeConnection.remember = (id, content) => { sentMessages.push({ id, content }); remember(id, content); };
  // A retry receipt means a linked device could not open the message.
  socket.ws.on('CB:receipt', ({ attrs }: BinaryNode) => { (attrs.type === 'retry' ? retries : delivered).add(attrs.id!); });

  const lines: string[] = [];
  const handler = new RequestHandler(() => activeConnection, { log: t => { lines.push(t); } });
  const receive = async (message: proto.IMessage): Promise<string> => {
    const before = lines.length;
    const id = generateMessageIDV2(owner.id);
    handler.receive({ key: { remoteJid: ownerJid, fromMe: true, id }, message, messageTimestamp: Math.floor(Date.now() / 1000) } as WAMessage);
    await handler.waitUntilIdle();
    return lines.slice(before).join(' | ');
  };
  const uploadOptions = { upload: socket.waUploadToServer };
  const videoMedia = async (data: Buffer, caption?: string) => {
    const m = await prepareWAMessageMedia({ video: data, jpegThumbnail: '', mimetype: 'video/mp4' }, uploadOptions);
    m.videoMessage!.caption = caption;
    return m;
  };
  const textMessage = (text: string, stanzaId?: string): proto.IMessage => ({ extendedTextMessage: { text, contextInfo: stanzaId ? { stanzaId } : undefined } });

  /** Download the sent sticker from WhatsApp and verify the hosted content. */
  const verify = async (expected: { sound: boolean; animated?: boolean; maxSeconds?: number }) => {
    const { content } = sentMessages.at(-1)!;
    const download = async (m: Parameters<typeof downloadContentFromMessage>[0], kind: 'sticker' | 'audio') => {
      const parts: Buffer[] = [];
      for await (const part of await downloadContentFromMessage(m, kind)) parts.push(part as Buffer);
      return Buffer.concat(parts);
    };
    const envelope = content[STICKER_AUDIO_BYTES] ? readEnvelope(content[STICKER_AUDIO_BYTES]) : undefined;
    const webp = await download((envelope?.sticker ?? content.stickerMessage) as never, 'sticker');
    const { frames, ms } = measureAnimation(webp);
    assert.ok(webp.length <= (expected.animated === false ? 100_000 : LIMITS.bytes), `size ${webp.length}`);
    assert.ok(ms <= Math.min(LIMITS.ms, (expected.maxSeconds ?? 10) * 1000 + 150), `duration ${ms} ms`);
    assert.equal(frames > 1, expected.animated !== false);
    assert.equal(readPackMetadata(webp)?.['sticker-pack-name'], 'Sticker Bot');
    assert.equal(!!envelope?.audio, expected.sound, 'sound');
    if (!envelope?.audio) return;
    assert.ok(envelope.audio.streamingSidecar?.length);
    const ogg = await download(envelope.audio as never, 'audio');
    assert.ok(webp.length + ogg.length <= LIMITS.bytes, 'combined sticker and audio size');
    writeFileSync(join(directory, 'audio.ogg'), ogg);
    const duration = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', join(directory, 'audio.ogg')]));
    assert.ok(duration <= 10 && Math.abs(duration * 1000 - ms) < 200, `audio ${duration} s, image ${ms} ms`);
  };

  let failures = 0;
  const scenario = async (name: string, task: () => Promise<void>) => {
    const start = performance.now();
    try { await task(); printLine(`✔ ${name} (${((performance.now() - start) / 1000).toFixed(1)} s)`); }
    catch (error) { failures++; printLine(`✖ ${name}: ${errorMessage(error)}${lines.length ? ` [${lines.at(-1)}]` : ''}`); }
  };

  const shortVideo = video('short.mp4', 3, 440), longVideo = video('long.mp4', 14, 660);
  await scenario('short video becomes a sticker with sound', async () => {
    assert.match(await receive(await videoMedia(shortVideo)), /Sticker sent: .*with sound/);
    await verify({ sound: true, maxSeconds: 3 });
    assert.deepEqual(reactions.splice(0), ['⏳', '✅']);
  });
  await scenario('mute removes sound', async () => {
    assert.match(await receive(await videoMedia(shortVideo, 'mute')), /without sound/);
    await verify({ sound: false });
  });
  await scenario('photo becomes a static sticker', async () => {
    const photo = generateVideo('photo.jpg', ['-f', 'lavfi', '-i', 'testsrc2=size=900x600', '-frames:v', '1']);
    assert.match(await receive(await prepareWAMessageMedia({ image: photo, jpegThumbnail: '', width: 900, height: 600 }, uploadOptions)), /photo/);
    await verify({ sound: false, animated: false });
  });
  await scenario('long video prompts for a clip and processes the reply', async () => {
    const before = sentMessages.length;
    assert.match(await receive(await videoMedia(longVideo)), /Waiting for a clip range/);
    assert.equal(sentMessages.length, before, 'no automatic trimming');
    const prompt = texts.at(-1)!;
    assert.match(prompt.text, /0:14 long\. Stickers support up to 10 s/);
    assert.match(await receive(textMessage('0:02-0:08', prompt.id)), /Sticker sent: 6\.0 s/);
    await verify({ sound: true, maxSeconds: 6 });
  });
  await scenario('duplicates and notes are ignored', async () => {
    const before = sentMessages.length, media = await videoMedia(video('other.mp4', 2, 880));
    await receive(media);
    assert.match(await receive(media), /Ignored: duplicate request/);
    assert.equal(await receive(await videoMedia(shortVideo, 'birthday party for Anna')), '');
    assert.equal(sentMessages.length, before + 1);
  });
  await scenario('TikTok link with a clip range', async () => {
    assert.match(await receive(textMessage(`${TIKTOK} 0:05-0:12`)), /Sticker sent: 7\.0 s.*with sound/);
    await verify({ sound: true, maxSeconds: 7 });
  });
  await scenario('reel link with a clip range', async () => {
    assert.match(await receive(textMessage(`${REEL} 0:02-0:09`)), /Sticker sent: 7\.0 s.*with sound/);
    await verify({ sound: true, maxSeconds: 7 });
  });
  if (story) await scenario('story link with a clip range', async () => {
    assert.match(await receive(textMessage(`${story} 0:01-0:06`)), /Sticker sent/);
    await verify({ sound: true, maxSeconds: 5 });
  });
  await scenario('the guard rejects any other chat', async () => {
    await assert.rejects(socket.sendMessage('5500000000000@s.whatsapp.net', { text: 'x' }), /blocked/);
    await assert.rejects(socket.relayMessage('123-456@g.us', {}, {}), /blocked/);
  });
  await scenario('none of your devices requested a resend', async () => {
    await delay(6000);
    const requests = sentMessages.filter(e => retries.has(e.id)).length;
    printLine(`  Receipts: ${sentMessages.filter(e => delivered.has(e.id)).length} of ${sentMessages.length} stickers acknowledged by another of your devices`);
    assert.equal(requests, 0);
  });

  activeConnection.close();
  printLine(failures ? `${failures} case(s) failed` : 'All cases passed. Check the stickers in your self-chat.');
  process.exitCode = failures ? 1 : 0;
}

main().catch((error: unknown) => {
  printLine(errorMessage(error));
  process.exitCode = 1;
}).finally(() => {
  rmSync(directory, { recursive: true, force: true });
  setTimeout(() => process.exit(), 500);
});

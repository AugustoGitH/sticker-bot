import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proto } from '@whiskeysockets/baileys';
import { STICKER_AUDIO_BYTES } from '../prepareSticker/constants.ts';
import { installEncoder } from '../prepareSticker/libs/index.ts';
import { buildEnvelope, readEnvelope, readFields } from '../prepareSticker/utils/envelope.ts';
import type { TaggedMessage } from '../prepareSticker/types.ts';
import { RESTRICTION_CODE } from '../index.ts';
import { shouldRetryWithoutAudio } from '../utils/index.ts';

const GROUP = '123-456@g.us';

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

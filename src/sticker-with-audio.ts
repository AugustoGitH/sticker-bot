/**
 * Send a sticker with sound using the unofficial, reverse-engineered wire format.
 *
 * Upload the sticker and audio separately, then send both in a single message.
 *
 *   Message
 *    └─ 134 FutureProofMessage
 *         └─ 1 Message
 *              └─ 26 StickerMessage (animated WebP)
 *                   └─ 26 AudioMessage (Ogg/Opus + streamingSidecar)
 *
 * Baileys does not define field 134 or StickerMessage field 26, so build their wire bytes here.
 * Adapted from MIT-licensed code. See THIRD-PARTY-LICENSES.md.
 */
import { createCipheriv, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { generateWAMessageFromContent, getMediaKeys, prepareWAMessageMedia, proto, type WASocket } from '@whiskeysockets/baileys';

const STICKER_FIELD = 26;
const STICKER_AUDIO_FIELD = 26;
const ENVELOPE_FIELD = 134;
const INNER_MESSAGE_FIELD = 1;
const SIDECAR_BLOCK_SIZE = 64 * 1024;

/** This enumerable symbol survives Baileys object spreads and protobufjs ignores it. */
export const STICKER_AUDIO_BYTES = Symbol.for('sticker-bot.with-audio');
export type TaggedMessage = proto.IMessage & { [STICKER_AUDIO_BYTES]?: Uint8Array };

function varint(value: number): Buffer {
  const bytes: number[] = [];
  do {
    let byte = value % 128;
    value = Math.floor(value / 128);
    if (value) byte |= 0x80;
    bytes.push(byte);
  } while (value);
  return Buffer.from(bytes);
}

/** Length-delimited protobuf field (wire type 2). */
function field(numberValue: number, content: Uint8Array): Buffer {
  return Buffer.concat([varint(numberValue * 8 + 2), varint(content.length), content]);
}

export function buildEnvelope(sticker: proto.Message.IStickerMessage, audio: proto.Message.IAudioMessage): Buffer {
  const stickerBytes = Buffer.concat([
    proto.Message.StickerMessage.encode(sticker).finish(),
    field(STICKER_AUDIO_FIELD, proto.Message.AudioMessage.encode(audio).finish()),
  ]);
  return field(INNER_MESSAGE_FIELD, field(STICKER_FIELD, stickerBytes));
}

/** Map length-delimited protobuf field numbers to their payloads. */
export function readFields(data: Uint8Array): Map<number, Uint8Array> {
  const fields = new Map<number, Uint8Array>();
  let i = 0;
  const readVarint = () => {
    let value = 0, scale = 1, byte: number;
    do { byte = data[i++]!; value += (byte & 0x7f) * scale; scale *= 128; } while (byte & 0x80);
    return value;
  };
  while (i < data.length) {
    const tag = readVarint(), kind = tag % 8;
    if (kind === 0) readVarint();
    else if (kind === 1) i += 8;
    else if (kind === 5) i += 4;
    else if (kind === 2) { const n = readVarint(); fields.set(Math.floor(tag / 8), data.subarray(i, i + n)); i += n; }
    else throw new Error(`unexpected protobuf field (${kind})`);
  }
  return fields;
}

/** Decode the envelope produced by buildEnvelope. */
export function readEnvelope(envelope: Uint8Array): { sticker: proto.Message.IStickerMessage; audio?: proto.Message.IAudioMessage } {
  const bytes = readFields(readFields(envelope).get(INNER_MESSAGE_FIELD)!).get(STICKER_FIELD)!;
  const audio = readFields(bytes).get(STICKER_AUDIO_FIELD);
  return { sticker: proto.Message.StickerMessage.decode(bytes), audio: audio && proto.Message.AudioMessage.decode(audio) };
}

let encoderInstalled = false;

/** Override encoding for tagged messages and preserve ordinary messages byte for byte. */
export function installEncoder(): void {
  if (encoderInstalled) return;
  const original = proto.Message.encode;
  proto.Message.encode = function (message: TaggedMessage, writer?: Parameters<typeof original>[1]) {
    const envelope = message?.[STICKER_AUDIO_BYTES];
    if (!envelope) return original.call(proto.Message, message, writer);
    // Keep stickerMessage on the object so Baileys classifies it as a sticker.
    const { stickerMessage: _baileysOnly, ...rest } = message;
    const output = original.call(proto.Message, rest, writer);
    output.uint32(ENVELOPE_FIELD * 8 + 2).bytes(envelope);
    return output;
  } as typeof original;
  encoderInstalled = true;
}

/**
 * Compute a ten-byte HMAC-SHA256 for each 64 KiB ciphertext block, chaining the preceding 16 bytes.
 * Re-encrypt with the upload media key and verify the hash before using the result.
 */
async function createSidecar(audio: Buffer, mediaKey: Uint8Array, expectedHash: Uint8Array): Promise<Buffer> {
  const { iv, cipherKey, macKey } = await getMediaKeys(Buffer.from(mediaKey), 'audio');
  if (!iv || !cipherKey || !macKey) throw new Error('Could not derive the audio keys.');
  const cipher = createCipheriv('aes-256-cbc', cipherKey, iv);
  const encrypted = Buffer.concat([cipher.update(audio), cipher.final()]);
  const mac = createHmac('sha256', macKey).update(iv).update(encrypted).digest().subarray(0, 10);
  const hash = createHash('sha256').update(encrypted).update(mac).digest();
  if (hash.length !== expectedHash.length || !timingSafeEqual(hash, Buffer.from(expectedHash)))
    throw new Error('The encrypted audio does not match the upload.');
  const parts: Buffer[] = [];
  for (let start = 0; start < encrypted.length; start += SIDECAR_BLOCK_SIZE) {
    const previous = start === 0 ? iv : encrypted.subarray(start - 16, start);
    const block = encrypted.subarray(start, start + SIDECAR_BLOCK_SIZE);
    parts.push(createHmac('sha256', macKey).update(previous).update(block).digest().subarray(0, 10));
  }
  return Buffer.concat(parts);
}

export type Sticker = { webp: Buffer; animated: boolean; audio?: Buffer; seconds: number };

/** Build the message with optional sound. The caller caches and relays the content. */
export async function prepareSticker(socket: WASocket, jid: string, sticker: Sticker, expiration?: number) {
  if (!socket.user?.id) throw new Error('WhatsApp is not connected yet.');
  const options = { upload: socket.waUploadToServer, mediaUploadTimeoutMs: 60_000 };
  const visual = await prepareWAMessageMedia({ sticker: sticker.webp, isAnimated: sticker.animated, width: 512, height: 512 }, options);
  const message = generateWAMessageFromContent(jid, visual, { userJid: socket.user.id, ephemeralExpiration: expiration });
  const content = message.message as TaggedMessage | null | undefined;
  if (!content?.stickerMessage || !message.key.id) throw new Error('Failed to build the sticker.');
  content.stickerMessage.isAnimated = sticker.animated;

  if (sticker.audio) {
    const sound = await prepareWAMessageMedia({ audio: sticker.audio, mimetype: 'audio/ogg; codecs=opus', seconds: 1 }, options);
    const audio = sound.audioMessage;
    if (!audio?.mediaKey || !audio.fileEncSha256) throw new Error('Failed to prepare the audio.');
    audio.streamingSidecar = await createSidecar(sticker.audio, audio.mediaKey, audio.fileEncSha256);
    audio.seconds = Math.max(1, Math.ceil(sticker.seconds));
    content[STICKER_AUDIO_BYTES] = buildEnvelope(content.stickerMessage, audio);
    installEncoder();
  }
  return { id: message.key.id, content };
}

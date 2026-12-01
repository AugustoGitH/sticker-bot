import { proto } from '@whiskeysockets/baileys';
import { INNER_MESSAGE_FIELD, STICKER_AUDIO_FIELD, STICKER_FIELD } from '../constants.ts';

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
function field(fieldNumber: number, content: Uint8Array): Buffer {
  return Buffer.concat([varint(fieldNumber * 8 + 2), varint(content.length), content]);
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

import { proto } from '@whiskeysockets/baileys';
import { ENVELOPE_FIELD, STICKER_AUDIO_BYTES } from '../constants.ts';
import type { TaggedMessage } from '../types.ts';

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

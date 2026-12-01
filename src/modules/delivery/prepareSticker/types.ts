import type { proto } from '@whiskeysockets/baileys';
import { STICKER_AUDIO_BYTES } from './constants.ts';

export type TaggedMessage = proto.IMessage & { [STICKER_AUDIO_BYTES]?: Uint8Array };

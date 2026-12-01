import type { ConversionResult } from '@sticker-bot/modules/media';

export function describeSticker(sticker: ConversionResult): string {
  const kb = (bytes: Buffer) => `${(bytes.length / 1000).toFixed(0)} KB`;
  if (!sticker.animated) return `photo, ${kb(sticker.webp)}`;
  const sound = sticker.audio ? `with sound (${kb(sticker.audio)})` : `without sound${sticker.warning ? ` (${sticker.warning})` : ''}`;
  return `${sticker.seconds.toFixed(1)} s, ${kb(sticker.webp)}, ${sound}`;
}

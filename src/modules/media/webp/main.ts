/** Read WebP metadata without decoding the image. See THIRD-PARTY-LICENSES.md for EXIF attribution. */

import { randomUUID } from 'node:crypto';
import { buildChunk, chunks } from './utils/index.ts';

/** Store the pack name in EXIF as JSON in a minimal TIFF, tag 0x5741. */
export function writePackMetadata(webp: Buffer, name: string): Buffer {
  const json = Buffer.from(JSON.stringify({
    'sticker-pack-id': randomUUID(), 'sticker-pack-name': name, 'sticker-pack-publisher': '', emojis: [''],
  }));
  const tiff = Buffer.from('49492a00080000000100415707000000000016000000', 'hex');
  tiff.writeUInt32LE(json.length, 14);

  const originalChunks = chunks(webp).filter(b => b.kind !== 'EXIF');
  const parts: Buffer[] = originalChunks.map(b => Buffer.from(webp.subarray(b.start, b.end)));
  if (originalChunks[0]?.kind !== 'VP8X') {
    // Simple WebP files lack an extended header. All stickers are 512×512.
    const vp8x = Buffer.alloc(10);
    if (originalChunks.some(b => b.kind === 'ALPH' || b.kind === 'VP8L')) vp8x[0] = 0x10;
    vp8x.writeUIntLE(511, 4, 3);
    vp8x.writeUIntLE(511, 7, 3);
    parts.unshift(buildChunk('VP8X', vp8x));
  }
  parts[0]![8]! |= 0x08; // set the EXIF flag
  const body = Buffer.concat([Buffer.from('WEBP'), ...parts, buildChunk('EXIF', Buffer.concat([tiff, json]))]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

/** Read WebP metadata without decoding the image. See THIRD-PARTY-LICENSES.md for EXIF attribution. */
import { randomUUID } from 'node:crypto';

type Chunk = { kind: string; start: number; end: number; body: number };

function chunks(webp: Buffer): Chunk[] {
  if (webp.toString('ascii', 0, 4) !== 'RIFF' || webp.toString('ascii', 8, 12) !== 'WEBP') throw new Error('Invalid WebP file.');
  const list: Chunk[] = [];
  for (let i = 12; i + 8 <= webp.length;) {
    const size = webp.readUInt32LE(i + 4);
    const end = i + 8 + size + (size % 2);
    if (end > webp.length) throw new Error('Truncated WebP file.');
    list.push({ kind: webp.toString('ascii', i, i + 4), start: i, end, body: i + 8 });
    i = end;
  }
  return list;
}

/** Count animation frames and sum their durations. */
export function measureAnimation(webp: Buffer): { frames: number; ms: number } {
  const frames = chunks(webp).filter(b => b.kind === 'ANMF');
  return { frames: frames.length, ms: frames.reduce((sum, b) => sum + webp.readUIntLE(b.body + 12, 3), 0) };
}

/** Reserve space for sticker metadata. */
export const METADATA_RESERVE_BYTES = 1_000;

function buildChunk(kind: string, body: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.write(kind, 0, 'ascii');
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body, Buffer.alloc(body.length % 2)]);
}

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

/** Read the EXIF JSON for verification. */
export function readPackMetadata(webp: Buffer): Record<string, unknown> | undefined {
  const exif = chunks(webp).find(b => b.kind === 'EXIF');
  if (!exif) return undefined;
  const start = exif.body + 22;
  return JSON.parse(webp.toString('utf8', start, start + webp.readUInt32LE(exif.body + 14)));
}

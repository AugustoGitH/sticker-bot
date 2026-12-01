import type { Chunk } from '../types.ts';

export function chunks(webp: Buffer): Chunk[] {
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

export function buildChunk(kind: string, body: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.write(kind, 0, 'ascii');
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body, Buffer.alloc(body.length % 2)]);
}

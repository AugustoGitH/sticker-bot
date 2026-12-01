import { chunks } from './chunks.ts';

/** Read the EXIF JSON for verification. */
export function readPackMetadata(webp: Buffer): Record<string, unknown> | undefined {
  const exif = chunks(webp).find(b => b.kind === 'EXIF');
  if (!exif) return undefined;
  const start = exif.body + 22;
  return JSON.parse(webp.toString('utf8', start, start + webp.readUInt32LE(exif.body + 14)));
}

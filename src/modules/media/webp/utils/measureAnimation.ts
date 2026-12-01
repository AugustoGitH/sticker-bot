import { chunks } from './chunks.ts';

/** Count animation frames and sum their durations. */
export function measureAnimation(webp: Buffer): { frames: number; ms: number } {
  const frames = chunks(webp).filter(b => b.kind === 'ANMF');
  return { frames: frames.length, ms: frames.reduce((sum, b) => sum + webp.readUIntLE(b.body + 12, 3), 0) };
}

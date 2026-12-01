import { createCipheriv, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { getMediaKeys } from '@whiskeysockets/baileys';
import { SIDECAR_BLOCK_SIZE } from '../constants.ts';

/**
 * Compute a ten-byte HMAC-SHA256 for each 64 KiB ciphertext block, chaining the preceding 16 bytes.
 * Re-encrypt with the upload media key and verify the hash before using the result.
 */
export async function createSidecar(audio: Buffer, mediaKey: Uint8Array, expectedHash: Uint8Array): Promise<Buffer> {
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

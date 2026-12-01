/**
 * Encrypt WhatsApp session files on disk with AES-256-GCM outside the project tree.
 *
 * Hash filenames to keep contact identifiers out of directory listings.
 * Store the random encryption key separately with mode 0600.
 *
 * Protect against accidental copying, backup or version control of the session.
 * A process running as the same account can still read the key.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BufferJSON, initAuthCreds, proto, type AuthenticationState, type SignalDataTypeMap } from '@whiskeysockets/baileys';
import { paths } from './storage-paths.ts';

export const SESSION_DIR = paths.sessionDir;
export const KEY_FILE = paths.keyFile;

function readOrCreateKey(file: string): Buffer {
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, randomBytes(32).toString('base64'), { mode: 0o600, flag: 'wx' });
  }
  const key = Buffer.from(readFileSync(file, 'utf8').trim(), 'base64');
  if (key.length !== 32) throw new Error(`The key in ${file} is invalid.`);
  return key;
}

export function openVault(directory: string, keyFile: string) {
  const key = readOrCreateKey(keyFile);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  const path = (name: string) => join(directory, createHash('sha256').update(name).digest('hex'));

  return {
    read(name: string): unknown {
      const file = path(name);
      if (!existsSync(file)) return undefined;
      const data = readFileSync(file);
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), { authTagLength: 16 });
      decipher.setAAD(Buffer.from(name));
      decipher.setAuthTag(data.subarray(12, 28));
      const text = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
      return JSON.parse(text, BufferJSON.reviver);
    },
    // Use synchronous atomic writes because Baileys can issue concurrent updates.
    write(name: string, value: unknown): void {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
      cipher.setAAD(Buffer.from(name));
      const body = Buffer.concat([cipher.update(JSON.stringify(value, BufferJSON.replacer), 'utf8'), cipher.final()]);
      const file = path(name);
      writeFileSync(`${file}.tmp`, Buffer.concat([iv, cipher.getAuthTag(), body]), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    },
    remove(name: string): void { rmSync(path(name), { force: true }); },
  };
}

export function openSession(directory = SESSION_DIR, keyFile = KEY_FILE): { state: AuthenticationState; save: () => void } {
  const vault = openVault(directory, keyFile);
  const creds = (vault.read('creds') as AuthenticationState['creds'] | undefined) ?? initAuthCreds();
  return {
    save: () => vault.write('creds', creds),
    state: {
      creds,
      keys: {
        get: async (kind, ids) => {
          const result: Record<string, unknown> = {};
          for (const id of ids) {
            let value = vault.read(`${kind}-${id}`);
            if (value === undefined) continue;
            if (kind === 'app-state-sync-key') value = proto.Message.AppStateSyncKeyData.fromObject(value as object);
            result[id] = value;
          }
          return result as { [id: string]: SignalDataTypeMap[typeof kind] };
        },
        set: async data => {
          for (const [kind, items] of Object.entries(data))
            for (const [id, value] of Object.entries(items ?? {}))
              if (value) vault.write(`${kind}-${id}`, value);
              else vault.remove(`${kind}-${id}`);
        },
      },
    },
  };
}

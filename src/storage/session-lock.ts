/** Allow one process per session because WhatsApp replaces an existing connection. */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { paths } from './storage-paths.ts';

export const LOCK_FILE = paths.lockFile;

function isInUse(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  // Check the command in case a different process reused a stale PID.
  try { return /node\0.*\.ts/.test(readFileSync(`/proc/${pid}/cmdline`, 'utf8')); } catch { return false; }
}

export function lockSession(file = LOCK_FILE): () => void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  for (let attempt = 0; ; attempt++) {
    try {
      writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt > 1) throw error;
      const pid = Number(readFileSync(file, 'utf8'));
      if (isInUse(pid)) throw new Error(`The bot is already running (process ${pid}). Stop it with Ctrl+C first.`);
      rmSync(file, { force: true });
    }
  }
  const release = () => {
    try { if (readFileSync(file, 'utf8') === String(process.pid)) rmSync(file, { force: true }); } catch { /* Already released. */ }
  };
  process.once('exit', release);
  return release;
}

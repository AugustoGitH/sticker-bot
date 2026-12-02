import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { lockSession } from '../session-lock.ts';
import { storagePaths } from '../storage-paths.ts';
import { openSession, openVault } from '../session.ts';

test('lock enforces one process per session even after a crash', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lock-test-')), file = join(root, 'in-use');
  try {
    const other = join(root, 'other.ts');
    writeFileSync(other, 'setTimeout(() => {}, 20000);');
    const childProcess = spawn(process.execPath, [other]);
    writeFileSync(file, String(childProcess.pid));
    await new Promise(ok => setTimeout(ok, 300));
    assert.throws(() => lockSession(file), new RegExp(`already running \\(process ${childProcess.pid}\\)`));
    childProcess.kill('SIGKILL');
    await new Promise(ok => childProcess.once('exit', ok));
    const release = lockSession(file);
    assert.equal(readFileSync(file, 'utf8'), String(process.pid));
    release();
    assert.equal(readdirSync(root).includes('in-use'), false);
    writeFileSync(file, '1');
    lockSession(file)();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('new installations use English paths and existing sessions keep their key and lock', () => {
  const home = mkdtempSync(join(tmpdir(), 'storage-test-'));
  try {
    const project = join(home, 'checkout');
    const fresh = storagePaths(home, project);
    assert.equal(fresh.sessionDir, join(project, 'session'));
    const previous = join(home, '.local/state/sticker-bot/session');
    mkdirSync(project);
    symlinkSync(previous, fresh.sessionDir);
    assert.equal(storagePaths(home, project).sessionDir, previous);
    mkdirSync(previous, { recursive: true });
    assert.equal(storagePaths(home, project).sessionDir, previous);
    assert.equal(fresh.keyFile, join(home, '.config/sticker-bot/key'));
    const oldConfig = join(home, '.config/figurinha-bot');
    const oldState = join(home, '.local/state/figurinha-bot');
    const original = openSession(join(oldState, 'sessao'), join(oldConfig, 'chave'));
    original.save();

    const existing = storagePaths(home, project);
    assert.equal(existing.lockFile, join(oldState, 'em-uso'));
    assert.equal(existing.keysDir, oldConfig);
    assert.equal(existing.storyStateFile, join(oldState, 'stories.json'));
    const restored = openSession(existing.sessionDir, existing.keyFile);
    assert.deepEqual(restored.state.creds.noiseKey, original.state.creds.noiseKey);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('session is encrypted, private, recoverable and tamper-evident', async () => {
  const root = mkdtempSync(join(tmpdir(), 'session-test-'));
  try {
    const directory = join(root, 'session'), key = join(root, 'config', 'key');
    const first = openSession(directory, key);
    first.save();
    await first.state.keys.set({ session: { '5511888888888.0': Buffer.from('contact-secret') } });
    const second = openSession(directory, key);
    assert.equal(second.state.creds.registrationId, first.state.creds.registrationId);
    const loaded = await second.state.keys.get('session', ['5511888888888.0']);
    assert.equal(Buffer.from(loaded['5511888888888.0']!).toString(), 'contact-secret');

    for (const name of readdirSync(directory)) {
      assert.match(name, /^[0-9a-f]{64}$/);
      assert.equal(statSync(join(directory, name)).mode & 0o077, 0);
      const content = readFileSync(join(directory, name));
      assert.equal(content.includes('secret') || content.includes('noiseKey'), false);
    }
    assert.equal(statSync(key).mode & 0o077, 0);

    const target = join(directory, readdirSync(directory)[0]!);
    const bytes = readFileSync(target);
    bytes[bytes.length - 1]! ^= 1;
    writeFileSync(target, bytes);
    const vault = openVault(directory, key);
    assert.throws(() => { vault.read('creds'); vault.read('session-5511888888888.0'); });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

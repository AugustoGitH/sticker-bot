import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('dependency console output is suppressed', () => {
  const code = "await import('./src/runtime/terminal.ts'); for (const m of ['log','info','warn','error','debug','trace','dir']) console[m]('Closing session: SECRET');";
  const { stdout, stderr, status } = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  assert.equal(status, 0);
  assert.doesNotMatch(stdout + stderr, /SECRET/);
});

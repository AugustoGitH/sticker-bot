import { existsSync, lstatSync, readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

// Keep existing installations on one layout so both versions share the same session lock and key.
export function storagePaths(home: string, projectRoot: string) {
  const stateRoot = join(home, '.local', 'state');
  const configRoot = join(home, '.config');
  const legacy = existsSync(join(stateRoot, 'figurinha-bot')) || existsSync(join(configRoot, 'figurinha-bot'));
  const app = legacy ? 'figurinha-bot' : 'sticker-bot';
  const stateDir = join(stateRoot, app);
  const configDir = join(configRoot, app);
  const previousSession = join(stateDir, legacy ? 'sessao' : 'session');
  const projectSession = join(projectRoot, 'session');
  // Resolve the shortcut even after logout removes its target directory.
  const linksToPrevious = lstatSync(projectSession, { throwIfNoEntry: false })?.isSymbolicLink()
    && resolve(projectRoot, readlinkSync(projectSession)) === previousSession;
  return {
    sessionDir: existsSync(previousSession) || linksToPrevious ? previousSession : projectSession,
    keyFile: join(configDir, legacy ? 'chave' : 'key'),
    lockFile: join(stateDir, legacy ? 'em-uso' : 'in-use'),
    keysDir: configDir,
    storyStateFile: join(stateDir, 'stories.json'),
  };
}

export const paths = storagePaths(homedir(), join(import.meta.dirname, '../..'));

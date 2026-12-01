import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Keep existing installations on one layout so both versions share the same session lock and key.
export function storagePaths(home: string) {
  const stateRoot = join(home, '.local', 'state');
  const configRoot = join(home, '.config');
  const legacy = existsSync(join(stateRoot, 'figurinha-bot')) || existsSync(join(configRoot, 'figurinha-bot'));
  const app = legacy ? 'figurinha-bot' : 'sticker-bot';
  const stateDir = join(stateRoot, app);
  const configDir = join(configRoot, app);
  return {
    sessionDir: join(stateDir, legacy ? 'sessao' : 'session'),
    keyFile: join(configDir, legacy ? 'chave' : 'key'),
    lockFile: join(stateDir, legacy ? 'em-uso' : 'in-use'),
    keysDir: configDir,
    storyStateFile: join(stateDir, 'stories.json'),
  };
}

export const paths = storagePaths(homedir());

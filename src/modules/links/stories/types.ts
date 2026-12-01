import type { Provider } from './providers/index.ts';

export type State = { cooldowns: Record<string, number>; videos: Record<string, { url: string | null; expiresAt: number }> };

export type SavedState = {
  cooldowns?: State['cooldowns'];
  descansos?: State['cooldowns'];
  videos?: Record<string, { url: string | null; expiresAt?: number; ate?: number }>;
};

export type ProviderPoolOptions = {
  providers?: readonly Provider[];
  keysDir?: string;
  env?: NodeJS.ProcessEnv;
  stateFile?: string;
  fetchImpl?: typeof fetch;
  notify?: (text: string) => void;
};

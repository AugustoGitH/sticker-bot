/**
 * Retrieve public Instagram stories through third-party providers without logging in.
 *
 * Instagram requires authentication for direct story access. Providers can see
 * which stories the owner requests.
 */

import { createWriteStream, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { log } from '../../../runtime/terminal.ts';
import { paths } from '../../../storage/storage-paths.ts';
import { LinkError } from '../errors/LinkError.ts';
import { cacheExpiry, parseCdnUrl } from './utils/cdn.ts';
import { DEFAULT_TTL_MS, MAX_BYTES, MAX_CACHED } from './constants.ts';
import { InvalidKeyError, PROVIDERS, QuotaExceededError, StoryNotFoundError, type Provider, type Story, type StoryQuery } from './providers/index.ts';
import type { ProviderPoolOptions, SavedState, State } from './types.ts';

export class ProviderPool {
  readonly #state: State;
  readonly #env: NodeJS.ProcessEnv;

  constructor(options: ProviderPoolOptions = {}) {
    this.#env = options.env ?? process.env;
    this.providers = options.providers ?? PROVIDERS;
    this.keysDir = options.keysDir ?? paths.keysDir;
    this.stateFile = options.stateFile ?? paths.storyStateFile;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.notify = options.notify ?? log;
    this.#state = { cooldowns: {}, videos: {} };
    try {
      const saved = JSON.parse(readFileSync(this.stateFile, 'utf8')) as SavedState;
      this.#state.cooldowns = saved.cooldowns ?? saved.descansos ?? {};
      for (const [id, entry] of Object.entries(saved.videos ?? {})) {
        const expiresAt = entry.expiresAt ?? entry.ate;
        if (typeof expiresAt === 'number') this.#state.videos[id] = { url: entry.url, expiresAt };
      }
    } catch { /* Empty on first use or if the cache is unreadable. */ }
  }
  readonly providers: readonly Provider[];
  readonly keysDir: string;
  readonly stateFile: string;
  readonly fetchImpl: typeof fetch;
  readonly notify: (text: string) => void;

  #save(now: number): void {
    const videos = Object.entries(this.#state.videos).filter(([, v]) => v.expiresAt > now).slice(-MAX_CACHED);
    this.#state.videos = Object.fromEntries(videos);
    try {
      mkdirSync(dirname(this.stateFile), { recursive: true, mode: 0o700 });
      writeFileSync(`${this.stateFile}.tmp`, JSON.stringify(this.#state), { mode: 0o600 });
      renameSync(`${this.stateFile}.tmp`, this.stateFile);
    } catch { /* Keep using the in-memory cache if persistence fails. */ }
  }

  /** Read keys on demand so adding a provider does not require a restart. */
  #key({ file }: Provider): string {
    const key = this.#env[`${file.toUpperCase()}_API_KEY`]?.trim();
    if (key) return key;
    try { return readFileSync(join(this.keysDir, file), 'utf8').trim(); } catch { return ''; }
  }

  /** Summarize provider availability at startup. */
  summary(now = Date.now()): string {
    return this.providers.map(p => `${p.name} ${!this.#key(p) ? 'no key' : (this.#state.cooldowns[p.name] ?? 0) > now ? 'out of quota' : 'active'}`).join(', ');
  }

  #store(stories: Story[], now: number): void {
    for (const { id, video, end } of stories) {
      const url = video === null ? undefined : parseCdnUrl(video);
      if (video === null) this.#state.videos[id] = { url: null, expiresAt: end ?? now + DEFAULT_TTL_MS };
      else if (url) this.#state.videos[id] = { url: url.href, expiresAt: cacheExpiry(url, end, now) };
    }
  }

  async #lookup(storyQuery: StoryQuery, now: number): Promise<string | null> {
    const stored = this.#state.videos[storyQuery.id];
    if (stored && stored.expiresAt > now) return stored.url;

    let configured = 0, exhausted = 0, rejected = 0;
    for (const provider of this.providers) {
      const key = this.#key(provider);
      if (!key) continue;
      configured++;
      if ((this.#state.cooldowns[provider.name] ?? 0) > now) { exhausted++; continue; }
      try {
        const stories = await provider.query(storyQuery, { key, fetchImpl: this.fetchImpl, notify: t => this.notify(`stories: ${provider.name}, ${t}`) });
        const match = stories.find(s => s.id === storyQuery.id);
        if (!match) throw new StoryNotFoundError();
        if (match.video !== null && !parseCdnUrl(match.video)) throw new Error('unexpected address');
        this.#store(stories, now);
        delete this.#state.cooldowns[provider.name];
        this.#save(now);
        return match.video === null ? null : parseCdnUrl(match.video)!.href;
      } catch (error) {
        if (error instanceof StoryNotFoundError) throw new LinkError('Story not found. It may have expired or belong to a private profile.');
        if (error instanceof QuotaExceededError) {
          exhausted++;
          this.#state.cooldowns[provider.name] = now + provider.cooldownMs;
          this.#save(now);
          this.notify(`stories: ${provider.name} out of quota`);
        } else if (error instanceof InvalidKeyError) {
          rejected++;
          this.notify(`stories: ${provider.name} rejected the key`);
        } else this.notify(`stories: ${provider.name} failed (${(error as Error).message})`);
      }
    }
    if (!configured) throw new LinkError('Stories need a provider key. None are configured on this computer.');
    if (exhausted === configured) throw new LinkError('All story providers are out of quota.');
    if (rejected === configured) throw new LinkError('The story provider key was rejected.');
    throw new LinkError('Could not retrieve the story. It may have expired, or the providers may be unavailable. If it is still active, try again in a few minutes.');
  }

  async download(storyQuery: StoryQuery, directory: string, now = Date.now()): Promise<string> {
    const url = await this.#lookup(storyQuery, now);
    if (url === null) throw new LinkError('This story is a photo. Only video links are supported.');
    const response = await this.fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(90_000) }).catch(() => undefined);
    if (!response?.ok || !response.body) {
      delete this.#state.videos[storyQuery.id];
      this.#save(now);
      throw new LinkError('Could not download the story video. Try again shortly.');
    }
    let bytes = 0;
    const file = join(directory, 'story.mp4');
    await pipeline(Readable.fromWeb(response.body as never), async function* (source: AsyncIterable<Buffer>) {
      for await (const part of source) {
        if ((bytes += part.length) > MAX_BYTES) throw new LinkError('The linked video exceeds 100 MB.');
        yield part;
      }
    }, createWriteStream(file, { mode: 0o600 }));
    return file;
  }
}

let defaultPool: ProviderPool | undefined;

export const providerPool = (): ProviderPool => (defaultPool ??= new ProviderPool());

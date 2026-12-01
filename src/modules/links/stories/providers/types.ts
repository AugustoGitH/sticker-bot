/**
 * Third-party providers for public stories, each with its own account and quota.
 * Try providers with renewable quotas first.
 */
export type StoryQuery = { username: string; id: string };

/** A null video denotes a photo. The end timestamp is the story expiration time. */
export type Story = { id: string; video: string | null; end?: number };

type ProviderTools = { key: string; fetchImpl: typeof fetch; notify: (text: string) => void };

export type Provider = {
  name: string;
  file: string;
  /** Cooldown after quota exhaustion. */
  cooldownMs: number;
  /** A response can include additional stories from the same profile at no extra cost. */
  query: (storyQuery: StoryQuery, tools: ProviderTools) => Promise<Story[]>;
};

export type Item = { pk?: unknown; video_url?: unknown; taken_at?: unknown };

export type ApifyItem = { type?: string; download_url?: unknown; thumbnail_url?: unknown };

/** Omitting the end time selects up to ten seconds from the start. */
export type Clip = { start: number; end?: number };
export type Options = { muted: boolean; fullFrame: boolean; clip?: Clip };

function seconds(text: string): number {
  const parts = text.split(':').map(Number);
  return parts.length === 2 ? parts[0]! * 60 + parts[1]! : parts[0]!;
}

export const formatTime = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Parse mute, full and a clip range such as 0:12-0:18, 12-18 or 0:12. */
export function parseOptions(words: string[]): Options {
  const options: Options = { muted: false, fullFrame: false };
  for (const word of words.map(p => p.toLowerCase())) {
    const match = /^(\d+(?::[0-5]?\d)?(?:\.\d+)?)(?:-(\d+(?::[0-5]?\d)?(?:\.\d+)?))?$/.exec(word);
    if (word === 'mute') options.muted = true;
    else if (word === 'full') options.fullFrame = true;
    // Treat an isolated number such as 2024 as an ordinary caption.
    else if (match && /[:-]/.test(word)) {
      const start = seconds(match[1]!);
      const end = match[2] === undefined ? undefined : seconds(match[2]);
      if (end !== undefined && end <= start) throw new Error('The clip must end after its start.');
      options.clip = end === undefined ? { start } : { start, end };
    } else throw new Error(`Unknown option "${word}". Use mute, full, or a clip range like 0:12-0:18.`);
  }
  return options;
}

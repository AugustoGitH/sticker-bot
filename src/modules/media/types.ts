export type Sticker = { webp: Buffer; animated: boolean; audio?: Buffer; seconds: number };

export type ConversionResult = Sticker & {
  /** Reason for sending without audio. */
  warning?: string;
};

/** Omitting the end time selects up to ten seconds from the start. */
type Clip = { start: number; end?: number };

export type Options = { muted: boolean; fullFrame: boolean; clip?: Clip };

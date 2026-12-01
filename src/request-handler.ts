/** Queue requests from the owner and send the resulting stickers. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { downloadMediaMessage, type WAMessage } from '@whiskeysockets/baileys';
import { ClipRequiredError } from './converter.ts';
import { RESTRICTION_CODE, convertAndSend, describeSticker, SendError } from './send-sticker.ts';
import { downloadLink } from './links.ts';
import { parseMessage, readSelfChatText, type StickerRequest } from './request.ts';
import { PendingClips } from './pending-clips.ts';
import { DuplicateTracker } from './duplicates.ts';
import { log, errorMessage } from './terminal.ts';
import { logger, type Connection } from './whatsapp.ts';

const MAX_INPUT_BYTES = 16 * 1024 * 1024;
const MAX_QUEUE_SIZE = 5;
const REQUEST_TIMEOUT_MS = 180_000;
/** Hourly send limit across all other chats. */
export const MAX_EXTERNAL_SENDS_PER_HOUR = 20;
const HOUR_MS = 60 * 60_000;

type Dependencies = {
  send: typeof convertAndSend;
  downloadLink: typeof downloadLink;
  downloadMedia: (message: WAMessage, connectionRef: Connection) => Promise<Buffer>;
  log: (text: string) => void;
  requestDelayMs: number;
};

const DEFAULTS: Dependencies = {
  send: convertAndSend,
  downloadLink,
  downloadMedia: (message, { socket }) => downloadMediaMessage(message, 'buffer', {}, { logger, reuploadRequest: m => socket.updateMediaMessage(m) }),
  log,
  requestDelayMs: 2000,
};

export class RequestHandler {
  readonly #connectionRef: () => Connection | undefined;
  readonly #deps: Dependencies;
  readonly #duplicates = new DuplicateTracker();
  readonly #pending = new PendingClips();
  #queue = Promise.resolve();
  #queued = 0;
  #externalSendsPaused = false;
  #externalSends: number[] = [];

  constructor(connectionRef: () => Connection | undefined, dependencies: Partial<Dependencies> = {}) {
    this.#connectionRef = connectionRef;
    this.#deps = { ...DEFAULTS, ...dependencies };
  }

  /** Wait until all queued work finishes. */
  async waitUntilIdle(): Promise<void> {
    let current;
    do { current = this.#queue; await current; } while (current !== this.#queue);
  }

  receive(message: WAMessage): void {
    const connectionRef = this.#connectionRef();
    // Allow the initial socket connection to finish before handling early messages.
    if (!connectionRef) return void setTimeout(() => { if (this.#connectionRef()) this.receive(message); }, 3000);
    const text = readSelfChatText(message, connectionRef.owner);
    const parsed = (text && this.#pending.reply(text)) ?? parseMessage(message, connectionRef.owner);
    const { id } = message.key;
    if (!parsed || !id) return;
    if (this.#duplicates.isDuplicateMessage(id)) return this.#deps.log('Ignored: WhatsApp delivered the same message again');
    if ('error' in parsed) return void this.#notify(parsed.error, parsed.selfChat, message);
    const { request } = parsed;
    if (this.#queued >= MAX_QUEUE_SIZE) return void this.#notify(`There are already ${MAX_QUEUE_SIZE} requests in the queue. Try again shortly.`, request.selfChat, message);
    if (this.#duplicates.isDuplicateRequest(request)) return this.#deps.log('Ignored: duplicate request (same media and options)');
    this.#pending.forget(request);
    this.#queued++;
    this.#queue = this.#queue.then(() => this.#processRequest(request))
      .catch(error => this.#deps.log(`Failed: ${errorMessage(error)}`))
      .finally(() => { this.#queued--; });
  }

  /** Send reactions and status messages only to the self-chat. */
  async #react({ message, selfChat }: StickerRequest, emoji: string): Promise<void> {
    const { socket, ownerJid } = this.#connectionRef()!;
    if (selfChat) await socket.sendMessage(ownerJid, { react: { text: emoji, key: message.key } }).catch(() => undefined);
  }

  /** Return the sent message ID to match replies to prompts. */
  async #notify(text: string, selfChat: boolean, quoted?: WAMessage): Promise<string | undefined> {
    const { socket, ownerJid } = this.#connectionRef()!;
    const content = { text: selfChat ? text : `Request from another chat: ${text}` };
    const sent = await socket.sendMessage(ownerJid, content, selfChat && quoted ? { quoted } : {}).catch(() => undefined);
    return sent?.key.id ?? undefined;
  }

  async #download({ link, message, size }: StickerRequest, directory: string): Promise<string> {
    if (link) return this.#deps.downloadLink(link, directory);
    if (size > MAX_INPUT_BYTES) throw new Error('The file exceeds 16 MB.');
    const file = join(directory, 'media');
    await writeFile(file, await this.#deps.downloadMedia(message, this.#connectionRef()!), { mode: 0o600 });
    return file;
  }

  async #fulfill(request: StickerRequest): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'sticker-input-'));
    try {
      const file = await this.#download(request, directory);
      const sticker = await this.#deps.send(this.#connectionRef()!, { ...request, file });
      if (sticker.warning) await this.#notify(`Sent without sound: ${sticker.warning}.`, request.selfChat, request.message);
      return describeSticker(sticker);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  async #askForClip(request: StickerRequest, reason: string): Promise<void> {
    await this.#react(request, '✂️');
    const id = await this.#notify(`${reason}\n\nReply with a clip range:\n• 0:12-0:20 (only this section)\n• 0:12 (up to 10 seconds from here)`, request.selfChat, request.message);
    if (id) this.#pending.store(id, request);
    this.#deps.log(`Waiting for a clip range${request.selfChat ? '' : ' for a request from another chat'}: ${reason}`);
  }

  /** Explain why sends to another chat are currently blocked. */
  #externalSendBlockReason(now: number): string | undefined {
    if (this.#externalSendsPaused) return 'Sends to other chats are paused until you restart the bot.';
    this.#externalSends = this.#externalSends.filter(timestamp => now - timestamp < HOUR_MS);
    if (this.#externalSends.length >= MAX_EXTERNAL_SENDS_PER_HOUR) return `Limit of ${MAX_EXTERNAL_SENDS_PER_HOUR} stickers per hour in other chats.`;
    return undefined;
  }

  async #processRequest(request: StickerRequest): Promise<void> {
    const start = performance.now();
    const where = request.selfChat ? '' : ' in another chat';
    await this.#react(request, '⏳');
    try {
      const blockReason = request.selfChat ? undefined : this.#externalSendBlockReason(Date.now());
      if (blockReason) throw new Error(blockReason);
      const timeout = delay(REQUEST_TIMEOUT_MS, undefined, { ref: false }).then(() => { throw new Error('The request timed out.'); });
      const summary = await Promise.race([this.#fulfill(request), timeout]);
      this.#duplicates.finish(request, true);
      if (!request.selfChat) this.#externalSends.push(Date.now());
      await this.#react(request, '✅');
      this.#deps.log(`Sticker sent${where}: ${summary}, in ${((performance.now() - start) / 1000).toFixed(1)} s`);
    } catch (error) {
      this.#duplicates.finish(request, false);
      if (error instanceof ClipRequiredError) return this.#askForClip(request, error.message);
      if (error instanceof SendError && error.code === RESTRICTION_CODE && !request.selfChat) this.#externalSendsPaused = true;
      const text = errorMessage(error) + (this.#externalSendsPaused && !request.selfChat ? ' Other chats will stay paused until you restart the bot.' : '');
      await this.#react(request, '❌');
      await this.#notify(text, request.selfChat, request.message);
      this.#deps.log(`Failed${where}: ${errorMessage(error)}`);
    }
    await delay(this.#deps.requestDelayMs);
  }
}

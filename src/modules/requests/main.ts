/** Queue requests from the owner and send the resulting stickers. */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { WAMessage } from '@whiskeysockets/baileys';
import { RESTRICTION_CODE, SendError, describeSticker } from '@sticker-bot/modules/delivery';
import { ClipRequiredError } from '@sticker-bot/modules/media';
import type { Connection } from '@sticker-bot/modules/whatsapp';
import { errorMessage } from '../../runtime/terminal.ts';
import { HOUR_MS, MAX_EXTERNAL_SENDS_PER_HOUR, MAX_INPUT_BYTES, MAX_QUEUE_SIZE, REQUEST_TIMEOUT_MS, STICKER_HELP } from './constants.ts';
import { createRequestDependencies } from './factories/index.ts';
import { DuplicateTracker, PendingClips } from './stores/index.ts';
import { parseMessage, readSelfChatText } from './utils/index.ts';
import type { Dependencies, StickerRequest } from './types.ts';

export class RequestHandler {
  readonly #getConnection: () => Connection | undefined;
  readonly #deps: Dependencies;
  readonly #duplicates = new DuplicateTracker();
  readonly #pending = new PendingClips();
  #queue = Promise.resolve();
  #queued = 0;
  #externalSendsPaused = false;
  #externalSends: number[] = [];

  constructor(getConnection: () => Connection | undefined, dependencies: Partial<Dependencies> = {}) {
    this.#getConnection = getConnection;
    this.#deps = createRequestDependencies(dependencies);
  }

  /** Wait until all queued work finishes. */
  async waitUntilIdle(): Promise<void> {
    let current;
    do { current = this.#queue; await current; } while (current !== this.#queue);
  }

  receive(message: WAMessage): void {
    const activeConnection = this.#getConnection();
    // Allow the initial socket connection to finish before handling early messages.
    if (!activeConnection) return void setTimeout(() => { if (this.#getConnection()) this.receive(message); }, 3000);
    const text = readSelfChatText(message, activeConnection.owner);
    if (text && /^!sticker\s+help$/i.test(text.text) && message.key.id) {
      if (!this.#duplicates.isDuplicateMessage(message.key.id)) void this.#notify(STICKER_HELP, true, message);
      return;
    }
    const parsed = (text && this.#pending.reply(text)) ?? parseMessage(message, activeConnection.owner);
    const { id } = message.key;
    if (!parsed || !id) return;
    if (this.#duplicates.isDuplicateMessage(id)) return this.#deps.log('Ignored: WhatsApp delivered the same message again');
    if ('error' in parsed) return void this.#notify(`💬 *Check your reply*\n${parsed.error}`, parsed.selfChat, message);
    const { request } = parsed;
    if (this.#queued >= MAX_QUEUE_SIZE) return void this.#notify(`⏳ *Queue full*\nAll ${MAX_QUEUE_SIZE} slots are busy. Send your request again after a sticker arrives.`, request.selfChat, message);
    if (this.#duplicates.isDuplicateRequest(request)) return this.#deps.log('Ignored: duplicate request (same media and options)');
    this.#pending.forget(request);
    const queuedReaction = this.#queued > 0 ? this.#react(request, '🕒') : undefined;
    this.#queued++;
    this.#queue = this.#queue.then(async () => {
      await queuedReaction;
      await this.#processRequest(request);
    })
      .catch(error => this.#deps.log(`Failed: ${errorMessage(error)}`))
      .finally(() => { this.#queued--; });
  }

  /** Send reactions and status messages only to the self-chat. */
  async #react({ message, selfChat }: StickerRequest, emoji: string): Promise<void> {
    const { socket, ownerJid } = this.#getConnection()!;
    if (selfChat) await socket.sendMessage(ownerJid, { react: { text: emoji, key: message.key } }).catch(() => undefined);
  }

  /** Return the sent message ID to match replies to prompts. */
  async #notify(text: string, selfChat: boolean, quoted?: WAMessage): Promise<string | undefined> {
    const { socket, ownerJid } = this.#getConnection()!;
    const content = { text: selfChat ? text : `${text}\n\n_Request from another chat_` };
    const sent = await socket.sendMessage(ownerJid, content, selfChat && quoted ? { quoted } : {}).catch(() => undefined);
    return sent?.key.id ?? undefined;
  }

  async #download({ link, message, size }: StickerRequest, directory: string): Promise<string> {
    if (link) return this.#deps.downloadLink(link, directory);
    if (size > MAX_INPUT_BYTES) throw new Error('The file exceeds 16 MB.');
    const file = join(directory, 'media');
    await writeFile(file, await this.#deps.downloadMedia(message, this.#getConnection()!), { mode: 0o600 });
    return file;
  }

  async #fulfill(request: StickerRequest): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'sticker-input-'));
    try {
      const file = await this.#download(request, directory);
      const sticker = await this.#deps.send(this.#getConnection()!, { ...request, file });
      if (sticker.warning) await this.#notify(`🔇 *Sticker sent without sound*\n${sticker.warning}`, request.selfChat, request.message);
      return describeSticker(sticker);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  async #askForClip(request: StickerRequest, reason: string): Promise<void> {
    await this.#react(request, '✂️');
    const id = await this.#notify(`✂️ *Choose your clip*\n${reason}\n\nReply to this message with a time from your video.\n• 0:02-0:06 for those four seconds\n• 0:00 for the first ten seconds or less`, request.selfChat, request.message);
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
      const text = errorMessage(error) + (error instanceof SendError && error.code === RESTRICTION_CODE && !request.selfChat ? ' Other chats will stay paused until you restart the bot.' : '');
      await this.#react(request, '❌');
      await this.#notify(`⚠️ *Sticker couldn’t be sent*\n${text}`, request.selfChat, request.message);
      this.#deps.log(`Failed${where}: ${errorMessage(error)}`);
    }
    await delay(this.#deps.requestDelayMs);
  }
}

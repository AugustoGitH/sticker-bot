/** Start the sticker request handler with npm start. */
import { errorMessage, log, printLine } from '../runtime/terminal.ts';
import { RequestHandler } from '@sticker-bot/modules/requests';
import { providerPool } from '@sticker-bot/modules/links';
import { connect, type Connection } from '@sticker-bot/modules/whatsapp';

let activeConnection: Connection | undefined;
const handler = new RequestHandler(() => activeConnection);

function shutdown(reason: string, code: number): void {
  log(reason);
  activeConnection?.close();
  setTimeout(() => process.exit(code), 500);
}

process.on('SIGINT', () => shutdown('Shutting down', 0));
process.on('SIGTERM', () => shutdown('Shutting down', 0));

try {
  printLine('Connecting...');
  activeConnection = await connect({ onMessage: message => handler.receive(message), onDisconnect: reason => shutdown(reason, 1) });
  log('Ready (Ctrl+C to stop)');
  printLine('  In your self-chat, send a photo, GIF, video, or TikTok/Instagram link');
  printLine('  In any chat, reply to media or a link with !sticker');
  printLine(`  Instagram stories: ${providerPool().summary()}`);
} catch (error) {
  shutdown(errorMessage(error), 1);
}

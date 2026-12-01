/** Start the sticker request handler with npm start. */
import { printLine, log, errorMessage } from './terminal.ts';
import { RequestHandler } from './request-handler.ts';
import { providerPool } from './stories.ts';
import { connect, type Connection } from './whatsapp.ts';

let connectionRef: Connection | undefined;
const handler = new RequestHandler(() => connectionRef);

function shutdown(reason: string, code: number): void {
  log(reason);
  connectionRef?.close();
  setTimeout(() => process.exit(code), 500);
}

process.on('SIGINT', () => shutdown('Shutting down', 0));
process.on('SIGTERM', () => shutdown('Shutting down', 0));

try {
  printLine('Connecting...');
  connectionRef = await connect({ onMessage: message => handler.receive(message), onDisconnect: reason => shutdown(reason, 1) });
  log('Ready (Ctrl+C to stop)');
  printLine('  In your self-chat, send a photo, GIF, video, or TikTok/Instagram link');
  printLine('  In any chat, reply to media or a link with !sticker');
  printLine(`  Instagram stories: ${providerPool().summary()}`);
} catch (error) {
  shutdown(errorMessage(error), 1);
}

/**
 * Send a local file to the self-chat as a sticker.
 *
 *   npm run send -- video.mp4 [mute] [full] [0:12-0:18]
 *   npm run logout    delete the local session
 */
import { printLine, errorMessage } from './terminal.ts';
import { rmSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { convertAndSend, describeSticker } from './send-sticker.ts';
import { parseOptions } from './options.ts';
import { SESSION_DIR } from './session.ts';
import { connect } from './whatsapp.ts';

async function main(): Promise<void> {
  const [file, ...words] = process.argv.slice(2);
  if (file === '--logout') {
    rmSync(SESSION_DIR, { recursive: true, force: true });
    printLine('Local session deleted. Also remove the device in Settings > Linked devices.');
    return;
  }
  if (!file) throw new Error('Usage: npm run send -- video.mp4 [mute] [full] [0:12-0:18]');
  const options = parseOptions(words);
  printLine('Connecting...');
  const connectionRef = await connect();
  // Give WhatsApp time to finish setting up a newly linked device.
  await delay(4000);
  const kind = /\.(jpe?g|png|webp)$/i.test(file) ? 'photo' : 'animated';
  printLine(`Sent: ${describeSticker(await convertAndSend(connectionRef, { file, kind, options, destination: connectionRef.ownerJid }))}`);
  // Allow the phone time to request a resend.
  await delay(8000);
  connectionRef.close();
}

main().catch((error: unknown) => {
  printLine(errorMessage(error));
  process.exitCode = 1;
}).finally(() => setTimeout(() => process.exit(), 500));

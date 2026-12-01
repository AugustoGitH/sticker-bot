/** Convert locally with npm run convert -- <video.mp4 or link> [mute] [full] [0:12-0:18]. */
import { errorMessage, printLine } from '../runtime/terminal.ts';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convertVideo, parseOptions } from '@sticker-bot/modules/media';
import { downloadLink, findLink } from '@sticker-bot/modules/links';

async function main(): Promise<void> {
  const [input, ...words] = process.argv.slice(2);
  if (!input) throw new Error('Usage: npm run convert -- <video.mp4 or link> [mute] [full] [0:12-0:18]');
  const options = parseOptions(words);
  const start = performance.now();
  const directory = await mkdtemp(join(tmpdir(), 'sticker-input-'));
  try {
    const sticker = await convertVideo(findLink(input) ? await downloadLink(input, directory) : input, options);
    await mkdir('output', { recursive: true });
    await writeFile('output/sticker.webp', sticker.webp);
    if (sticker.audio) await writeFile('output/sticker.ogg', sticker.audio);
    printLine(`output/sticker.webp: ${(sticker.webp.length / 1000).toFixed(0)} KB, ${sticker.seconds.toFixed(1)} s`);
    printLine(sticker.audio ? `output/sticker.ogg: ${(sticker.audio.length / 1000).toFixed(0)} KB` : `without sound${sticker.warning ? `: ${sticker.warning}` : ''}`);
    printLine(`Elapsed: ${((performance.now() - start) / 1000).toFixed(1)} s`);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

main().catch((error: unknown) => {
  printLine(errorMessage(error));
  process.exitCode = 1;
});

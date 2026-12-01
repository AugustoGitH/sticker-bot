/** Resolve TikTok and Instagram links. Download posts with yt-dlp and stories through the provider pool. */

import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { run } from '../../runtime/process.ts';
import { LinkError } from './errors/LinkError.ts';
import { explainFailure } from './utils/explainFailure.ts';
import { resolveLink } from './services/resolveLink.ts';
import { parseStory, providerPool } from './stories/index.ts';
import { withRetries } from './services/withRetries.ts';

/** Download a linked video into the given directory and return its path. */
export async function downloadLink(link: string, directory: string): Promise<string> {
  const url = await resolveLink(link);
  const story = parseStory(new URL(url));
  if (story) return providerPool().download(story, directory);
  const { stdout } = await withRetries(() => run('yt-dlp', [
    '--ignore-config', '--force-ipv4', '--no-cache-dir', '--no-warnings', '--no-progress', '--no-playlist', '--playlist-items', '1',
    // Disable the generic extractor to restrict downloads to the supported platforms.
    '--use-extractors', 'TikTok,Instagram,-generic',
    '--socket-timeout', '20', '--retries', '2', '--extractor-retries', '2', '--max-filesize', '100M',
    // Allow separate audio and video streams. A 720p source is sufficient for 512×512 output.
    '-f', 'bv*+ba/b', '-S', 'res:720,vcodec:h264,acodec:aac', '--merge-output-format', 'mp4',
    '--no-simulate', '--print', 'after_move:filepath', '-o', resolve(directory, 'video.%(ext)s'), '--', url,
  ], 60_000, { ...process.env, PATH: `${process.env.PATH ?? ''}:${homedir()}/.local/bin` })).catch((error: Error) => {
    throw /is not installed|timed out after/.test(error.message) ? error : new LinkError(explainFailure(error.message));
  });
  const file = stdout.trim().split('\n').at(-1) ?? '';
  // yt-dlp can skip oversized files without returning an error.
  if (!file) throw new LinkError('The linked video exceeds 100 MB.');
  if (dirname(resolve(file)) !== resolve(directory)) throw new Error('File is outside the expected directory.');
  return file;
}

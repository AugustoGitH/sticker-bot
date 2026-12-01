import { TRANSIENT_FAILURE } from '../constants.ts';

export function explainFailure(output: string): string {
  if (/IP address is blocked/i.test(output)) return 'TikTok blocked this video on your network.';
  if (/no video|No video formats/i.test(output)) return 'This post has no video. Only video links are supported.';
  if (/log ?in|empty media response|authentication|private|not available|unavailable/i.test(output)) return 'The post is private, was deleted, or requires a login.';
  if (TRANSIENT_FAILURE.test(output) || /HTTP Error 429/.test(output)) return 'The social network did not respond. Try again shortly.';
  return 'Could not download this link. If all links fail, update the downloader with pipx upgrade yt-dlp';
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findLink } from '../index.ts';
import { resolveLink, withRetries } from '../services/index.ts';
import { explainFailure } from '../utils/index.ts';
import { parseStory } from '../stories/utils/index.ts';

const TIKTOK = 'https://vm.tiktok.com/ZMabc/', REEL = 'https://www.instagram.com/reel/Chunk8-jurw/?igsh=x';

test('links recognize only TikTok and Instagram', () => {
  assert.equal(findLink(`look at this ${TIKTOK} haha`), TIKTOK);
  assert.equal(findLink(`https://youtube.com/watch?v=1 ${REEL}`), REEL);
  for (const invalid of ['https://youtube.com/x', 'https://tiktok.com.evil.com/@a/video/1', 'https://evil.com/?u=https://tiktok.com', 'https://user:pw@www.tiktok.com/x',
    'https://www.tiktok.com:8080/x', 'ftp://tiktok.com/x', 'http://127.0.0.1/', 'tiktok', '', undefined]) assert.equal(findLink(invalid), undefined, String(invalid));
});

test('short links resolve only within allowed domains', async () => {
  const route = (routes: Record<string, string>) => {
    const visited: string[] = [];
    const fetchImpl = (async (url: URL) => { visited.push(url.href); return new Response(null, { status: 302, headers: routes[url.href] ? { location: routes[url.href]! } : {} }); }) as unknown as typeof fetch;
    return { visited, fetchImpl };
  };
  const never = route({});
  assert.equal(await resolveLink('http://www.tiktok.com/@ana.b/video/123?_r=1#x', never.fetchImpl), 'https://www.tiktok.com/@ana.b/video/123');
  assert.equal(await resolveLink(REEL, never.fetchImpl), 'https://www.instagram.com/reel/Chunk8-jurw/');
  assert.equal(await resolveLink('https://instagram.com/natgeo/reels/AbC_1/', never.fetchImpl), 'https://www.instagram.com/reel/AbC_1/');
  assert.deepEqual(never.visited, [], 'direct link needs no network access');

  const shortVideo = route({ [TIKTOK]: 'https://www.tiktok.com/@ana/video/9?x=1', 'https://www.instagram.com/share/reel/Q1': '/reel/Z9/?igsh=1' });
  assert.equal(await resolveLink(TIKTOK, shortVideo.fetchImpl), 'https://www.tiktok.com/@ana/video/9');
  assert.equal(await resolveLink('https://www.instagram.com/share/reel/Q1', shortVideo.fetchImpl), 'https://www.instagram.com/reel/Z9/');

  for (const destination of ['http://127.0.0.1/a', 'http://169.254.169.254/', 'https://evil.com/@a/video/1', 'file:///etc/passwd']) {
    const escape = route({ [TIKTOK]: destination });
    await assert.rejects(resolveLink(TIKTOK, escape.fetchImpl), /does not lead to a/);
    assert.deepEqual(escape.visited, [TIKTOK], 'destination was never visited');
  }
  const redirectBack = route({ [TIKTOK]: TIKTOK });
  await assert.rejects(resolveLink(TIKTOK, redirectBack.fetchImpl), /does not lead to a/);
  assert.equal(redirectBack.visited.length, 5);
  await assert.rejects(resolveLink('https://www.tiktok.com/@a/photo/1', never.fetchImpl), /photo post/);
});

test('downloader errors explain link failures', () => {
  assert.match(explainFailure('ERROR: [TikTok] 1: Your IP address is blocked from accessing this post'), /blocked this video/);
  assert.match(explainFailure('ERROR: [Instagram] x: Instagram sent an empty media response. use --cookies'), /private, was deleted, or/);
  assert.match(explainFailure('ERROR: Unable to download webpage: The read operation timed out'), /did not respond/);
  assert.match(explainFailure('ERROR: [Instagram] x: There is no video in this post'), /has no video/);
  assert.match(explainFailure('something new'), /pipx upgrade yt-dlp/);
});

test('only transient link failures are retried', async () => {
  const count = async (messages: string[]) => {
    let calls = 0;
    const task = async () => { const m = messages[calls++]; if (m) throw new Error(m); return 'ok'; };
    return [await withRetries(task, 1).catch(() => 'error'), calls];
  };
  assert.deepEqual(await count(['Unexpected response from webpage request', 'Network is unreachable']), ['ok', 3]);
  assert.deepEqual(await count(['timed out', 'timed out', 'timed out', 'timed out']), ['error', 3]);
  assert.deepEqual(await count(['Your IP address is blocked']), ['error', 1]);
  assert.deepEqual(await count(['Unable to download webpage: HTTP Error 429']), ['error', 1]);
  assert.match(explainFailure('ERROR: [TikTok] 1: Unexpected response from webpage request'), /did not respond/);
});

test('story URLs require an ID and exclude highlights', async () => {
  const read = (path: string) => parseStory(new URL(`https://www.instagram.com${path}`));
  assert.deepEqual(read('/stories/nasa/4042000923579315781/'), { username: 'nasa', id: '4042000923579315781' });
  assert.deepEqual(read('/stories/ana.b_1/4042000923579315781'), { username: 'ana.b_1', id: '4042000923579315781' });
  assert.equal(read('/reel/Chunk8-jurw/'), undefined);
  assert.throws(() => read('/stories/nasa/'), /must end with the story ID/);
  assert.throws(() => read('/stories/nasa/abc'), /must end with the story ID/);
  assert.throws(() => read('/stories/highlights/18090946048123978/'), /Highlights/);
  assert.throws(() => read('/s/aGlnaGxpZ2h0'), /Highlights/);
  const never = (async () => { throw new Error('unexpected network access'); }) as unknown as typeof fetch;
  assert.equal(await resolveLink('https://www.instagram.com/stories/nasa/4042000923579315781?utm_source=ig&igsh=x', never), 'https://www.instagram.com/stories/nasa/4042000923579315781');
});

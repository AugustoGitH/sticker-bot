import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { storyIdFromThumbnail } from '../stories/providers/apify.ts';
import { ProviderPool } from '../stories/main.ts';

const CDN_VIDEO = 'https://scontent-lga3-3.cdninstagram.com/v/x.mp4';
const KEYS = { instagapi: 'sk_live_SECRET1', apify: 'apify_SECRET2', hikerapi: 'SECRET3' };
type Service = 'api.instagapi.com' | 'api.apify.com' | 'api.hikerapi.com';

/** Mock three providers and the CDN. Return the pool and a record of the calls. */
function makeProviderPool(root: string, responses: Partial<Record<Service, (url: URL) => Response>>, keys: Partial<typeof KEYS> = KEYS, cdnStatus = 200) {
  const keysDir = mkdtempSync(join(root, 'keys-')), stateFile = join(keysDir, 'state', 'stories.json');
  for (const [name, key] of Object.entries(keys)) writeFileSync(join(keysDir, name), `${key}\n`);
  const calls: string[] = [], notices: string[] = [];
  const fetchImpl = (async (address: string, options: RequestInit) => {
    const url = new URL(address);
    assert.equal(options.redirect, 'error');
    calls.push(url.hostname.replace(/^api\.|\.com$/g, ''));
    const sentPayload = JSON.stringify([...new Headers(options.headers)]) + String(options.body ?? '') + address;
    for (const [name, key] of Object.entries(KEYS)) assert.equal(sentPayload.includes(key), url.hostname === `api.${name}.com`, `key for ${name} in ${url.hostname}`);
    if (!url.hostname.startsWith('api.')) return new Response('video-bytes', { status: cdnStatus });
    const reply = responses[url.hostname as Service];
    if (!reply) throw new Error('offline');
    return reply(url);
  }) as unknown as typeof fetch;
  const open = (env: NodeJS.ProcessEnv = {}) => new ProviderPool({ env, keysDir, stateFile, fetchImpl, notify: t => { notices.push(t); } });
  return { open, calls, notices, stateFile };
}
const thumbnail = (id: string) => `https://a.cdninstagram.com/c.jpg?ig_cache_key=${encodeURIComponent(`${btoa(id)}.3-ccb7-5`)}`;
const json = (body: unknown, status = 200, headers = {}) => () => new Response(JSON.stringify(body), { status, headers });
const TARGET = { username: 'nasa', id: '70001' };

test('story provider keys use the environment and fall back to private files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'story-env-test-'));
  try {
    const pool = makeProviderPool(root, {
      'api.instagapi.com': json({}, 429),
      'api.apify.com': json({}, 402),
      'api.hikerapi.com': json({ pk: TARGET.id, video_url: CDN_VIDEO }),
    }, { instagapi: 'old-file-key', apify: KEYS.apify });
    await pool.open({
      INSTAGAPI_API_KEY: KEYS.instagapi,
      APIFY_API_KEY: '',
      HIKERAPI_API_KEY: KEYS.hikerapi,
    }).download(TARGET, root);
    assert.deepEqual(pool.calls, ['instagapi', 'apify', 'hikerapi', 'scontent-lga3-3.cdninstagram']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('providers rotate as quotas run out until all are exhausted', async () => {
  const root = mkdtempSync(join(tmpdir(), 'provider-pool-test-'));
  try {
    const t = makeProviderPool(root, {
      'api.instagapi.com': json({}, 429),
      'api.apify.com': json({}, 402),
      'api.hikerapi.com': url => json({ pk: new URL(url.searchParams.get('url')!).pathname.split('/')[3], video_url: CDN_VIDEO })(),
    });
    const r = t.open();
    assert.equal(r.summary(), 'InstaGapi active, Apify active, HikerAPI active');
    assert.equal(readFileSync(await r.download(TARGET, root), 'utf8'), 'video-bytes');
    assert.deepEqual(t.calls.splice(0), ['instagapi', 'apify', 'hikerapi', 'scontent-lga3-3.cdninstagram']);
    assert.equal(r.summary(), 'InstaGapi out of quota, Apify out of quota, HikerAPI active');

    await t.open().download({ ...TARGET, id: '70002' }, root);
    assert.deepEqual(t.calls.splice(0), ['hikerapi', 'scontent-lga3-3.cdninstagram'], 'exhausted providers stay on cooldown after restart');
    await t.open().download({ ...TARGET, id: '70003' }, root, Date.now() + 25 * 60 * 60_000);
    assert.deepEqual(t.calls.splice(0), ['instagapi', 'apify', 'hikerapi', 'scontent-lga3-3.cdninstagram'], 'retries the following day');

    const end = makeProviderPool(root, { 'api.instagapi.com': json({}, 429), 'api.apify.com': json({}, 402), 'api.hikerapi.com': json({}, 402) });
    for (let i = 0; i < 2; i++) await assert.rejects(end.open().download(TARGET, root), /All story providers are out of quota/);
    assert.equal(end.calls.length, 3, 'second attempt skips the provider');
    assert.equal(statSync(end.stateFile).mode & 0o077, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('one request caches all profile stories on disk until expiry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'provider-pool-test-'));
  try {
    const now = Date.now(), recent = new Date(now - 60_000).toISOString(), nearExpiry = new Date(now - 23.5 * 60 * 60_000).toISOString();
    const t = makeProviderPool(root, {
      'api.instagapi.com': url => url.pathname.endsWith('by/username')
        ? json({ items: [{ pk: '70001', video_url: CDN_VIDEO, taken_at: recent }, { pk: '70002', video_url: `${CDN_VIDEO}?oe=ffffffff`, taken_at: nearExpiry }, { pk: '70003', video_url: null, taken_at: recent }] },
          200, { 'x-quota-used': '5', 'x-quota-limit': '30' })()
        : json({}, 503)(),
    }, { instagapi: KEYS.instagapi });
    await t.open().download(TARGET, root, now);
    await t.open().download({ ...TARGET, id: '70002' }, root, now);
    await assert.rejects(t.open().download({ ...TARGET, id: '70003' }, root, now), /is a photo/);
    assert.equal(t.calls.filter(c => c === 'instagapi').length, 1, 'one request for three stories even across restarts');
    assert.deepEqual(t.notices, ['stories: InstaGapi, 5 of 30 monthly requests used']);
    await t.open().download({ ...TARGET, id: '70002' }, root, now + 60 * 60_000).catch(() => undefined);
    assert.equal(t.calls.filter(c => c === 'instagapi').length, 2, 'expired stories are removed from the cache');
    assert.equal(readFileSync(t.stateFile, 'utf8').includes('SECRET'), false);

    const outside = makeProviderPool(root, { 'api.instagapi.com': url => url.pathname.endsWith('by/username') ? json({ items: [] })() : json({ pk: '70001', video_url: CDN_VIDEO })() }, { instagapi: KEYS.instagapi });
    await outside.open().download(TARGET, root);
    assert.equal(outside.calls.filter(c => c === 'instagapi').length, 2, 'looks up the ID if missing from the list');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Apify only delivers the story matching its thumbnail ID', async () => {
  assert.equal(storyIdFromThumbnail(thumbnail('4042000923579315781')), '4042000923579315781');
  for (const bad of [undefined, 5, 'garbage', 'https://a.cdninstagram.com/c.jpg', 'https://a.cdninstagram.com/c.jpg?ig_cache_key=%%', thumbnail('abcdef')]) assert.equal(storyIdFromThumbnail(bad), undefined);
  const root = mkdtempSync(join(tmpdir(), 'provider-pool-test-'));
  const single = { apify: KEYS.apify };
  const item = (id: string, type = 'video', download_url = `${CDN_VIDEO}?story=${id}`) => ({ type, download_url, thumbnail_url: thumbnail(id) });
  try {
    const album = makeProviderPool(root, { 'api.apify.com': json([{ ok: true, type: 'album', items: [item('70009', 'image'), item('70002'), item('70001')] }]) }, single);
    await album.open().download(TARGET, root);
    assert.equal(JSON.parse(readFileSync(album.stateFile, 'utf8')).videos['70001'].url, `${CDN_VIDEO}?story=70001`);
    await album.open().download({ ...TARGET, id: '70002' }, root);
    await assert.rejects(album.open().download({ ...TARGET, id: '70009' }, root), /is a photo/);
    assert.equal(album.calls.filter(c => c === 'apify').length, 1, 'other album entries need no extra request');

    const regional = makeProviderPool(root, { 'api.apify.com': json([{ ok: true, ...item('70001', 'video', 'https://instagram.fhan5-1.fna.fbcdn.net/v/x.mp4?oh=signature') }]) }, single);
    for (let i = 0; i < 2; i++) await regional.open().download(TARGET, root);
    assert.deepEqual(regional.calls, ['apify', 'scontent.cdninstagram', 'scontent.cdninstagram'], 'regional cache is replaced with the global server');
    assert.equal(JSON.parse(readFileSync(regional.stateFile, 'utf8')).videos['70001'].url, 'https://scontent.cdninstagram.com/v/x.mp4?oh=signature');

    for (const response of [{ ok: true, ...item('70002') }, { ok: true, type: 'video', download_url: CDN_VIDEO }, { ok: true, type: 'album', items: [item('70002'), item('70003')] }, { ok: true, type: 'album', items: [] }]) {
      const t = makeProviderPool(root, { 'api.apify.com': json([response]) }, single);
      await assert.rejects(t.open().download(TARGET, root), /unavailable/);
      assert.deepEqual(t.calls, ['apify'], 'no video downloaded');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('provider rotation handles errors, keys and addresses', async () => {
  const root = mkdtempSync(join(tmpdir(), 'provider-pool-test-'));
  const apifySuccess = json([{ ok: true, type: 'video', download_url: CDN_VIDEO, thumbnail_url: thumbnail('70001') }]);
  const failure = async (expected: RegExp, ...args: [Parameters<typeof makeProviderPool>[1], Parameters<typeof makeProviderPool>[2]?, number?]) => {
    const t = makeProviderPool(root, ...args);
    await assert.rejects(t.open().download(TARGET, root), (error: Error) => expected.test(error.message) && !/SECRET/.test(error.message));
    assert.equal(t.notices.some(a => /SECRET/.test(a)), false);
    return t;
  };
  try {
    for (const broken of [json({}, 503), json({}, 401), () => new Response('<html>'), undefined]) {
      const t = makeProviderPool(root, { 'api.instagapi.com': broken, 'api.apify.com': apifySuccess });
      await t.open().download(TARGET, root);
      assert.deepEqual(t.calls.filter(c => c === 'apify'), ['apify'], 'temporary failure or invalid key advances to the next provider');
      assert.match(t.open().summary(), /InstaGapi active/, 'temporary failure does not consume quota');
    }
    const noVideo = await failure(/Story not found/, { 'api.instagapi.com': json({}, 404), 'api.apify.com': apifySuccess });
    assert.deepEqual(noVideo.calls, ['instagapi'], 'missing stories do not consume other providers’ quotas');
    await failure(/Story not found/, { 'api.hikerapi.com': json({}, 403) }, { hikerapi: KEYS.hikerapi });
    await failure(/is a photo/, { 'api.apify.com': json([{ ok: true, type: 'image', download_url: CDN_VIDEO, thumbnail_url: thumbnail('70001') }]) }, { apify: KEYS.apify });
    await failure(/expired, or the providers may be unavailable/, { 'api.apify.com': json([{ ok: false, error: 'x' }]) }, { apify: KEYS.apify });
    await failure(/was rejected/, { 'api.apify.com': json({}, 401) }, { apify: KEYS.apify });
    const none = await failure(/None are configured/, {}, {});
    assert.equal(none.calls.length, 0);
    for (const url of ['https://evil.com/x.mp4', 'http://a.cdninstagram.com/x', 'https://127.0.0.1/x', 'https://cdninstagram.com.evil.com/x', 'https://a.cdninstagram.com:8080/x', 'garbage']) {
      const t = await failure(/unavailable/, { 'api.apify.com': json([{ ok: true, type: 'video', download_url: url, thumbnail_url: thumbnail('70001') }]) }, { apify: KEYS.apify });
      assert.deepEqual(t.calls, ['apify'], 'the address was never visited');
    }
    const cdn = await failure(/Could not download the story video/, { 'api.apify.com': apifySuccess }, { apify: KEYS.apify }, 403);
    await assert.rejects(cdn.open().download(TARGET, root));
    assert.equal(cdn.calls.filter(c => c === 'apify').length, 2, 'expired URL is requested again');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('legacy story cache retains provider cooldowns and video expiry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'story-cache-test-'));
  try {
    const pool = makeProviderPool(root, {});
    const now = Date.now();
    mkdirSync(dirname(pool.stateFile), { recursive: true });
    writeFileSync(pool.stateFile, JSON.stringify({
      descansos: { InstaGapi: now + 1000 },
      videos: { [TARGET.id]: { url: CDN_VIDEO, ate: now + 1000 } },
    }));
    const restored = pool.open();
    assert.match(restored.summary(now), /InstaGapi out of quota/);
    await restored.download(TARGET, root, now);
    assert.deepEqual(pool.calls, ['scontent-lga3-3.cdninstagram']);
    assert.match(restored.summary(now + 1000), /InstaGapi active/);
    await assert.rejects(restored.download(TARGET, root, now + 1000), /providers may be unavailable/);
    assert.ok(pool.calls.includes('instagapi'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

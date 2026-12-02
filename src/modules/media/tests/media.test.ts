import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ClipRequiredError, convertPhoto, convertVideo, parseOptions } from '../index.ts';
import { selectClip } from '../utils/index.ts';
import { LIMITS } from '../constants.ts';
import { measureAnimation } from '../webp/index.ts';
import { readPackMetadata } from '../webp/utils/readPackMetadata.ts';

test('options accept mute, full and a clip range', () => {
  assert.deepEqual(parseOptions(['MUTE', 'full', '0:12-0:18']), { muted: true, fullFrame: true, clip: { start: 12, end: 18 } });
  assert.deepEqual(parseOptions(['1:05']), { muted: false, fullFrame: false, clip: { start: 65 } });
  assert.throws(() => parseOptions(['9-3']), /after its start/);
  for (const old of ['rotate', 'silent', 'uncropped']) assert.throws(() => parseOptions([old]), /Unknown option/);
});

test('clip selection requires an explicit choice for long videos', () => {
  const t = (words: string[], duration?: number) => selectClip(parseOptions(words), duration);
  assert.deepEqual(t([], 7.5), { start: 0, seconds: 7.5 });
  assert.deepEqual(t([], 10), { start: 0, seconds: 9.9 });
  assert.throws(() => t([], 34), /This video is 0:34 long\. Stickers support up to 10 s/);
  assert.deepEqual(t(['0:12-0:20'], 34), { start: 12, seconds: 8 });
  assert.deepEqual(t(['0:12'], 34), { start: 12, seconds: 9.9 });
  assert.deepEqual(t(['0:30'], 34), { start: 30, seconds: 4 });
  assert.deepEqual(t(['0:30-0:50'], 34), { start: 30, seconds: 4 }, 'until the video ends');
  assert.throws(() => t(['0:05-0:25'], 34), /This clip is 0:20/);
  assert.throws(() => t(['1:00'], 34), ClipRequiredError);
});

const missingFfmpeg = spawnSync('ffmpeg', ['-version']).error ? 'FFmpeg is not installed' : false;

test('conversion handles sound, muting, missing audio, full frame and clips', { skip: missingFfmpeg, timeout: 180_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'conversion-test-'));
  try {
    const video = join(root, 'video.mp4'), noAudio = join(root, 'no-audio.mp4'), silent = join(root, 'silent.mp4');
    const save = (data: Buffer, name: string) => { const file = join(root, name); writeFileSync(file, data); return file; };
    /** Check the size and duration limits for the sticker and its audio. */
    const checkLimits = ({ webp, audio }: { webp: Buffer; audio?: Buffer }) => {
      const { frames, ms } = measureAnimation(webp);
      assert.ok(frames > 2 && ms <= LIMITS.ms && webp.length + (audio?.length ?? 0) <= LIMITS.bytes, `${frames} frames, ${ms} ms, ${webp.length} visual bytes, ${audio?.length ?? 0} audio bytes`);
      assert.equal(webp.readUInt32LE(4) + 8, webp.length);
      assert.equal(readPackMetadata(webp)?.['sticker-pack-name'], 'Sticker Bot');
      if (!audio) return;
      const duration = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', save(audio, 'audio.ogg')]));
      assert.ok(duration <= LIMITS.ms / 1000 && Math.abs(duration * 1000 - ms) < 150, `audio ${duration} s, image ${ms} ms`);
    };
    const generateVideo = (args: string[]) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args]);
    const image = ['-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=30:duration=14'];
    generateVideo([...image, '-f', 'lavfi', '-i', 'sine=frequency=440:duration=14', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video]);
    generateVideo([...image, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', noAudio]);
    generateVideo([...image, '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', silent]);

    await assert.rejects(convertVideo(video, parseOptions([])), ClipRequiredError);
    const normal = await convertVideo(video, parseOptions(['0:00-0:10']));
    assert.ok(normal.audio && normal.audio.toString('ascii', 0, 4) === 'OggS');
    checkLimits(normal);
    assert.ok(normal.seconds > 9.5);
    checkLimits(await convertVideo(video, parseOptions(['0:03'])));
    await assert.rejects(convertVideo(video, parseOptions(['0:01-0:13'])), ClipRequiredError);

    const muted = await convertVideo(video, parseOptions(['mute', 'full', '0-10']));
    assert.equal(muted.audio, undefined);
    checkLimits(muted);

    assert.match((await convertVideo(noAudio, parseOptions(['0-2']))).warning!, /has no audio/);
    assert.match((await convertVideo(silent, parseOptions(['0-2']))).warning!, /silent/);
    assert.equal((await convertVideo(video, parseOptions(['2-5']))).seconds, 3);
    await assert.rejects(convertVideo(video, parseOptions(['0:50'])), /after the end/);

    // At the old visual-only budget this eight-second fixture exceeded 500 KB with audio.
    const story = join(root, 'story.mp4');
    generateVideo(['-f', 'lavfi', '-i', 'testsrc2=size=512x512:rate=15', '-f', 'lavfi', '-i', 'sine=frequency=440',
      '-t', '8', '-c:v', 'libx264', '-threads', '2', '-c:a', 'aac', story]);
    const shortSticker = await convertVideo(story, parseOptions([]));
    assert.ok(shortSticker.audio);
    assert.equal(shortSticker.seconds, 8);
    checkLimits(shortSticker);

    const photo = join(root, 'photo.png'), gif = join(root, 'animated.gif');
    generateVideo(['-f', 'lavfi', '-i', 'testsrc2=size=900x400', '-frames:v', '1', photo]);
    generateVideo(['-f', 'lavfi', '-i', 'testsrc2=size=300x300:rate=10:duration=2', gif]);
    for (const words of [[], ['full']]) {
      const staticSticker = await convertPhoto(photo, parseOptions(words));
      assert.ok(!staticSticker.animated && staticSticker.webp.length <= 100_000 && measureAnimation(staticSticker.webp).frames === 0);
      assert.equal(readPackMetadata(staticSticker.webp)?.['sticker-pack-name'], 'Sticker Bot');
      assert.match(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', save(staticSticker.webp, 'photo.webp')]).toString(), /512,512/);
    }
    const gifSticker = await convertVideo(gif, parseOptions([]));
    assert.ok(gifSticker.animated && !gifSticker.audio && measureAnimation(gifSticker.webp).frames > 2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

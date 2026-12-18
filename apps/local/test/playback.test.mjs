// Vaqt belgisi va audio: vaqtni tushunish, qism + siljish, Range (206), prezentatsiyadagi havolalar,
// eshitish sahifasi va brauzer yozgan webm'ni izlanadigan qilish (ffmpeg bo'lsa).
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseClock, clockLabel, locate, parseRange, playableSegments } from '../lib/playback.mjs';
import { renderPresentation, linkTimes } from '../lib/presentation.mjs';
import { remuxSeekable } from '../lib/media.mjs';
import { DEMO_ANALYSIS } from '../lib/demo.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '..', 'server.mjs');
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'suhbat-play-'));
const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

test('vaqt belgisi soniyaga aylanadi', () => {
  assert.equal(parseClock('06:12'), 372);
  assert.equal(parseClock('00:06:12'), 372);
  assert.equal(parseClock('1:02:03'), 3723);
  assert.equal(parseClock(' 75:30 '), 4530); // 75 daqiqa — soatsiz yozilgan
  for (const bad of ['', null, '6:7', '06:72', '1:65:00', 'soat 6', '12'])
    assert.equal(parseClock(bad), null, String(bad));
  assert.equal(clockLabel(372), '6:12');
  assert.equal(clockLabel(3723), '1:02:03');
});

test('global vaqt to‘g‘ri qism va siljishga tushadi', () => {
  const segs = [
    { index: 1, file: 'seg-001.webm', startMs: 0, durationMs: 60_000 },
    { index: 2, file: 'seg-002.webm', startMs: 90_000, durationMs: 120_000 },
    { index: 3, file: 'seg-003.webm', startMs: 210_000, durationMs: null },
  ];
  assert.deepEqual(locate(segs, 30), { segment: segs[0], offset: 30 });
  assert.deepEqual(locate(segs, 75), { segment: segs[1], offset: 0 }); // tanaffus — keyingisi boshi
  assert.deepEqual(locate(segs, 100), { segment: segs[1], offset: 10 });
  assert.deepEqual(locate(segs, 5000), { segment: segs[2], offset: 4790 }); // davomiylik noma'lum
  assert.equal(locate([], 10), null);
  const meeting = {
    segments: [
      { index: 2, file: 'seg-002.webm', startMs: 90_000, bytes: 10 },
      { index: 1, file: 'seg-001.webm', startMs: 0, bytes: 10 },
      { index: 3, file: 'seg-003.webm', startMs: 200_000, bytes: 0 }, // bo'sh qism
    ],
  };
  assert.deepEqual(
    playableSegments(meeting).map((s) => s.index),
    [1, 2],
  );
});

test('Range sarlavhasi', () => {
  assert.equal(parseRange(undefined, 100), null);
  assert.deepEqual(parseRange('bytes=0-', 100), { start: 0, end: 99 });
  assert.deepEqual(parseRange('bytes=10-19', 100), { start: 10, end: 19 });
  assert.deepEqual(parseRange('bytes=90-500', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 });
  for (const bad of ['bytes=100-', 'bytes=20-10', 'bytes=-', 'items=0-1', 'bytes=0-1,5-6'])
    assert.equal(parseRange(bad, 100), 'invalid', bad);
});

test('prezentatsiyada vaqtlar yozuvga havola bo‘ladi (faqat playHref berilganda)', () => {
  const meeting = { id: '2026-12-17_10-00_a1b2c3', createdAt: '2026-12-17T05:00:00Z' };
  const plain = renderPresentation(DEMO_ANALYSIS, meeting);
  assert.match(plain, /data-t="\d+"/);
  assert.doesNotMatch(plain, /\/play\?t=/);
  const linked = renderPresentation(DEMO_ANALYSIS, meeting, { playHref: `/m/${meeting.id}/play` });
  assert.match(
    linked,
    /<a class="(time|ts) play" href="\/m\/2026-12-17_10-00_a1b2c3\/play\?t=\d+"/,
  );
  assert.doesNotMatch(linked, /<(span|i) class="(time|ts)" data-t=/); // hammasi havolaga aylandi
  // Faqat bizning belgilar o'zgaradi: matn ichidagi o'xshash satr tegilmaydi
  const html =
    '<b>&lt;span class="time" data-t="5"&gt;</b><span class="time" data-t="7">00:00:07</span>';
  const out = linkTimes(html, '/m/x/play');
  assert.ok(out.startsWith('<b>&lt;span class="time" data-t="5"&gt;</b>'));
  assert.match(out, /href="\/m\/x\/play\?t=7"/);
});

test(
  'brauzer yozgan webm izlanadigan qilinadi',
  { skip: !hasFfmpeg && 'ffmpeg yo‘q' },
  async () => {
    const dir = tmpDir();
    const src = path.join(dir, 'in.webm');
    // MediaRecorder kabi: oqim sifatida yoziladi (cues yo'q)
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=3',
      '-c:a',
      'libopus',
      '-live',
      '1',
      '-f',
      'webm',
      src,
    ]);
    const dst = path.join(dir, 'out.webm');
    assert.equal(await remuxSeekable(src, dst), true);
    const probe = execFileSync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=nw=1:nk=1',
      dst,
    ]);
    assert.ok(Math.abs(Number(String(probe)) - 3) < 0.3);
    // Buzilgan fayl — false, asl fayl ishlatiladi
    fs.writeFileSync(path.join(dir, 'bad.webm'), Buffer.alloc(100, 1));
    assert.equal(await remuxSeekable(path.join(dir, 'bad.webm'), path.join(dir, 'x.webm')), false);
    assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.tmp')));
    fs.rmSync(dir, { recursive: true, force: true });
  },
);

// ---------------------------------------------------------------- Server
function startServer(env, port) {
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, SUHBAT_NO_OPEN: '1', SUHBAT_PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const ready = new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => String(d).includes('ishga tushdi') && resolve());
    child.on('exit', (code) => reject(new Error(`server chiqib ketdi: ${code}`)));
  });
  return { child, ready };
}

describe('server: yozuvni joyidan eshitish', () => {
  const PORT = 4831;
  const BASE = `http://127.0.0.1:${PORT}`;
  const ORIGIN = { Origin: BASE };
  let child;
  let dataDir;
  before(async () => {
    dataDir = tmpDir();
    const s = startServer({ SUHBAT_DEMO: '1', SUHBAT_DATA_DIR: dataDir }, PORT);
    child = s.child;
    await s.ready;
  });
  after(async () => {
    await new Promise((resolve) => {
      child.removeAllListeners('exit');
      child.on('exit', resolve);
      child.kill();
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  test('audio ro‘yxati, Range, prezentatsiya havolalari, eshitish sahifasi', async () => {
    const { meeting } = await (
      await fetch(`${BASE}/api/meetings`, {
        method: 'POST',
        headers: { ...ORIGIN, 'Content-Type': 'application/json' },
        body: '{}',
      })
    ).json();
    const id = meeting.id;
    let audio;
    if (hasFfmpeg) {
      const f = path.join(dataDir, 'rec.webm');
      execFileSync('ffmpeg', [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=duration=4',
        '-c:a',
        'libopus',
        '-live',
        '1',
        '-f',
        'webm',
        f,
      ]);
      audio = fs.readFileSync(f);
    } else audio = Buffer.alloc(4000, 1);
    await fetch(`${BASE}/api/meetings/${id}/chunk?seg=1&seq=0&startMs=0&t=4000`, {
      method: 'POST',
      headers: { ...ORIGIN, 'Content-Type': 'audio/webm' },
      body: audio,
    });
    await fetch(`${BASE}/api/meetings/${id}/finish`, {
      method: 'POST',
      headers: { ...ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ durationMs: 4000 }),
    });
    for (let i = 0; i < 100; i++) {
      const m = (await (await fetch(`${BASE}/api/meetings/${id}`)).json()).meeting;
      if (m.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const info = await (await fetch(`${BASE}/api/meetings/${id}/audio`)).json();
    assert.equal(info.segments.length, 1);
    assert.equal(info.segments[0].startMs, 0);
    assert.equal(info.hasTranscript, true);
    const url = BASE + info.segments[0].url;

    const full = await fetch(url);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('accept-ranges'), 'bytes');
    const size = (await full.arrayBuffer()).byteLength;
    assert.ok(size > 0);
    const part = await fetch(url, { headers: { Range: 'bytes=0-99' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), `bytes 0-99/${size}`);
    assert.equal((await part.arrayBuffer()).byteLength, 100);
    assert.equal((await fetch(url, { headers: { Range: `bytes=${size}-` } })).status, 416);
    if (hasFfmpeg) {
      // Eshitish uchun izlanadigan nusxa yasalgan; yuklab olishda esa asl fayl
      assert.ok(
        fs.existsSync(path.join(dataDir, 'suhbatlar', id, 'audio', '.play', 'seg-001.webm')),
      );
      const dl = await fetch(`${url}?download=1`);
      assert.equal(Buffer.compare(Buffer.from(await dl.arrayBuffer()), audio), 0);
    }

    const pres = await (await fetch(`${BASE}/m/${id}/presentation.html?full=1`)).text();
    assert.match(pres, new RegExp(`href="/m/${id}/play\\?t=\\d+"`));

    const page = await fetch(`${BASE}/m/${id}/play`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /media-src 'self'/);
    assert.match(await page.text(), /\/play\.js/);
    assert.equal((await fetch(`${BASE}/m/2026-01-01_00-00_000000/play`)).status, 404);
    assert.equal((await fetch(`${BASE}/m/${id}/audio/../../users.json`)).status, 404);
  });
});

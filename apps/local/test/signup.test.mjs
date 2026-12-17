// Mijozlar o'zi ro'yxatdan o'tishi, bepul limit, holat tekshiruvi, xavfsizlik sarlavhalari va parchalar poygasi.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '..', 'server.mjs');
const PORT = 4799;
const PUBLIC = 'https://suhbat.example.test';
const PASSWORD = 'juda-maxfiy-parol-123';
let child;
let dataDir;

function req(pathname, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        path: pathname,
        method,
        headers: { Host: 'suhbat.example.test', ...headers },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      },
    );
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}
const post = (pathname, json, headers = {}) =>
  req(pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: PUBLIC, ...headers },
    body: JSON.stringify(json),
  });
const session = (res) => res.headers['set-cookie'][0].split(';')[0];
const json = (res) => JSON.parse(res.body);

let ipSeq = 0;
const freshIp = () => ({ 'X-Forwarded-For': `198.51.100.${++ipSeq}` });

async function signup(username, extra = {}) {
  const res = await post(
    '/api/signup',
    { username, name: 'Mijoz', company: 'Mijoz MChJ', password: 'mijoz-paroli-1', ...extra },
    freshIp(),
  );
  return res;
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'suhbat-signup-'));
  child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      SUHBAT_NO_OPEN: '1',
      SUHBAT_DEMO: '1',
      SUHBAT_DATA_DIR: dataDir,
      SUHBAT_PUBLIC_URL: PUBLIC,
      SUHBAT_PASSWORD: PASSWORD,
      SUHBAT_PORT: String(PORT),
      SUHBAT_HOST: '127.0.0.1',
      SUHBAT_TRUST_PROXY: '1',
      SUHBAT_SIGNUP: '1',
      SUHBAT_FREE_MEETINGS: '2',
      SUHBAT_CONTACT: '@suhbat_support',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
      if (out.includes('ishga tushdi')) resolve();
    });
    child.stderr.on('data', (d) => (out += d));
    child.on('exit', (code) => reject(new Error(`server chiqdi (${code}): ${out}`)));
  });
});
after(() => {
  child.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('holat tekshiruvi (/healthz) va xavfsizlik sarlavhalari', async () => {
  const h = await req('/healthz', { headers: { Host: 'ichki-nom:4780' } });
  assert.equal(h.status, 200);
  assert.deepEqual(json(h), { ok: true });
  const login = await req('/');
  assert.match(login.headers['content-security-policy'], /script-src 'self'|default-src 'self'/);
  assert.doesNotMatch(login.body, /<script>/, 'kirish sahifasida ichki skript qolmasin (CSP)');
  assert.match(login.headers['permissions-policy'], /microphone=\(self\)/);
  assert.equal((await req('/login.js')).status, 200);
});

test('ro‘yxatdan o‘tish: ma’lumot, yangi hisob, bepul limit ko‘rinadi', async () => {
  const info = json(await req('/api/signup-info'));
  assert.deepEqual(info, { signup: true, freeMeetings: 2 });
  assert.equal((await signup('ab')).status, 400, 'juda qisqa login');
  assert.equal((await signup('mijoz1', { company: '' })).status, 400, 'kompaniya shart');
  assert.equal((await signup('admin')).status, 409, 'administrator logini band');

  const res = await signup('mijoz1');
  assert.equal(res.status, 200, res.body);
  const cookie = session(res);
  const { settings } = json(await req('/api/state', { headers: { Cookie: cookie } }));
  assert.equal(settings.me.username, 'mijoz1');
  assert.equal(settings.me.admin, false);
  assert.equal(settings.me.company, 'Mijoz MChJ');
  assert.equal(settings.me.quota, 2);
  assert.equal(settings.me.used, 0);
  assert.equal(settings.me.maxMinutes, 60);
  assert.equal(settings.contact, '@suhbat_support');
  assert.equal(settings.hasAnthropic, undefined, 'mijozga kalitlar holati ko‘rsatilmaydi');
  assert.equal((await signup('mijoz1')).status, 409, 'login band');
});

test('ro‘yxatdan o‘tish soatiga 5 marta; X-Forwarded-For boshini soxtalash yordam bermaydi', async () => {
  const ip = '203.0.113.50';
  for (let i = 0; i < 5; i++) {
    const r = await post(
      '/api/signup',
      { username: `spam${i}`, name: 'x', company: 'x', password: 'qisqa' },
      { 'X-Forwarded-For': `10.0.0.${i}, ${ip}` },
    );
    assert.equal(r.status, 400); // parol qisqa — lekin urinish hisoblanadi
  }
  const blocked = await post(
    '/api/signup',
    { username: 'spam9', name: 'x', company: 'x', password: 'yetarli-parol-1' },
    { 'X-Forwarded-For': `10.9.9.9, ${ip}` },
  );
  assert.equal(blocked.status, 429);
});

test('bepul limit: 2 ta suhbatdan keyin yangi suhbat boshlanmaydi (402)', async () => {
  const cookie = session(await signup('mijoz2'));
  const auth = { Cookie: cookie };
  for (let i = 0; i < 2; i++) {
    const created = await post('/api/meetings', {}, auth);
    assert.equal(created.status, 200, created.body);
    const { meeting } = json(created);
    const finished = await post(`/api/meetings/${meeting.id}/finish`, { durationMs: 90_000 }, auth);
    assert.equal(finished.status, 200, finished.body);
  }
  const third = await post('/api/meetings', {}, auth);
  assert.equal(third.status, 402);
  assert.match(json(third).error, /@suhbat_support/);
  const { settings } = json(await req('/api/state', { headers: auth }));
  assert.equal(settings.me.used, 2);

  // Administrator limitni oshiradi — mijoz davom etadi.
  const admin = session(await post('/api/login', { password: PASSWORD }, freshIp()));
  const users = json(await req('/api/users', { headers: { Cookie: admin } })).users;
  const m2 = users.find((u) => u.username === 'mijoz2');
  assert.equal(m2.used, 2);
  assert.equal(m2.minutesUsed, 4); // 2 × 1,5 daqiqa → har biri 2 daqiqa
  const raised = await post('/api/users/mijoz2/quota', { quota: 5 }, { Cookie: admin });
  assert.equal(raised.status, 200, raised.body);
  assert.equal((await post('/api/meetings', {}, auth)).status, 200);
  assert.equal(
    (await post('/api/users/mijoz2/quota', { quota: -1 }, { Cookie: admin })).status,
    400,
  );
});

test('ochiq (hali tugatilmagan) suhbatlar ham limitga kiradi', async () => {
  const auth = { Cookie: session(await signup('mijoz3')) };
  assert.equal((await post('/api/meetings', {}, auth)).status, 200);
  assert.equal((await post('/api/meetings', {}, auth)).status, 200);
  assert.equal((await post('/api/meetings', {}, auth)).status, 402);
});

test('mijoz o‘z profilini o‘zgartiradi, lekin kalitlar va xodimlarga tegolmaydi', async () => {
  const auth = { Cookie: session(await signup('mijoz4')) };
  const r = await post('/api/me', { company: 'Yangi Kompaniya', team: 'Ali (sotuv)' }, auth);
  assert.equal(r.status, 200, r.body);
  assert.equal(json(r).settings.me.company, 'Yangi Kompaniya');
  assert.equal(json(r).settings.me.team, 'Ali (sotuv)');
  assert.equal((await post('/api/settings', { companyName: 'x' }, auth)).status, 403);
  assert.equal((await req('/api/users', { headers: auth })).status, 403);
});

test('bir xil parcha bir vaqtda ikki marta kelsa, audio ikki marta yozilmaydi', async () => {
  const admin = { Cookie: session(await post('/api/login', { password: PASSWORD }, freshIp())) };
  const { meeting } = json(await post('/api/meetings', {}, admin));
  const audio = Buffer.alloc(4096, 7);
  const send = () =>
    req(`/api/meetings/${meeting.id}/chunk?seg=1&seq=0&startMs=0&t=5000`, {
      method: 'POST',
      headers: { ...admin, Origin: PUBLIC, 'Content-Type': 'audio/webm' },
      body: audio,
    });
  const results = await Promise.all([send(), send(), send()]);
  for (const r of results) assert.equal(r.status, 200, r.body);
  const file = path.join(dataDir, 'suhbatlar', meeting.id, 'audio', 'seg-001.webm');
  assert.equal(fs.statSync(file).size, audio.length);
});

test('bir vaqtda kelgan so‘rovlar: bitta login ikki marta ochilmaydi, oxirgi bepul suhbat ikki marta berilmaydi', async () => {
  const same = await Promise.all([signup('egizak'), signup('egizak'), signup('egizak')]);
  assert.deepEqual(same.map((r) => r.status).sort(), [200, 409, 409]);

  const auth = { Cookie: session(await signup('mijoz5')) };
  const many = await Promise.all([1, 2, 3, 4].map(() => post('/api/meetings', {}, auth)));
  assert.deepEqual(
    many.map((r) => r.status).sort(),
    [200, 200, 402, 402],
    'ikki bepul suhbatdan ortig‘i ochilmasin',
  );
});

// Haqiqiy WAV: 1000 bayt/soniya (8 bit, mono, 1 kHz) — ffprobe davomiylikni aniq o'lchaydi.
function wav(seconds) {
  const data = seconds * 1000;
  const b = Buffer.alloc(44 + data, 128);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + data, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); // PCM
  b.writeUInt16LE(1, 22); // mono
  b.writeUInt32LE(1000, 24); // sample rate
  b.writeUInt32LE(1000, 28); // byte rate
  b.writeUInt16LE(1, 32);
  b.writeUInt16LE(8, 34);
  b.write('data', 36);
  b.writeUInt32LE(data, 40);
  return b;
}

test('yuklangan fayl davomiyligini server o‘zi o‘lchaydi (brauzer aytganiga ishonmaydi)', async () => {
  const auth = { Cookie: session(await signup('mijoz6')) };
  const upload = (body, q) =>
    req(`/api/upload?name=suhbat.wav${q}`, {
      method: 'POST',
      headers: { ...auth, Origin: PUBLIC, 'Content-Type': 'application/octet-stream' },
      body,
    });
  assert.equal(
    (await upload(Buffer.alloc(1024, 1), '')).status,
    400,
    'audio emas, davomiylik noma’lum',
  );
  assert.equal((await upload(wav(10), `&durationMs=${61 * 60_000}`)).status, 413, 'tez rad etish');
  // 62 daqiqalik fayl, lekin brauzer «0» yoki «1 daqiqa» deydi — server baribir rad etadi.
  assert.equal((await upload(wav(62 * 60), '&durationMs=0')).status, 413);
  assert.equal((await upload(wav(62 * 60), '&durationMs=60000')).status, 413);
  const ok = await upload(wav(90), '&durationMs=1000');
  assert.equal(ok.status, 200, ok.body);
  assert.equal(json(ok).meeting.durationMs, 90_000, 'daqiqa hisobi o‘lchangan davomiylik bo‘yicha');
});

// Server rejimi (Hetzner kabi): parol bilan kirish, begona domen/manzillardan himoya, xavfsiz ishga tushish.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '..', 'server.mjs');
const PORT = 4794;
const PUBLIC = 'https://suhbat.example.test';
const PASSWORD = 'juda-maxfiy-parol-123';
let child;
let dataDir;

function run(env, { waitFor = 'ishga tushdi' } = {}) {
  const proc = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      SUHBAT_NO_OPEN: '1',
      SUHBAT_DEMO: '1',
      SUHBAT_DATA_DIR: dataDir,
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  return new Promise((resolve) => {
    const done = (code) => resolve({ proc, out, code });
    proc.stdout.on('data', (d) => {
      out += d;
      if (waitFor && out.includes(waitFor)) done(null);
    });
    proc.stderr.on('data', (d) => (out += d));
    proc.on('exit', (code) => done(code));
  });
}

/** Caddy proksi orqali kelgandek so'rov: Host = ommaviy domen. */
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

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'suhbat-srv-'));
  const r = await run({
    SUHBAT_PUBLIC_URL: PUBLIC,
    SUHBAT_PASSWORD: PASSWORD,
    SUHBAT_PORT: String(PORT),
    SUHBAT_HOST: '127.0.0.1',
    SUHBAT_TRUST_PROXY: '1',
  });
  assert.equal(r.code, null, r.out);
  child = r.proc;
});
after(() => {
  child.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('parolsiz yoki qisqa parol bilan server rejimi ishga tushmaydi', async () => {
  const a = await run({ SUHBAT_PUBLIC_URL: PUBLIC, SUHBAT_PORT: '4795' }, { waitFor: null });
  assert.equal(a.code, 1);
  assert.match(a.out, /SUHBAT_PASSWORD/);
  const b = await run({ SUHBAT_HOST: '0.0.0.0', SUHBAT_PORT: '4796' }, { waitFor: null });
  assert.equal(b.code, 1, 'parolsiz tashqi tarmoqqa ochilmasligi kerak');
});

test('kirmagan foydalanuvchi: kirish sahifasi, API 401, fayllar yopiq', async () => {
  const home = await req('/');
  assert.equal(home.status, 200);
  assert.match(home.body, /id="login"/);
  assert.equal(home.headers['strict-transport-security'], 'max-age=31536000');
  assert.equal((await req('/api/state')).status, 401);
  assert.equal((await req('/app.js')).status, 302);
  assert.equal((await req('/namuna')).status, 302);
  assert.equal((await req('/style.css')).status, 200);
  assert.equal((await req('/fonts/outfit-latin-wght-normal.woff2')).status, 200);
  assert.equal((await post('/api/meetings', {})).status, 401);
});

test('noto‘g‘ri parol rad etiladi, ko‘p urinishdan keyin bloklanadi', async () => {
  const ip = { 'X-Forwarded-For': '203.0.113.7' };
  for (let i = 0; i < 10; i++)
    assert.equal((await post('/api/login', { password: 'xato' }, ip)).status, 401);
  assert.equal((await post('/api/login', { password: PASSWORD }, ip)).status, 429);
  // boshqa IP bloklanmagan
  assert.equal(
    (await post('/api/login', { password: PASSWORD }, { 'X-Forwarded-For': '203.0.113.8' })).status,
    200,
  );
});

test('to‘g‘ri parol: xavfsiz cookie, keyin hamma narsa ishlaydi; chiqish', async () => {
  const login = await post(
    '/api/login',
    { password: PASSWORD },
    { 'X-Forwarded-For': '198.51.100.1' },
  );
  assert.equal(login.status, 200);
  const cookie = login.headers['set-cookie'][0];
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
  const session = cookie.split(';')[0];

  const state = await req('/api/state', { headers: { Cookie: session } });
  assert.equal(state.status, 200);
  assert.equal(JSON.parse(state.body).settings.serverMode, true);
  const app = await req('/', { headers: { Cookie: session } });
  assert.match(app.body, /btn-start/);
  const created = await post('/api/meetings', {}, { Cookie: session });
  assert.equal(created.status, 200);

  // soxtalashtirilgan cookie ishlamaydi
  const forged = session.replace(/\.[^.]+$/, '.AAAA');
  assert.equal((await req('/api/state', { headers: { Cookie: forged } })).status, 401);
  // begona sayt nomidan so'rov (CSRF) — cookie bo'lsa ham rad etiladi
  assert.equal(
    (await post('/api/meetings', {}, { Cookie: session, Origin: 'https://evil.test' })).status,
    403,
  );
  // begona domen orqali kirish (Host) — rad etiladi
  assert.equal(
    (await req('/api/state', { headers: { Cookie: session, Host: 'evil.test' } })).status,
    403,
  );

  const out = await post('/api/logout', {}, { Cookie: session });
  assert.match(out.headers['set-cookie'][0], /Max-Age=0/);
});

const get = (pathname, cookie) => req(pathname, { headers: cookie ? { Cookie: cookie } : {} });
const del = (pathname, cookie) =>
  req(pathname, { method: 'DELETE', headers: { Cookie: cookie, Origin: PUBLIC } });
const sessionOf = (res) => res.headers['set-cookie'][0].split(';')[0];
let ipCounter = 50;
const loginAs = (username, password) =>
  post('/api/login', { username, password }, { 'X-Forwarded-For': `198.51.100.${ipCounter++}` });

test('xodimlar: administrator qo‘shadi, har kim faqat o‘z suhbatlarini ko‘radi', async () => {
  const admin = sessionOf(await loginAs('', PASSWORD));
  const adminMeeting = JSON.parse(
    (await post('/api/meetings', {}, { Cookie: admin })).body,
  ).meeting;

  // parol va login talablari
  const add = (body) => post('/api/users', body, { Cookie: admin });
  assert.equal(
    (await add({ username: 'dilnoza', name: 'Dilnoza', password: 'qisqa' })).status,
    400,
  );
  assert.equal((await add({ username: 'Ad', name: 'X', password: 'uzun-parol-1' })).status, 400);
  assert.equal((await add({ username: 'admin', name: 'X', password: 'uzun-parol-1' })).status, 409);
  const ok = await add({ username: 'Dilnoza', name: 'Dilnoza A.', password: 'uzun-parol-1' });
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.body).user.username, 'dilnoza');
  assert.equal(
    (await add({ username: 'dilnoza', name: 'Y', password: 'uzun-parol-2' })).status,
    409,
  );
  const list = JSON.parse((await get('/api/users', admin)).body).users;
  assert.deepEqual(
    list.map((u) => u.username),
    ['dilnoza'],
  );
  assert.ok(!JSON.stringify(list).includes('hash')); // parol xeshi tashqariga chiqmaydi
  const stored = fs.readFileSync(path.join(dataDir, 'foydalanuvchilar.json'), 'utf8');
  assert.ok(!stored.includes('uzun-parol-1')); // parol ochiq saqlanmaydi

  // noto'g'ri parol / mavjud bo'lmagan login
  assert.equal((await loginAs('dilnoza', 'boshqa-parol-1')).status, 401);
  assert.equal((await loginAs('yoq-odam', 'uzun-parol-1')).status, 401);

  // xodim kiradi
  const staff = sessionOf(await loginAs('dilnoza', 'uzun-parol-1'));
  const me = JSON.parse((await get('/api/state', staff)).body);
  assert.equal(me.settings.me.admin, false);
  assert.equal(me.settings.me.username, 'dilnoza');
  assert.equal(me.meetings.length, 0); // administratorning suhbatlari ko'rinmaydi

  const mine = JSON.parse((await post('/api/meetings', {}, { Cookie: staff })).body).meeting;
  assert.equal(mine.owner, 'dilnoza');
  const staffList = JSON.parse((await get('/api/state', staff)).body).meetings;
  assert.deepEqual(
    staffList.map((m) => m.id),
    [mine.id],
  );
  // administrator hammasini ko'radi
  const adminList = JSON.parse((await get('/api/state', admin)).body).meetings;
  assert.ok(adminList.some((m) => m.id === mine.id));
  assert.ok(adminList.some((m) => m.id === adminMeeting.id));

  // begona suhbatga hech qanday yo'l bilan kirib bo'lmaydi
  assert.equal((await get(`/api/meetings/${adminMeeting.id}`, staff)).status, 404);
  assert.equal((await del(`/api/meetings/${adminMeeting.id}`, staff)).status, 404);
  assert.equal(
    (await post(`/api/meetings/${adminMeeting.id}/retry`, {}, { Cookie: staff })).status,
    404,
  );
  assert.equal((await get(`/m/${adminMeeting.id}/transcript.txt`, staff)).status, 404);
  assert.equal((await get(`/api/meetings/${mine.id}`, staff)).status, 200);

  // administratorga xos amallar xodimga yopiq
  assert.equal((await post('/api/settings', { companyName: 'X' }, { Cookie: staff })).status, 403);
  assert.equal((await post('/api/check', {}, { Cookie: staff })).status, 403);
  assert.equal((await get('/api/users', staff)).status, 403);
  assert.equal(
    (await post('/api/users', { username: 'yangi', password: 'uzun-parol-3' }, { Cookie: staff }))
      .status,
    403,
  );

  // parol almashsa, eski sessiya ishlamay qoladi
  assert.equal(
    (await post('/api/users/dilnoza/password', { password: 'yangi-parol-77' }, { Cookie: admin }))
      .status,
    200,
  );
  assert.equal((await get('/api/state', staff)).status, 401);
  const staff2 = sessionOf(await loginAs('dilnoza', 'yangi-parol-77'));
  assert.equal((await get('/api/state', staff2)).status, 200);

  // xodim o'chirilsa, sessiyasi ham to'xtaydi; suhbatlari administratorda qoladi
  assert.equal((await del('/api/users/dilnoza', admin)).status, 200);
  assert.equal((await get('/api/state', staff2)).status, 401);
  assert.equal((await loginAs('dilnoza', 'yangi-parol-77')).status, 401);
  assert.ok(
    JSON.parse((await get('/api/state', admin)).body).meetings.some((m) => m.id === mine.id),
  );
});

test('eski (faqat parolli) administrator cookie’si yangilashdan keyin ham ishlaydi', async () => {
  const secret = fs.readFileSync(path.join(dataDir, '.session-secret'), 'utf8').trim();
  const key = crypto
    .createHmac('sha256', secret)
    .update(crypto.createHash('sha256').update(PASSWORD).digest())
    .digest();
  const expires = String(Date.now() + 3600_000);
  const sig = crypto.createHmac('sha256', key).update(expires).digest('base64url');
  const legacy = `suhbat_session=${expires}.${sig}`;
  const state = await get('/api/state', legacy);
  assert.equal(state.status, 200);
  assert.equal(JSON.parse(state.body).settings.me.admin, true);
  assert.equal((await get('/api/state', `suhbat_session=${expires}.AAAA`)).status, 401);
});

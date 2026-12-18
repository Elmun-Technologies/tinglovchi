// Kompaniyalar (tenant): o'rinlar, ma'lumotlar ajratilishi, umumiy limit, analitika, qisqa prezentatsiya va KP.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_ANALYSIS } from '../lib/demo.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '..', 'server.mjs');
const PORT = 4803;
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
const send = (method, pathname, json, headers = {}) =>
  req(pathname, {
    method,
    headers: { 'Content-Type': 'application/json', Origin: PUBLIC, ...headers },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
const post = (p, j, h) => send('POST', p, j, h);
const json = (res) => JSON.parse(res.body);
const session = (res) => ({ Cookie: res.headers['set-cookie'][0].split(';')[0] });
let ipSeq = 0;
const freshIp = () => ({ 'X-Forwarded-For': `203.0.113.${++ipSeq}` });

const signup = async (username, company) =>
  session(
    await post(
      '/api/signup',
      { username, name: username, company, password: 'yetarli-parol-1' },
      freshIp(),
    ),
  );
const login = async (username, password) =>
  session(await post('/api/login', { username, password }, freshIp()));
const state = async (auth) => json(await req('/api/state', { headers: auth }));

/** Sinov rejimida tayyor suhbat: bitta parcha + tugatish → «ready». */
async function readyMeeting(auth) {
  const created = await post('/api/meetings', {}, auth);
  assert.equal(created.status, 200, created.body);
  const { id } = json(created).meeting;
  const chunk = await req(`/api/meetings/${id}/chunk?seg=1&seq=0&startMs=0&t=60000`, {
    method: 'POST',
    headers: { 'Content-Type': 'audio/webm', Origin: PUBLIC, ...auth },
    body: Buffer.alloc(2048, 3),
  });
  assert.equal(chunk.status, 200, chunk.body);
  assert.equal(
    (await post(`/api/meetings/${id}/finish`, { durationMs: 60_000 }, auth)).status,
    200,
  );
  for (let i = 0; i < 100; i++) {
    const { meeting } = json(await req(`/api/meetings/${id}`, { headers: auth }));
    if (meeting.status === 'ready') return id;
    if (meeting.status === 'failed') throw new Error(meeting.error);
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('tayyor bo‘lmadi');
}
const slideCount = (html) => html.split('<section class="slide').length - 1;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'suhbat-tenants-'));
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
  child?.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('kompaniya: o‘rinlar tarifga bog‘liq, a’zolar va boshqa kompaniya ma’lumotlari ajratilgan', async () => {
  const owner = await signup('egasi1', 'Anor MChJ');
  let me = (await state(owner)).settings.me;
  assert.equal(me.role, 'owner');
  assert.equal(me.features.seats, 1);
  assert.equal(me.features.analytics, false);

  // Bepul hisobda jamoa a'zosi qo'shib bo'lmaydi
  const denied = await post(
    '/api/org/members',
    { username: 'xodim1', name: 'Ali', password: 'xodim-paroli-1' },
    owner,
  );
  assert.equal(denied.status, 402);

  // Administrator Pro tarifini beradi → 3 o'rin, analitika
  const admin = session(await post('/api/login', { password: PASSWORD }, freshIp()));
  assert.equal((await post('/api/users/egasi1/plan', { item: 'pro' }, admin)).status, 200);
  me = (await state(owner)).settings.me;
  assert.equal(me.features.seats, 3);
  assert.equal(me.features.analytics, true);

  for (const u of ['xodim1', 'xodim2']) {
    const r = await post(
      '/api/org/members',
      { username: u, name: u, password: 'xodim-paroli-1' },
      owner,
    );
    assert.equal(r.status, 200, r.body);
  }
  const third = await post(
    '/api/org/members',
    { username: 'xodim3', name: 'x', password: 'xodim-paroli-1' },
    owner,
  );
  assert.equal(third.status, 402);
  assert.equal(json(await req('/api/org/members', { headers: owner })).members.length, 3);

  const x1 = await login('xodim1', 'xodim-paroli-1');
  const x2 = await login('xodim2', 'xodim-paroli-1');
  const x1me = (await state(x1)).settings.me;
  assert.equal(x1me.role, 'member');
  assert.equal(x1me.company, 'Anor MChJ');
  // A'zo kompaniya sozlamalari va a'zolarini o'zgartira olmaydi, tarif sotib ololmaydi
  assert.equal((await post('/api/org', { shareMeetings: true }, x1)).status, 403);
  assert.equal(
    (
      await post(
        '/api/org/members',
        { username: 'yot', name: 'y', password: 'yetarli-parol-1' },
        x1,
      )
    ).status,
    403,
  );
  assert.equal((await post('/api/billing/checkout', { item: 'team' }, x1)).status, 403);

  const before = (await state(owner)).settings.me.minutesLeft;
  const id = await readyMeeting(x1);
  // Limit kompaniyaga umumiy: a'zo yozgan daqiqa egasining hisobidan ham kamayadi
  assert.ok((await state(owner)).settings.me.minutesLeft < before);

  const ids = async (auth) => (await state(auth)).meetings.map((m) => m.id);
  assert.ok((await ids(owner)).includes(id), 'egasi kompaniyaning hamma suhbatini ko‘radi');
  assert.ok(!(await ids(x2)).includes(id), 'ulashish o‘chiq — boshqa a’zo ko‘rmaydi');
  assert.equal((await req(`/m/${id}/presentation.html`, { headers: x2 })).status, 404);

  assert.equal((await post('/api/org', { shareMeetings: true }, owner)).status, 200);
  assert.ok((await ids(x2)).includes(id), 'ulashish yoqilgach ko‘radi');
  // ...lekin boshqa a'zoning suhbatini o'chira olmaydi
  assert.equal((await send('DELETE', `/api/meetings/${id}`, undefined, x2)).status, 403);

  // Boshqa kompaniya hech narsa ko'rmaydi
  const stranger = await signup('boshqa1', 'Boshqa MChJ');
  assert.ok(!(await ids(stranger)).includes(id));
  assert.equal((await req(`/m/${id}/kp.html`, { headers: stranger })).status, 404);
  assert.equal((await req(`/api/meetings/${id}/kp`, { headers: stranger })).status, 404);

  // Analitika: Pro'da bor, bepulda yo'q
  const an = await req('/api/org/analytics', { headers: owner });
  assert.equal(an.status, 200, an.body);
  const { analytics } = json(an);
  assert.equal(analytics.totals.meetings, 1);
  assert.equal(analytics.byMember[0].username, 'xodim1');
  assert.equal(analytics.byMonth.length, 6);
  assert.ok(analytics.openTasks.length > 0);
  assert.equal((await req('/api/org/analytics', { headers: stranger })).status, 402);

  // Suhbatga savol berish: Pro'da bor (a'zo ham so'ray oladi), bepulda yo'q
  const askOf = async (auth, mid) => json(await req(`/api/meetings/${mid}/ask`, { headers: auth }));
  assert.equal((await askOf(owner, id)).allowed, true);
  const asked = await post(`/api/meetings/${id}/ask`, { question: 'Byudjet qancha?' }, x1);
  assert.equal(asked.status, 200, asked.body);
  const strangerId = await readyMeeting(stranger);
  assert.equal((await askOf(stranger, strangerId)).allowed, false);
  const lockedAsk = await post(
    `/api/meetings/${strangerId}/ask`,
    { question: 'Byudjet?' },
    stranger,
  );
  assert.equal(lockedAsk.status, 402);
  assert.match(json(lockedAsk).error, /Pro va Jamoa/);
  assert.equal((await askOf(stranger, strangerId)).asks.length, 0);

  // A'zoni o'chirish
  assert.equal((await send('DELETE', '/api/org/members/xodim2', undefined, owner)).status, 200);
  assert.equal(json(await req('/api/org/members', { headers: owner })).members.length, 2);
  assert.equal((await send('DELETE', '/api/org/members/egasi1', undefined, owner)).status, 400);
  assert.ok((await ids(owner)).includes(id), 'muallif o‘chirilsa ham suhbat kompaniyada qoladi');
});

test('prezentatsiya: standart qisqa (≤6 slayd), bo‘limlar sozlanadi, to‘liq versiya ?full=1', async () => {
  const owner = await signup('egasi2', 'Qisqa MChJ');
  const id = await readyMeeting(owner);
  const short = await req(`/m/${id}/presentation.html`, { headers: owner });
  assert.equal(short.status, 200);
  assert.match(short.headers['content-security-policy'], /default-src 'none'/);
  assert.ok(slideCount(short.body) <= 6, `qisqa: ${slideCount(short.body)} slayd`);
  assert.ok(short.body.includes('To‘liq versiya'));
  assert.ok(short.body.includes('Kim nima qiladi'));
  assert.ok(!short.body.includes('Nimaga e’tibor berish kerak'), 'risklar qisqa versiyada yo‘q');

  const full = await req(`/m/${id}/presentation.html?full=1`, { headers: owner });
  assert.ok(slideCount(full.body) > slideCount(short.body));
  assert.ok(full.body.includes('Nimaga e’tibor berish kerak'));

  // Kompaniya o'z bo'limlarini tanlaydi
  const set = await post('/api/org', { sections: ['summary', 'risks', 'nomalum'] }, owner);
  assert.equal(set.status, 200, set.body);
  assert.deepEqual(json(set).settings.sections, ['summary', 'risks']);
  const custom = (await req(`/m/${id}/presentation.html`, { headers: owner })).body;
  assert.ok(custom.includes('Nimaga e’tibor berish kerak'));
  assert.ok(!custom.includes('Kim nima qiladi'));
  // Yuklab olinadigan fayl — to'liq
  const file = await req(`/m/${id}/presentation.html?download`, { headers: owner });
  assert.ok(file.body.includes('Kim nima qiladi'));
});

test('KP: avtomatik qoralama, tahrir, havola orqali mijozga — ichki ma’lumotlarsiz', async () => {
  const owner = await signup('egasi3', 'Taklif MChJ');
  const id = await readyMeeting(owner);
  const got = await req(`/api/meetings/${id}/kp`, { headers: owner });
  assert.equal(got.status, 200, got.body);
  const { kp, edited } = json(got);
  assert.equal(edited, false);
  assert.equal(kp.company, 'Taklif MChJ');
  assert.ok(kp.needs.length > 0);
  assert.ok(kp.nextSteps.length > 0);
  const risk = DEMO_ANALYSIS.risks[0].risk;
  assert.ok(!JSON.stringify(kp).includes(risk), 'risklar KP’ga tushmaydi');

  // Bepul tarifda KP oxirida «tinglovchi orqali tayyorlandi»
  const page = await req(`/m/${id}/kp.html`, { headers: owner });
  assert.equal(page.status, 200);
  assert.ok(page.body.includes('tinglovchi orqali tayyorlandi'));

  const put = await send(
    'PUT',
    `/api/meetings/${id}/kp`,
    {
      ...kp,
      title: 'Onlayn do‘kon: <taklif>',
      price: [{ label: 'Jami', value: '45 mln so‘m' }],
      extra: 'x',
    },
    owner,
  );
  assert.equal(put.status, 200, put.body);
  assert.equal(json(put).kp.extra, undefined);
  assert.equal(json(await req(`/api/meetings/${id}/kp`, { headers: owner })).edited, true);

  // Havola: kirishsiz ochiladi, faqat KP
  const share = await post(`/api/meetings/${id}/share`, {}, owner);
  assert.equal(share.status, 200, share.body);
  const link = json(share).path;
  assert.match(link, /^\/s\/[A-Za-z0-9_-]{20,40}$/);
  const pub = await req(link);
  assert.equal(pub.status, 200);
  assert.ok(pub.body.includes('Onlayn do‘kon: &lt;taklif&gt;'));
  assert.ok(pub.body.includes('45 mln so‘m'));
  assert.ok(!pub.body.includes(risk));
  assert.ok(!pub.body.includes('Kim nima qiladi'));
  assert.equal(pub.headers['x-robots-tag'], 'noindex');
  assert.equal((await req('/s/aaaaaaaaaaaaaaaaaaaaaaaa')).status, 404);

  // Havolani o'chirish
  assert.equal((await send('DELETE', `/api/meetings/${id}/share`, undefined, owner)).status, 200);
  assert.equal((await req(link)).status, 404);

  // Tahrirni bekor qilish — yangi qoralama
  const reset = await send('DELETE', `/api/meetings/${id}/kp`, undefined, owner);
  assert.equal(json(reset).edited, false);
});

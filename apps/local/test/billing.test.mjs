// Tariflar, daqiqa hisobi va Payme/Click to'lov chaqiruvlari (haqiqiy to'lov tizimisiz, imzolar shu yerda hisoblanadi).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlans, priceOf } from '../lib/plans.mjs';
import { createUsers } from '../lib/users.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '..', 'server.mjs');
const PORT = 4801;
const PUBLIC = 'https://suhbat.example.test';
const PASSWORD = 'juda-maxfiy-parol-123';
const PAYME_KEY = 'test-payme-kalit';
const CLICK_SECRET = 'test-click-sir';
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
const json = (res) => JSON.parse(res.body);
const post = (pathname, body, headers = {}) =>
  req(pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: PUBLIC, ...headers },
    body: JSON.stringify(body),
  });
const session = (res) => res.headers['set-cookie'][0].split(';')[0];
const state = async (cookie) => json(await req('/api/state', { headers: { Cookie: cookie } }));

// To'lov tizimi serveridan keladigan chaqiruv: Origin yo'q, Host — ichki nom.
const paymeAuth = `Basic ${Buffer.from(`Paycom:${PAYME_KEY}`).toString('base64')}`;
let rpcId = 0;
const payme = async (method, params, auth = paymeAuth) =>
  json(
    await req('/api/payme', {
      method: 'POST',
      headers: { Host: 'ichki:4780', 'Content-Type': 'application/json', Authorization: auth },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    }),
  );
const clickSign = (p) =>
  crypto
    .createHash('md5')
    .update(
      `${p.click_trans_id}${p.service_id}${CLICK_SECRET}${p.merchant_trans_id}${p.merchant_prepare_id ?? ''}${p.amount}${p.action}${p.sign_time}`,
    )
    .digest('hex');
const click = async (step, p) =>
  json(
    await req(`/api/click/${step}`, {
      method: 'POST',
      headers: { Host: 'ichki:4780', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(p).toString(),
    }),
  );

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'suhbat-billing-'));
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
      SUHBAT_FREE_MEETINGS: '0',
      PAYME_MERCHANT_ID: 'merchant123',
      PAYME_KEY,
      PAYME_TEST: '1',
      CLICK_SERVICE_ID: '111',
      CLICK_MERCHANT_ID: '222',
      CLICK_SECRET_KEY: CLICK_SECRET,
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

test('tariflar: standart narxlar, env orqali almashtirish, noto‘g‘ri miqdor', () => {
  const p = loadPlans({});
  assert.equal(p.plans.mini.price, 39_000);
  assert.equal(p.plans.mini.minutes, 120);
  assert.equal(p.plans.mini.seats, 1);
  assert.equal(p.plans.start.price, 99_000);
  assert.equal(p.plans.pro.minutes, 960);
  assert.equal(p.plans.team.price, 690_000);
  assert.equal(p.extraHourPrice, 15_000);
  const o = loadPlans({
    SUHBAT_PLANS_JSON: '{"start":{"price":120000}}',
    SUHBAT_EXTRA_HOUR_PRICE: '20000',
  });
  assert.equal(o.plans.start.price, 120_000);
  assert.equal(o.plans.start.minutes, 360);
  assert.equal(priceOf(o, 'hour', 3).amount, 60_000);
  assert.equal(priceOf(o, 'hour', 0), null);
  assert.equal(priceOf(o, 'hour', 51), null);
  assert.equal(priceOf(o, 'gold'), null);
  assert.throws(() => loadPlans({ SUHBAT_PLANS_JSON: '{' }));
});

test('daqiqa hisobi: avval tarif, keyin qo‘shimcha soat; tarif tugasa yana bepulga qaytmaydi', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'suhbat-users-'));
  try {
    const { plans } = loadPlans({});
    const users = createUsers({ dataDir: dir, plans, freeMaxMinutes: 60 });
    await users.add({ username: 'ali', name: 'Ali', password: 'ali-paroli-1', quota: 1 });
    assert.equal(users.allowance('ali').kind, 'free');
    assert.equal(users.allowance('ali').maxMinutes, 60);
    assert.equal((await users.consume('ali', 30 * 60_000)).source, 'free');
    assert.equal(users.allowance('ali').kind, 'none');

    await users.applyPurchase('ali', { item: 'start' });
    await users.applyPurchase('ali', { item: 'hour', qty: 2 });
    let a = users.allowance('ali');
    assert.equal(a.kind, 'plan');
    assert.equal(a.minutesLeft, 360 + 120);
    await users.consume('ali', 400 * 60_000); // 360 tarifdan + 40 qo'shimchadan
    a = users.allowance('ali');
    assert.equal(a.minutesLeft, 80);
    assert.equal(users.get('ali').extraMinutes, 80);
    assert.equal(users.get('ali').minutesUsed, 430);

    // Shu tarifni yangilash: muddat 30 kunga uzayadi, davr daqiqalari qaytadan.
    const until = Date.parse(users.get('ali').planUntil);
    await users.applyPurchase('ali', { item: 'start' });
    assert.equal(Date.parse(users.get('ali').planUntil) - until, 30 * 86400_000);
    assert.equal(users.allowance('ali').minutesLeft, 360 + 80);

    // Cheklovsiz xodim (administrator qo'shgan) — limit yo'q.
    await users.add({ username: 'vali', name: 'Vali', password: 'vali-paroli-1' });
    assert.equal(users.allowance('vali').kind, 'unlimited');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

let cookie;
test('mijoz: bepul limit yo‘q, tariflar va to‘lov usullari ko‘rinadi, yozib bo‘lmaydi', async () => {
  const res = await post(
    '/api/signup',
    { username: 'tolovchi', name: 'T', company: 'T MChJ', password: 'tolovchi-paroli-1' },
    { 'X-Forwarded-For': '198.51.100.77' },
  );
  assert.equal(res.status, 200, res.body);
  cookie = session(res);
  const { settings } = await state(cookie);
  assert.equal(settings.me.allowance, 'none');
  assert.deepEqual(settings.billing.providers, { payme: true, click: true });
  assert.deepEqual(
    settings.billing.plans.map((p) => [p.id, p.price]),
    [
      ['mini', 39000],
      ['start', 99000],
      ['pro', 249000],
      ['team', 690000],
    ],
  );
  const blocked = await post('/api/meetings', {}, { Cookie: cookie });
  assert.equal(blocked.status, 402);
  assert.match(json(blocked).error, /tarif tanlang/);
});

test('Payme: imzo, summa, yaratish, bajarish, takror va bekor qilish', async () => {
  const bad = await post(
    '/api/billing/checkout',
    { item: 'start', provider: 'paypal' },
    { Cookie: cookie },
  );
  assert.equal(bad.status, 400);
  const co = await post(
    '/api/billing/checkout',
    { item: 'start', provider: 'payme' },
    { Cookie: cookie },
  );
  assert.equal(co.status, 200, co.body);
  const { order, url } = json(co);
  assert.equal(order.amount, 99000);
  assert.ok(url.startsWith('https://checkout.test.paycom.uz/'));
  const decoded = Buffer.from(
    url.slice('https://checkout.test.paycom.uz/'.length),
    'base64',
  ).toString();
  assert.match(decoded, new RegExp(`m=merchant123;ac.order_id=${order.id};a=9900000;`));

  const account = { order_id: order.id };
  assert.equal(
    (await payme('CheckPerformTransaction', { amount: 9900000, account }, 'Basic xxx')).error.code,
    -32504,
  );
  assert.equal(
    (await payme('CheckPerformTransaction', { amount: 100, account })).error.code,
    -31001,
  );
  assert.equal(
    (await payme('CheckPerformTransaction', { amount: 9900000, account: { order_id: '1' } })).error
      .code,
    -31050,
  );
  assert.deepEqual((await payme('CheckPerformTransaction', { amount: 9900000, account })).result, {
    allow: true,
  });

  const created = await payme('CreateTransaction', {
    id: 'tx-1',
    time: Date.now(),
    amount: 9900000,
    account,
  });
  assert.equal(created.result.state, 1);
  const again = await payme('CreateTransaction', {
    id: 'tx-1',
    time: Date.now(),
    amount: 9900000,
    account,
  });
  assert.equal(again.result.create_time, created.result.create_time);
  // Boshqa tranzaksiya shu buyurtmaga — rad etiladi.
  assert.equal(
    (await payme('CreateTransaction', { id: 'tx-2', time: Date.now(), amount: 9900000, account }))
      .error.code,
    -31099,
  );

  const performed = await payme('PerformTransaction', { id: 'tx-1' });
  assert.equal(performed.result.state, 2);
  const repeat = await payme('PerformTransaction', { id: 'tx-1' });
  assert.equal(repeat.result.perform_time, performed.result.perform_time);
  assert.equal((await payme('CancelTransaction', { id: 'tx-1', reason: 5 })).error.code, -31007);
  assert.equal((await payme('CheckTransaction', { id: 'tx-1' })).result.state, 2);
  assert.equal(
    (await payme('GetStatement', { from: 0, to: Date.now() + 1000 })).result.transactions.length,
    1,
  );
  assert.equal((await payme('PerformTransaction', { id: 'yoq' })).error.code, -31003);

  const { settings } = await state(cookie);
  assert.equal(settings.me.allowance, 'plan');
  assert.equal(settings.me.plan, 'start');
  assert.equal(settings.me.minutesLeft, 360);
  assert.equal(settings.me.maxMinutes, 360);
  assert.equal((await post('/api/meetings', {}, { Cookie: cookie })).status, 200);
});

test('Payme: yaratilgan, lekin bajarilmagan tranzaksiyani bekor qilish', async () => {
  const { order } = json(
    await post('/api/billing/checkout', { item: 'hour', provider: 'payme' }, { Cookie: cookie }),
  );
  const account = { order_id: order.id };
  await payme('CreateTransaction', { id: 'tx-3', time: Date.now(), amount: 1500000, account });
  const c = await payme('CancelTransaction', { id: 'tx-3', reason: 3 });
  assert.equal(c.result.state, -1);
  assert.equal((await payme('PerformTransaction', { id: 'tx-3' })).error.code, -31008);
  assert.equal((await state(cookie)).settings.me.extraMinutes, 0);
});

test('Click: imzo, prepare, complete, takror to‘lov', async () => {
  const co = await post(
    '/api/billing/checkout',
    { item: 'hour', provider: 'click' },
    { Cookie: cookie },
  );
  const { order, url } = json(co);
  const u = new URL(url);
  assert.equal(u.host, 'my.click.uz');
  assert.equal(u.searchParams.get('service_id'), '111');
  assert.equal(u.searchParams.get('transaction_param'), order.id);
  assert.equal(u.searchParams.get('amount'), '15000');

  const base = {
    click_trans_id: '9001',
    service_id: '111',
    click_paydoc_id: '1',
    merchant_trans_id: order.id,
    amount: '15000',
    error: '0',
    error_note: 'Success',
    sign_time: '2026-12-17 12:00:00',
  };
  const prep = { ...base, action: '0' };
  assert.equal((await click('prepare', { ...prep, sign_string: 'bad' })).error, -1);
  assert.equal(
    (
      await click('prepare', {
        ...prep,
        amount: '1',
        sign_string: clickSign({ ...prep, amount: '1' }),
      })
    ).error,
    -2,
  );
  const ok = await click('prepare', { ...prep, sign_string: clickSign(prep) });
  assert.equal(ok.error, 0, JSON.stringify(ok));
  const comp = { ...base, action: '1', merchant_prepare_id: String(ok.merchant_prepare_id) };
  const done = await click('complete', { ...comp, sign_string: clickSign(comp) });
  assert.equal(done.error, 0, JSON.stringify(done));
  assert.equal((await click('complete', { ...comp, sign_string: clickSign(comp) })).error, -4);
  const me = (await state(cookie)).settings.me;
  assert.equal(me.extraMinutes, 60);
  assert.equal(me.minutesLeft, 420);

  const orders = json(await req('/api/billing/orders', { headers: { Cookie: cookie } })).orders;
  assert.equal(orders.filter((o) => o.status === 'paid').length, 2);
});

test('administrator: qo‘lda tarif beradi, o‘zi uchun to‘lov ochmaydi', async () => {
  const login = await post('/api/login', { username: 'admin', password: PASSWORD });
  const admin = session(login);
  assert.equal(
    (await post('/api/billing/checkout', { item: 'start', provider: 'payme' }, { Cookie: admin }))
      .status,
    400,
  );
  assert.equal(
    (await post('/api/users/tolovchi/plan', { item: 'gold' }, { Cookie: admin })).status,
    400,
  );
  const r = await post('/api/users/tolovchi/plan', { item: 'pro' }, { Cookie: admin });
  assert.equal(r.status, 200, r.body);
  assert.equal(json(r).user.plan, 'pro');
  // Mijoz bu yo'lni ishlata olmaydi.
  assert.equal(
    (await post('/api/users/tolovchi/plan', { item: 'team' }, { Cookie: cookie })).status,
    403,
  );
});

test('ochiq yozuvlar daqiqani band qiladi: bir soat ikki marta ishlatilmaydi', async () => {
  const res = await post(
    '/api/signup',
    { username: 'zaxira', name: 'Z', company: 'Z MChJ', password: 'zaxira-paroli-12' },
    { 'X-Forwarded-For': '198.51.100.78' },
  );
  assert.equal(res.status, 200, res.body);
  const me = session(res);
  const admin = session(await post('/api/login', { username: 'admin', password: PASSWORD }));
  assert.equal(
    (await post('/api/users/zaxira/plan', { item: 'hour' }, { Cookie: admin })).status,
    200,
  );
  const start = async () => post('/api/meetings', {}, { Cookie: me });
  const chunk = (id, t) =>
    req(`/api/meetings/${id}/chunk?seg=1&seq=0&startMs=0&t=${t}`, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/webm', Origin: PUBLIC, Cookie: me },
      body: Buffer.alloc(100),
    });
  const a = json(await start()).meeting;
  assert.equal((await chunk(a.id, 59 * 60_000)).status, 200);
  // 60 daqiqadan 59 tasi ochiq yozuvda — yangi suhbatga 1 daqiqa qoladi.
  const b = await start();
  assert.equal(b.status, 200, b.body);
  assert.equal((await start()).status, 402);
  // Ikkinchi yozuv birinchisining daqiqalarini ishlata olmaydi.
  assert.equal((await chunk(json(b).meeting.id, 4 * 60_000)).status, 409);
});

test('eski foydalanuvchilar fayli: har bir hisob o‘z kompaniyasining egasiga aylanadi, tarif kompaniyaga ko‘chadi', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'suhbat-migr-'));
  try {
    const until = new Date(Date.now() + 5 * 86400_000).toISOString();
    fs.writeFileSync(
      path.join(dir, 'foydalanuvchilar.json'),
      JSON.stringify({
        users: [
          {
            username: 'eski1',
            name: 'Eski',
            salt: 'aa',
            hash: 'bb',
            createdAt: '2026-01-01T00:00:00.000Z',
            company: 'Eski MChJ',
            team: 'Ali',
            quota: 2,
            used: 1,
            minutesUsed: 30,
            plan: 'team',
            planUntil: until,
            periodMinutes: 10,
            extraMinutes: 60,
            signup: true,
          },
        ],
      }),
    );
    const { plans } = loadPlans({});
    const users = createUsers({ dataDir: dir, plans, freeMaxMinutes: 60 });
    const u = users.get('eski1');
    assert.equal(u.role, 'owner');
    assert.equal(u.company, 'Eski MChJ');
    assert.equal(u.team, 'Ali');
    assert.equal(u.plan, 'team');
    assert.equal(u.extraMinutes, 60);
    assert.equal(u.used, 1);
    const org = users.org(u.orgId);
    assert.equal(org.features.seats, 5);
    assert.equal(org.features.analytics, true);
    await new Promise((r) => setTimeout(r, 50));
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'foydalanuvchilar.json'), 'utf8'));
    assert.equal(saved.orgs.length, 1);
    assert.equal(saved.users[0].plan, undefined, 'tarif endi kompaniyada');
    assert.equal(saved.users[0].orgId, org.id);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bir vaqtda yuklangan fayllar bitta qoldiqni ikki marta ishlata olmaydi', async () => {
  const res = await post(
    '/api/signup',
    { username: 'yuklovchi', name: 'Y', company: 'Y MChJ', password: 'yuklovchi-parol-1' },
    { 'X-Forwarded-For': '198.51.100.79' },
  );
  assert.equal(res.status, 200, res.body);
  const me = session(res);
  const admin = session(await post('/api/login', { username: 'admin', password: PASSWORD }));
  assert.equal(
    (await post('/api/users/yuklovchi/plan', { item: 'hour' }, { Cookie: admin })).status,
    200,
  );
  const upload = (seconds) =>
    req('/api/upload?name=suhbat.wav', {
      method: 'POST',
      headers: { Cookie: me, Origin: PUBLIC, 'Content-Type': 'application/octet-stream' },
      body: wav(seconds),
    });
  // 60 daqiqa bor: 40 + 40 daqiqalik ikki fayldan faqat bittasi o'tadi.
  const codes = (await Promise.all([upload(40 * 60), upload(40 * 60)])).map((r) => r.status);
  assert.deepEqual(codes.sort(), [200, 413]);
  assert.equal(
    json(await req('/api/state', { headers: { Cookie: me } })).settings.me.minutesLeft,
    20,
  );
});

test('Payme: xaridni berib bo‘lmasa, tranzaksiya bajarilgan deb belgilanmaydi', async () => {
  const res = await post(
    '/api/signup',
    { username: 'ochirilgan', name: 'O', company: 'O MChJ', password: 'ochirilgan-parol-1' },
    { 'X-Forwarded-For': '198.51.100.80' },
  );
  const me = session(res);
  const { order } = json(
    await post(
      '/api/billing/checkout',
      { item: 'hour', qty: 1, provider: 'payme' },
      { Cookie: me },
    ),
  );
  const account = { order_id: order.id };
  const amount = order.amount * 100;
  assert.equal(
    (await payme('CreateTransaction', { id: 'tx-del', time: Date.now(), amount, account })).result
      .state,
    1,
  );
  const admin = session(await post('/api/login', { username: 'admin', password: PASSWORD }));
  assert.equal(
    (
      await req('/api/users/ochirilgan', {
        method: 'DELETE',
        headers: { Cookie: admin, Origin: PUBLIC },
      })
    ).status,
    200,
  );
  assert.ok((await payme('PerformTransaction', { id: 'tx-del' })).error);
  // Payme qayta so'raganda ham «bajarildi» deb javob bermaymiz.
  assert.equal((await payme('CheckTransaction', { id: 'tx-del' })).result.state, 1);
});

function wav(seconds) {
  const data = seconds * 1000;
  const b = Buffer.alloc(44 + data, 128);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + data, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(1000, 24);
  b.writeUInt32LE(1000, 28);
  b.writeUInt16LE(1, 32);
  b.writeUInt16LE(8, 34);
  b.write('data', 36);
  b.writeUInt32LE(data, 40);
  return b;
}

test('o‘chirilgan a’zoning ochiq suhbati kompaniya hisobidan yechiladi', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'suhbat-rm-'));
  try {
    const { plans } = loadPlans({});
    const users = createUsers({ dataDir: dir, plans, freeMaxMinutes: 60 });
    await users.add({ username: 'boss', name: 'B', password: 'boss-paroli-12', company: 'B MChJ' });
    await users.applyPurchase('boss', { item: 'pro', qty: 1 });
    await users.addMember('boss', { username: 'ketgan', name: 'K', password: 'ketgan-paroli-1' });
    const orgId = users.get('boss').orgId;
    await users.removeMember('boss', 'ketgan');
    const before = users.org(orgId).periodMinutes || 0;
    const r = await users.consume('ketgan', 30 * 60_000, { orgId });
    assert.equal(r.source, 'plan');
    assert.equal(users.org(orgId).periodMinutes, before + 30);
    assert.equal(
      await users.consume('ketgan', 60_000),
      null,
      'kompaniyasiz — hech narsa yechilmaydi',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

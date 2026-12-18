// Vazifalarni Telegram orqali yuborish: kutubxona (soxta Telegram bilan) va serverdagi to'liq oqim.
// Haqiqiy Telegram'ga so'rov ketmaydi: TELEGRAM_API_BASE shu yerdagi soxta serverga qaratiladi.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeUsername,
  tasksByOwner,
  formatTasks,
  telegramConfig,
  createTelegram,
} from '../lib/telegram.mjs';
import { DEMO_ANALYSIS } from '../lib/demo.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '..', 'server.mjs');
const TOKEN = '123456:TEST-token';

// ---------------------------------------------------------------- Soxta Telegram Bot API
function fakeTelegram() {
  const calls = [];
  const queue = []; // getUpdates qaytaradigan yangilanishlar
  const blocked = new Set(); // shu chat_id'ga yozilsa 403
  let updateId = 0;
  const handle = (method, params) => {
    calls.push({ method, params });
    if (method === 'getMe') return { ok: true, result: { id: 1, username: 'TinglovchiBot' } };
    if (method === 'sendMessage') {
      if (blocked.has(params.chat_id))
        return {
          ok: false,
          error_code: 403,
          description: 'Forbidden: bot was blocked by the user',
        };
      return { ok: true, result: { message_id: calls.length } };
    }
    if (method === 'getUpdates') return { ok: true, result: queue.splice(0) };
    return { ok: true, result: true };
  };
  const api = {
    calls,
    blocked,
    sent: () => calls.filter((c) => c.method === 'sendMessage').map((c) => c.params),
    pushStart(chatId, username, payload = '') {
      queue.push(api.update(chatId, username, payload ? `/start ${payload}` : '/start'));
    },
    update: (chatId, username, text) => ({
      update_id: ++updateId,
      message: {
        message_id: updateId,
        text,
        chat: { id: chatId, type: 'private' },
        from: { id: chatId, is_bot: false, first_name: 'Test', ...(username ? { username } : {}) },
      },
    }),
    // createTelegram uchun fetch o'rnini bosadi
    fetch: async (url, init) => {
      const method = url.split('/').pop();
      const out = handle(method, JSON.parse(init.body || '{}'));
      return { status: out.ok ? 200 : out.error_code, json: async () => out };
    },
    // server jarayoni uchun haqiqiy http server
    listen(port) {
      const srv = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const method = req.url.split('/').pop();
          const out = handle(method, JSON.parse(body || '{}'));
          const reply = () => {
            res.writeHead(out.ok ? 200 : out.error_code, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(out));
          };
          // getUpdates — uzun so'rov: bo'sh bo'lsa biroz kutib javob beradi
          if (method === 'getUpdates' && !out.result.length) setTimeout(reply, 100);
          else reply();
        });
      });
      return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve(srv)));
    },
  };
  return api;
}

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'suhbat-tg-'));
const until = async (fn, what) => {
  for (let i = 0; i < 100; i++) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`kutilmadi: ${what}`);
};

// ---------------------------------------------------------------- Kutubxona
test('username har xil yozilishda bir xil bo‘ladi, noto‘g‘risi rad etiladi', () => {
  assert.equal(normalizeUsername('@Aziz_Dev'), 'aziz_dev');
  assert.equal(normalizeUsername('https://t.me/aziz_dev'), 'aziz_dev');
  assert.equal(normalizeUsername('t.me/aziz_dev?start=1'), 'aziz_dev');
  assert.equal(normalizeUsername('  aziz_dev '), 'aziz_dev');
  assert.equal(normalizeUsername('abc'), null); // 5 belgidan qisqa
  assert.equal(normalizeUsername('1aziz'), null);
  assert.equal(normalizeUsername('aziz dev'), null);
  assert.equal(normalizeUsername('+998901234567'), null);
});

test('tokensiz Telegram o‘chiq; webhook siri tokendan chiqariladi', () => {
  assert.equal(telegramConfig({}), null);
  const c = telegramConfig({ TELEGRAM_BOT_TOKEN: TOKEN });
  assert.equal(c.apiBase, 'https://api.telegram.org');
  assert.match(c.secret, /^[a-f0-9]{48}$/);
  assert.notEqual(c.secret, telegramConfig({ TELEGRAM_BOT_TOKEN: 'boshqa:token' }).secret);
  assert.equal(
    telegramConfig({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_WEBHOOK_SECRET: 'abc' }).secret,
    'abc',
  );
});

test('vazifalar egasi bo‘yicha guruhlanadi, «Belgilanmagan» oxirida', () => {
  const groups = tasksByOwner(DEMO_ANALYSIS);
  const owners = groups.map((g) => g.owner);
  assert.ok(owners.includes('Sardor'));
  assert.ok(owners.includes('Dilnoza'));
  assert.equal(owners.at(-1), 'Belgilanmagan');
  assert.equal(new Set(groups.map((g) => g.key)).size, groups.length);
  const sardor = groups.find((g) => g.owner === 'Sardor');
  assert.ok(sardor.items.some((t) => /Tijorat taklifi/.test(t.title)));
});

test('xabar HTML’dan tozalanadi va Telegram chegarasidan oshmaydi', () => {
  const items = Array.from({ length: 200 }, (_, i) => ({
    kind: 'task',
    title: `<b>Vazifa</b> & ${i} ${'x'.repeat(40)}`,
    priority: i ? 'P2' : 'P1',
    deadline: 'Juma',
    details: '',
  }));
  const text = formatTasks({
    title: 'Uchrashuv <script>',
    createdAt: '2026-12-18T09:00:00Z',
    company: 'Elmun',
    sender: 'Nazir',
    owner: 'Sardor',
    items,
  });
  assert.ok(text.length <= 4096, `uzunlik ${text.length}`);
  assert.ok(!text.includes('<script>'));
  assert.ok(text.includes('&lt;b&gt;Vazifa&lt;/b&gt; &amp; 0'));
  assert.match(text, /Sardor, suhbatdan sizga 200 ta vazifa/);
  assert.match(text, /shoshilinch/);
  assert.match(text, /…/);
});

test('bog‘lanmagan odamga navbat + havola; Start bosganda yetadi; keyin to‘g‘ridan-to‘g‘ri', async () => {
  const tg = fakeTelegram();
  const dir = tmpDir();
  const bot = createTelegram({
    dataDir: dir,
    config: telegramConfig({ TELEGRAM_BOT_TOKEN: TOKEN }),
    fetchFn: tg.fetch,
    log: { warn() {} },
  });
  assert.equal(await bot.init(), 'tinglovchibot');

  const first = await bot.deliver({
    username: '@Dilnoza_ux',
    text: 'vazifa-1',
    meta: { meetingId: 'm1', owner: 'dilnoza' },
  });
  assert.equal(first.status, 'waiting');
  const token = first.link.match(/^https:\/\/t\.me\/tinglovchibot\?start=([A-Za-z0-9_-]+)$/)[1];
  assert.ok(bot.pendingFor('m1', 'dilnoza'));
  assert.equal(tg.sent().length, 0);

  // Begona odam boshqa token bilan kirsa — hech narsa olmaydi (faqat salom).
  await bot.handleUpdate(tg.update(900, 'begona_odam', '/start notogri'));
  assert.deepEqual(
    tg.sent().map((s) => s.chat_id),
    [900],
  );
  assert.doesNotMatch(tg.sent()[0].text, /vazifa-1/);

  // Havolani ochgan odam (username'i bo'lmasa ham) vazifani oladi.
  await bot.handleUpdate(tg.update(42, '', `/start ${token}`));
  const got = tg.sent().at(-1);
  assert.equal(got.chat_id, 42);
  assert.equal(got.text, 'vazifa-1');
  assert.equal(got.parse_mode, 'HTML');
  assert.equal(bot.pendingFor('m1', 'dilnoza'), null);
  assert.ok(bot.deliveredFor('m1', 'dilnoza'));

  // Username bilan /start bosgan odamga keyingisi darhol ketadi.
  await bot.handleUpdate(tg.update(77, 'Sardor_pm', '/start'));
  assert.ok(bot.isLinked('@sardor_pm'));
  const direct = await bot.deliver({ username: 'sardor_pm', text: 'vazifa-2', meta: {} });
  assert.equal(direct.status, 'sent');
  assert.deepEqual(tg.sent().at(-1), {
    chat_id: 77,
    text: 'vazifa-2',
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  });

  // Navbatdagi xabar username bo'yicha ham yetadi (havolasiz, oddiy /start).
  await bot.deliver({
    username: 'jasur_aka',
    text: 'vazifa-3',
    meta: { meetingId: 'm1', owner: 'jasur' },
  });
  await bot.handleUpdate(tg.update(55, 'Jasur_Aka', '/start'));
  assert.equal(tg.sent().at(-1).chat_id, 55);
  assert.equal(tg.sent().at(-1).text, 'vazifa-3');

  // Botni bloklagan odam: bog'lanish o'chadi, yana havola beriladi.
  tg.blocked.add(77);
  const again = await bot.deliver({ username: 'sardor_pm', text: 'vazifa-4', meta: {} });
  assert.equal(again.status, 'waiting');
  assert.equal(bot.isLinked('sardor_pm'), false);

  // /stop — bog'lanish va navbat o'chadi; ma'lumot faylda saqlanadi (0600).
  await bot.handleUpdate(tg.update(55, 'jasur_aka', '/stop'));
  assert.equal(bot.isLinked('jasur_aka'), false);
  await bot.stop();
  const file = path.join(dir, 'telegram.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.chats.jasur_aka, undefined);
  assert.ok(!JSON.stringify(saved).includes(TOKEN));

  // Qayta ishga tushganda bog'lanishlar tiklanadi.
  const reopened = createTelegram({
    dataDir: dir,
    config: telegramConfig({ TELEGRAM_BOT_TOKEN: TOKEN }),
    fetchFn: tg.fetch,
  });
  assert.ok(reopened.deliveredFor('m1', 'dilnoza'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('guruh chatlari va boshqa xabarlar e’tiborsiz qoldiriladi', async () => {
  const tg = fakeTelegram();
  const dir = tmpDir();
  const bot = createTelegram({
    dataDir: dir,
    config: telegramConfig({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_BOT_USERNAME: 'tinglovchibot' }),
    fetchFn: tg.fetch,
  });
  const upd = tg.update(-100, 'guruh_odam', '/start');
  upd.message.chat.type = 'group';
  await bot.handleUpdate(upd);
  await bot.handleUpdate(tg.update(5, 'oddiy_odam', 'salom'));
  await bot.handleUpdate({ edited_message: {} });
  assert.equal(tg.sent().length, 0);
  assert.equal(bot.isLinked('guruh_odam'), false);
  assert.equal(bot.isLinked('oddiy_odam'), false);
  await bot.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- Server (lokal rejim, getUpdates)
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
const stop = (child) =>
  new Promise((resolve) => {
    child.removeAllListeners('exit');
    child.on('exit', resolve);
    child.kill();
  });

describe('server: lokal rejim', () => {
  const PORT = 4811;
  const BASE = `http://127.0.0.1:${PORT}`;
  const ORIGIN = { Origin: BASE };
  const tg = fakeTelegram();
  let mock;
  let child;
  let dataDir;
  const post = (url, json) =>
    fetch(BASE + url, {
      method: 'POST',
      headers: { ...ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify(json ?? {}),
    });

  before(async () => {
    mock = await tg.listen(4813);
    dataDir = tmpDir();
    const s = startServer(
      {
        SUHBAT_DEMO: '1',
        SUHBAT_DATA_DIR: dataDir,
        TELEGRAM_BOT_TOKEN: TOKEN,
        TELEGRAM_API_BASE: 'http://127.0.0.1:4813',
      },
      PORT,
    );
    child = s.child;
    await s.ready;
  });
  after(async () => {
    await stop(child);
    mock.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  test('vazifalar egasiga yuboriladi; bot ochilmagan bo‘lsa havola, ochilganda yetadi', async () => {
    assert.deepEqual(await (await fetch(`${BASE}/api/telegram`)).json(), {
      enabled: true,
      bot: 'tinglovchibot',
    });
    // Sardor botni avvaldan ochgan
    tg.pushStart(501, 'Sardor_Dev');

    const { meeting } = await (await post('/api/meetings', {})).json();
    const id = meeting.id;
    // Tahlil tayyor bo'lmaguncha yuborib bo'lmaydi
    assert.equal((await fetch(`${BASE}/api/meetings/${id}/telegram`)).status, 409);
    await fetch(`${BASE}/api/meetings/${id}/chunk?seg=1&seq=0&startMs=0&t=5000`, {
      method: 'POST',
      headers: { ...ORIGIN, 'Content-Type': 'audio/webm' },
      body: Buffer.alloc(4000, 1),
    });
    assert.equal((await post(`/api/meetings/${id}/finish`, { durationMs: 5000 })).status, 200);
    await until(
      async () =>
        (await (await fetch(`${BASE}/api/meetings/${id}`)).json()).meeting.status === 'ready',
      'tahlil',
    );

    const list = await (await fetch(`${BASE}/api/meetings/${id}/telegram`)).json();
    assert.equal(list.bot, 'tinglovchibot');
    const sardor = list.recipients.find((r) => r.owner === 'Sardor');
    const dilnoza = list.recipients.find((r) => r.owner === 'Dilnoza');
    assert.ok(sardor.count >= 1 && dilnoza.count >= 1);
    assert.equal(sardor.status, '');

    await until(() => tg.calls.some((c) => c.method === 'getUpdates'), 'getUpdates');
    await until(() => tg.sent().some((s) => s.chat_id === 501), 'Sardor salomi');

    const res = await post(`/api/meetings/${id}/telegram`, {
      recipients: [
        { key: sardor.key, username: '@sardor_dev' },
        { key: dilnoza.key, username: 'https://t.me/Dilnoza_UX' },
        { key: 'yoq', username: 'kimdir_boshqa' },
      ],
    });
    assert.equal(res.status, 200);
    const { results } = await res.json();
    assert.equal(results.length, 2); // noma'lum egasi o'tkazib yuboriladi
    assert.equal(results.find((r) => r.key === sardor.key).status, 'sent');
    const msg = tg.sent().at(-1);
    assert.equal(msg.chat_id, 501);
    assert.match(msg.text, /Tijorat taklifi/);
    assert.match(msg.text, /Sardor, suhbatdan sizga/);
    assert.doesNotMatch(msg.text, /Dizayn maketini/); // boshqa odamning vazifasi

    const waiting = results.find((r) => r.key === dilnoza.key);
    assert.equal(waiting.status, 'waiting');
    const token = waiting.link.split('start=')[1];

    // Noto'g'ri username — xato, boshqalar yuborilaveradi
    const bad = await (
      await post(`/api/meetings/${id}/telegram`, {
        recipients: [{ key: sardor.key, username: 'ab' }],
      })
    ).json();
    assert.equal(bad.results[0].status, 'error');

    // Dilnoza havolani ochadi — vazifalari yetadi, holat «yuborildi»
    tg.pushStart(777, 'dilnoza_ux', token);
    await until(
      () => tg.sent().some((s) => s.chat_id === 777 && /Dizayn maketini/.test(s.text)),
      'Dilnoza',
    );
    const after = await (await fetch(`${BASE}/api/meetings/${id}/telegram`)).json();
    const d2 = after.recipients.find((r) => r.key === dilnoza.key);
    assert.equal(d2.status, 'sent');
    assert.equal(d2.username, 'dilnoza_ux');

    // Bo'sh ro'yxat rad etiladi
    assert.equal((await post(`/api/meetings/${id}/telegram`, { recipients: [] })).status, 400);
    // Bot tokeni hech qachon mijozga ko'rinmaydi
    const state = await (await fetch(`${BASE}/api/state`)).text();
    assert.ok(!state.includes(TOKEN));
  });
});

// ---------------------------------------------------------------- Server rejimi (webhook)
describe('server rejimi: webhook', () => {
  const PORT = 4812;
  const tg = fakeTelegram();
  let mock;
  let child;
  let dataDir;
  const webhook = (body, secret) =>
    new Promise((resolve, reject) => {
      const r = http.request(
        {
          host: '127.0.0.1',
          port: PORT,
          path: '/api/telegram/webhook',
          method: 'POST',
          headers: {
            Host: 'ichki:4780',
            'Content-Type': 'application/json',
            ...(secret ? { 'X-Telegram-Bot-Api-Secret-Token': secret } : {}),
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        },
      );
      r.on('error', reject);
      r.end(JSON.stringify(body));
    });

  before(async () => {
    mock = await tg.listen(4814);
    dataDir = tmpDir();
    const s = startServer(
      {
        SUHBAT_DATA_DIR: dataDir,
        SUHBAT_PUBLIC_URL: 'https://suhbat.example.test',
        SUHBAT_PASSWORD: 'juda-maxfiy-parol-123',
        TELEGRAM_BOT_TOKEN: TOKEN,
        TELEGRAM_API_BASE: 'http://127.0.0.1:4814',
      },
      PORT,
    );
    child = s.child;
    await s.ready;
  });
  after(async () => {
    await stop(child);
    mock.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  test('webhook sir bilan o‘rnatiladi; sirsiz so‘rov rad etiladi', async () => {
    const secret = telegramConfig({ TELEGRAM_BOT_TOKEN: TOKEN }).secret;
    const set = await until(() => tg.calls.find((c) => c.method === 'setWebhook'), 'setWebhook');
    assert.equal(set.params.url, 'https://suhbat.example.test/api/telegram/webhook');
    assert.equal(set.params.secret_token, secret);
    assert.ok(!tg.calls.some((c) => c.method === 'getUpdates')); // server rejimida polling yo'q

    assert.equal(await webhook(tg.update(9, 'kimdir_x', '/start')), 401);
    assert.equal(await webhook(tg.update(9, 'kimdir_x', '/start'), 'notogri-sir'), 401);
    assert.equal(tg.sent().length, 0);
    assert.equal(await webhook(tg.update(9, 'kimdir_x', '/start'), secret), 200);
    assert.equal(tg.sent().at(-1).chat_id, 9);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(dataDir, 'telegram.json'), 'utf8')).chats.kimdir_x
        .chatId,
      9,
    );
    // Kirishsiz API yopiq
    const st = await new Promise((resolve) =>
      http.get(
        {
          host: '127.0.0.1',
          port: PORT,
          path: '/api/telegram',
          headers: { Host: 'suhbat.example.test' },
        },
        (r) => resolve(r.statusCode),
      ),
    );
    assert.equal(st, 401);
  });
});

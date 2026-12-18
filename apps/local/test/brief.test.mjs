// Uchrashuv oldidan eslatma: mijoz nomini solishtirish, bir mijozning suhbatlaridan kelishuvlar,
// va'dalar va ochiq savollarni yig'ish, Telegram matni va buyrug'i hamda serverdagi to'liq oqim.
// Haqiqiy Telegram'ga so'rov ketmaydi.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildBrief,
  clientHash,
  clientKey,
  findClient,
  formatBrief,
  listClients,
} from '../lib/brief.mjs';
import { createTelegram, telegramConfig } from '../lib/telegram.mjs';
import { listTasks } from '../lib/tasks.mjs';
import { DEMO_ANALYSIS } from '../lib/demo.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '..', 'server.mjs');
const TOKEN = '123456:TEST-token';
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'suhbat-brief-'));
const until = async (fn, what) => {
  for (let i = 0; i < 150; i++) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`kutilgan holat bo‘lmadi: ${what}`);
};
const clone = (x) => JSON.parse(JSON.stringify(x));

test('mijoz nomi: yuridik shakl, qo‘shtirnoq va harf farq qilmaydi; nomsizlar chiqmaydi', () => {
  assert.equal(clientKey('Namuna Savdo MChJ'), 'namuna savdo');
  assert.equal(clientKey('«NAMUNA SAVDO» ООО'), 'namuna savdo');
  assert.equal(clientKey('"Namuna  Savdo" LLC'), 'namuna savdo');
  assert.equal(clientKey('Ajoyib Group'), 'ajoyib group');
  for (const n of ['', 'Noma’lum', 'aniqlanmagan', '-', null]) assert.equal(clientKey(n), '');

  const e = (id, client, createdAt) => ({ meeting: { id, createdAt }, analysis: { client } });
  const clients = listClients([
    e('a', 'Namuna Savdo MChJ', '2026-12-01T10:00:00Z'),
    e('b', 'Ajoyib Group', '2026-12-05T10:00:00Z'),
    e('c', '«Namuna savdo»', '2026-12-10T10:00:00Z'),
    e('d', 'Noma’lum', '2026-12-11T10:00:00Z'),
  ]);
  assert.deepEqual(
    clients.map((c) => [c.key, c.name, c.meetings]),
    [
      ['namuna savdo', '«Namuna savdo»', 2],
      ['ajoyib group', 'Ajoyib Group', 1],
    ],
  );
  assert.equal(findClient(clients, 'namuna')?.key, 'namuna savdo');
  assert.equal(findClient(clients, 'GROUP')?.key, 'ajoyib group');
  assert.equal(findClient(clients, 'Boshqa'), null);
  assert.equal(findClient(clients, ''), null);
  assert.match(clientHash('namuna savdo'), /^[a-f0-9]{8}$/);
});

test('eslatma: kelishilgan, va’dalar (bajarilgani chiqmaydi), ochiq savollar, oxirgi uchrashuv', () => {
  const first = clone(DEMO_ANALYSIS);
  const second = clone(DEMO_ANALYSIS);
  second.client = 'NAMUNA SAVDO';
  second.executive_summary = 'Ikkinchi uchrashuv: Uzum nasiya bo‘yicha kelishildi.';
  // Birinchi suhbatdagi taklif ikkinchisida kelishildi — ochiqlar ro'yxatidan chiqadi.
  second.decisions = [
    { decision: 'Uzum nasiya ikkinchi bosqichga qoldiriladi', status: 'kelishildi' },
  ];
  second.open_questions = [];
  second.tasks = [
    { title: 'Demo stend tayyorlash', owner: 'Dilshod', deadline: '20-dekabr', priority: 'P1' },
  ];
  second.deliverables = [];
  second.reviews = [];
  second.risks = [{ risk: 'Byudjet hali tasdiqlanmagan' }];

  const m1 = { id: 'm1', title: 'Birinchi', createdAt: '2026-12-01T06:00:00Z', tasks: {} };
  // Birinchi suhbatning bitta vazifasi bajarilgan
  const doneTask = listTasks(m1, first)[0];
  m1.tasks[doneTask.id] = { done: true, doneAt: '2026-12-03T06:00:00Z' };
  const m2 = { id: 'm2', title: 'Ikkinchi', createdAt: '2026-12-12T06:00:00Z' };
  const now = Date.parse('2026-12-18T06:00:00Z');

  const b = buildBrief(
    [
      { meeting: m1, analysis: first },
      { meeting: m2, analysis: second },
    ],
    { now },
  );
  assert.equal(b.client, 'NAMUNA SAVDO');
  assert.equal(b.key, 'namuna savdo');
  assert.equal(b.last.id, 'm2');
  assert.equal(b.last.date, '2026-12-12');
  assert.equal(b.last.daysAgo, 6);
  assert.match(b.last.summary, /Ikkinchi uchrashuv/);
  assert.deepEqual(
    b.meetings.map((m) => m.id),
    ['m2', 'm1'],
  );

  // Kelishilganlar: yangi suhbatdagisi birinchi, takrorsiz
  assert.equal(b.agreed[0].text, 'Uzum nasiya ikkinchi bosqichga qoldiriladi');
  assert.equal(b.agreed[0].meetingId, 'm2');
  assert.ok(b.agreed.some((d) => d.text === 'Birinchi bosqichda Payme va Click ulanadi'));
  assert.equal(new Set(b.agreed.map((d) => d.text)).size, b.agreed.length);

  // Ochiq: javobsiz savollar va «ochiq» qaror; keyin kelishilgan taklif chiqmaydi
  assert.ok(b.open.some((q) => q.kind === 'question' && /yetkazib berish/i.test(q.text)));
  assert.ok(
    b.open.some((q) => q.kind === 'decision' && q.text === 'Yetkazib berish integratsiyasi'),
  );
  assert.ok(!b.open.some((q) => /Uzum nasiya/.test(q.text)));

  // Va'dalar: bajarilgani yo'q, muddati o'tgani birinchi
  assert.ok(!b.promises.some((t) => t.id === doneTask.id && t.meetingId === 'm1'));
  assert.ok(b.promises.some((t) => t.owner === 'Dilshod' && t.title === 'Demo stend tayyorlash'));
  const order = { overdue: 0, soon: 1, open: 2 };
  for (let i = 1; i < b.promises.length; i++)
    assert.ok(order[b.promises[i - 1].state] <= order[b.promises[i].state]);
  assert.equal(b.counts.meetings, 2);
  assert.equal(b.counts.done, 1);
  assert.equal(b.counts.open, b.promises.length);
  assert.equal(b.risks[0].risk, 'Byudjet hali tasdiqlanmagan');

  assert.equal(buildBrief([]), null);
});

test('Telegram matni: bo‘limlar, havola, HTML qochirilgan, 4096 belgidan oshmaydi', () => {
  const a = clone(DEMO_ANALYSIS);
  a.client = 'A<b>&C MChJ';
  const m = { id: 'm1', title: 'Uchrashuv', createdAt: '2026-12-10T06:00:00Z' };
  const b = buildBrief([{ meeting: m, analysis: a }], { now: Date.parse('2026-12-11T06:00:00Z') });
  const text = formatBrief(b, { url: 'https://app.example/?eslatma=a%20b' });
  assert.match(text, /Uchrashuv oldidan: A&lt;b&gt;&amp;C MChJ/);
  assert.match(text, /Oxirgi uchrashuv: 10-dekabr \(kecha\) · jami 1 ta suhbat/);
  assert.match(text, /<b>Kelishilgan<\/b>/);
  assert.match(text, /<b>Kim nima va’da qilgan<\/b>/);
  assert.match(text, /<b>Ochiq qolgan<\/b>/);
  assert.match(text, /href="https:\/\/app\.example\/\?eslatma=a%20b"/);
  assert.ok(!/<b>A</.test(text));

  const big = clone(DEMO_ANALYSIS);
  big.decisions = Array.from({ length: 60 }, (_, i) => ({
    decision: `Qaror ${i} ${'x'.repeat(300)}`,
    status: 'kelishildi',
  }));
  big.open_questions = Array.from({ length: 60 }, (_, i) => ({
    question: `Savol ${i} ${'y'.repeat(300)}`,
  }));
  big.executive_summary = 'z'.repeat(5000);
  const long = formatBrief(buildBrief([{ meeting: m, analysis: big }]), { url: 'https://x.uz/' });
  assert.ok(long.length <= 4096, `uzunlik ${long.length}`);
  assert.match(long, /saytda ochish/);
});

function fakeApi() {
  const calls = [];
  const handle = (method, params) => {
    calls.push({ method, params });
    if (method === 'getMe') return { ok: true, result: { id: 1, username: 'TinglovchiBot' } };
    if (method === 'getUpdates') return { ok: true, result: [] };
    return { ok: true, result: { message_id: calls.length } };
  };
  return {
    calls,
    of: (m) => calls.filter((c) => c.method === m).map((c) => c.params),
    handle,
    fetch: async (url, init = {}) => {
      const out = handle(url.split('/').pop(), JSON.parse(init.body || '{}'));
      return { ok: true, status: 200, json: async () => out };
    },
  };
}
const msg = (chatId, text) => ({
  update_id: 1,
  message: {
    message_id: 7,
    chat: { id: chatId, type: 'private' },
    from: { id: chatId, username: `u${chatId}`, first_name: 'Aziz' },
    text,
  },
});

test('bot buyrug‘i: faqat ulangan chatdan, tugma bilan ham; boshqa buyruqlar e’tiborsiz', async () => {
  const api = fakeApi();
  const dir = tmpDir();
  const seen = [];
  const tg = createTelegram({
    dataDir: dir,
    config: telegramConfig({ TELEGRAM_BOT_TOKEN: TOKEN }),
    fetchFn: api.fetch,
    log: { warn() {} },
    hooks: {
      commands: ['/eslatma'],
      onCommand: async ({ chatId, username, command, args, reply }) => {
        seen.push({ chatId, username, command, args });
        await reply(`ok ${args}`, { inline_keyboard: [] });
      },
    },
  });
  await tg.init();
  const sent = (chatId) => api.of('sendMessage').filter((p) => p.chat_id === chatId);

  // Ulanmagan chat — yo'l-yo'riq, server chaqirilmaydi
  await tg.handleUpdate(msg(401, '/eslatma Namuna'));
  assert.match(sent(401).at(-1).text, /hisobingizga ulang/);
  assert.equal(seen.length, 0);

  const { link } = await tg.linkAccount('sardor');
  await tg.handleUpdate(msg(402, `/start ${link.split('start=')[1]}`));
  assert.match(sent(402).at(-1).text, /\/eslatma/);

  await tg.handleUpdate(msg(402, '/eslatma@TinglovchiBot   Namuna Savdo MChJ '));
  assert.deepEqual(seen.at(-1), {
    chatId: 402,
    username: 'sardor',
    command: '/eslatma',
    args: 'Namuna Savdo MChJ',
  });
  assert.equal(sent(402).at(-1).text, 'ok Namuna Savdo MChJ');
  assert.deepEqual(sent(402).at(-1).reply_markup, { inline_keyboard: [] });

  // Tugma: cmd:/eslatma #hash
  await tg.handleUpdate({
    update_id: 2,
    callback_query: {
      id: 'q1',
      data: 'cmd:/eslatma #ab12cd34',
      message: { message_id: 9, chat: { id: 402 } },
    },
  });
  assert.equal(seen.at(-1).args, '#ab12cd34');
  assert.ok(api.of('answerCallbackQuery').some((p) => p.callback_query_id === 'q1'));

  // Ro'yxatda yo'q buyruq — jim
  const before = seen.length;
  const n = api.calls.length;
  await tg.handleUpdate(msg(402, '/boshqa'));
  assert.equal(seen.length, before);
  assert.equal(api.calls.length, n);

  // Server xatosi — foydalanuvchiga qisqa xabar
  const broken = createTelegram({
    dataDir: dir,
    config: telegramConfig({ TELEGRAM_BOT_TOKEN: TOKEN }),
    fetchFn: api.fetch,
    log: { warn() {} },
    hooks: {
      commands: ['/eslatma'],
      onCommand: async () => {
        throw new Error('disk');
      },
    },
  });
  await broken.init();
  await broken.handleUpdate(msg(402, '/eslatma'));
  assert.match(sent(402).at(-1).text, /Xato yuz berdi/);
  await broken.stop();
  await tg.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- Server: to'liq oqim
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

describe('server: uchrashuv oldidan eslatma', () => {
  const PORT = 4861;
  const MOCK = 4863;
  const BASE = `http://127.0.0.1:${PORT}`;
  const ORIGIN = { Origin: BASE };
  const api = fakeApi();
  const queue = [];
  let mock;
  let child;
  let dataDir;
  const json = (method, url, body) =>
    fetch(BASE + url, {
      method,
      headers: { ...ORIGIN, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const to = (chatId) => api.of('sendMessage').filter((p) => p.chat_id === chatId);

  async function readyMeeting() {
    const { meeting } = await (await json('POST', '/api/meetings', {})).json();
    await fetch(`${BASE}/api/meetings/${meeting.id}/chunk?seg=1&seq=0&startMs=0&t=5000`, {
      method: 'POST',
      headers: { ...ORIGIN, 'Content-Type': 'audio/webm' },
      body: Buffer.alloc(4000, 1),
    });
    await json('POST', `/api/meetings/${meeting.id}/finish`, { durationMs: 5000 });
    await until(
      async () =>
        (await (await fetch(`${BASE}/api/meetings/${meeting.id}`)).json()).meeting.status ===
        'ready',
      'tahlil tayyor',
    );
    return meeting.id;
  }

  before(async () => {
    mock = await new Promise((resolve) => {
      const srv = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const method = req.url.split('/').pop();
          const out =
            method === 'getUpdates'
              ? { ok: true, result: queue.splice(0) }
              : api.handle(method, JSON.parse(body || '{}'));
          setTimeout(
            () => {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify(out));
            },
            method === 'getUpdates' && !out.result.length ? 100 : 0,
          );
        });
      });
      srv.listen(MOCK, '127.0.0.1', () => resolve(srv));
    });
    dataDir = tmpDir();
    const s = startServer(
      {
        SUHBAT_DEMO: '1',
        SUHBAT_DATA_DIR: dataDir,
        TASK_REMINDER_MINUTES: '0',
        TELEGRAM_BOT_TOKEN: TOKEN,
        TELEGRAM_API_BASE: `http://127.0.0.1:${MOCK}`,
      },
      PORT,
    );
    child = s.child;
    await s.ready;
  });
  after(async () => {
    await new Promise((resolve) => {
      child.removeAllListeners('exit');
      child.on('exit', resolve);
      child.kill();
    });
    mock.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  test('mijozlar ro‘yxati, eslatma, /eslatma buyrug‘i va tugmasi', async () => {
    assert.deepEqual(await (await fetch(`${BASE}/api/clients`)).json(), { clients: [] });
    const id1 = await readyMeeting();
    const id2 = await readyMeeting();

    const { clients } = await (await fetch(`${BASE}/api/clients`)).json();
    assert.equal(clients.length, 1);
    assert.equal(clients[0].key, 'namuna savdo');
    assert.equal(clients[0].meetings, 2);

    const r = await fetch(`${BASE}/api/brief?client=${encodeURIComponent('namuna')}`);
    assert.equal(r.status, 200);
    const { brief } = await r.json();
    assert.equal(brief.counts.meetings, 2);
    assert.deepEqual(new Set(brief.meetings.map((m) => m.id)), new Set([id1, id2]));
    assert.ok(brief.agreed.length > 0);
    assert.ok(brief.promises.length > 0);
    assert.ok(brief.open.length > 0);
    // Ikki suhbat bir xil tahlilga ega: kelishuvlar takrorlanmaydi
    assert.equal(new Set(brief.agreed.map((d) => d.text)).size, brief.agreed.length);

    // Vazifa bajarildi deb belgilansa — va'dalardan chiqadi
    const task = brief.promises[0];
    const p = await json('PATCH', `/api/meetings/${task.meetingId}/tasks/${task.id}`, {
      done: true,
    });
    assert.equal(p.status, 200);
    const after = (await (await fetch(`${BASE}/api/brief?client=namuna`)).json()).brief;
    assert.ok(!after.promises.some((t) => t.id === task.id && t.meetingId === task.meetingId));
    assert.equal(after.counts.done, brief.counts.done + 1);

    assert.equal((await fetch(`${BASE}/api/brief?client=boshqa`)).status, 404);
    assert.equal((await fetch(`${BASE}/api/brief`)).status, 404);

    // Telegram: hisobni ulash, nomsiz /eslatma — tugmalar, tugma — eslatma
    const { link } = await (await json('POST', '/api/telegram/link')).json();
    queue.push(msg(801, `/start ${link.split('start=')[1]}`));
    await until(() => to(801).some((x) => /Hisobingiz ulandi/.test(x.text)), 'ulandi');

    queue.push(msg(801, '/eslatma'));
    const pick = await until(
      () => to(801).find((x) => /Qaysi mijoz/.test(x.text)),
      'mijoz tanlash',
    );
    const button = pick.reply_markup.inline_keyboard[0][0];
    assert.match(button.text, /Namuna Savdo/);
    assert.equal(button.callback_data, `cmd:/eslatma #${clientHash('namuna savdo')}`);

    queue.push({
      update_id: 5,
      callback_query: {
        id: 'cb1',
        data: button.callback_data,
        message: { message_id: 3, chat: { id: 801 } },
      },
    });
    const text = await until(
      () => to(801).find((x) => /<b>Uchrashuv oldidan:/.test(x.text)),
      'eslatma',
    );
    assert.match(text.text, /Namuna Savdo/);
    assert.match(text.text, /jami 2 ta suhbat/);
    assert.match(text.text, /\?eslatma=namuna%20savdo/);

    queue.push(msg(801, '/eslatma Yo‘q kompaniya'));
    await until(() => to(801).some((x) => /nomli mijoz topilmadi/.test(x.text)), 'topilmadi');

    queue.push(msg(801, '/eslatma namuna savdo mchj'));
    await until(
      () => to(801).filter((x) => /<b>Uchrashuv oldidan:/.test(x.text)).length === 2,
      'nom bilan eslatma',
    );
  });
});

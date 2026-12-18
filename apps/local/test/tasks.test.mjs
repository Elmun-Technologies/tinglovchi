// Vazifa holatini kuzatish: muddatni tushunish, holatlar, Telegram'dagi «bajarildi» tugmasi va
// serverdagi to'liq oqim (ro'yxat, belgilash, muddat, nazorat, eslatma). Haqiqiy Telegram'ga so'rov ketmaydi.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseDeadline,
  listTasks,
  updateTask,
  reminderDue,
  dueLabel,
  taskId,
  localDate,
} from '../lib/tasks.mjs';
import { createTelegram, telegramConfig, taskKeyboard } from '../lib/telegram.mjs';
import { DEMO_ANALYSIS } from '../lib/demo.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '..', 'server.mjs');
const TOKEN = '123456:TEST-token';
const TZ = 300; // Toshkent
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'suhbat-tasks-'));
const until = async (fn, what) => {
  for (let i = 0; i < 100; i++) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`kutilmadi: ${what}`);
};

// ---------------------------------------------------------------- Muddatni tushunish
test('muddat matni sanaga aylanadi (suhbat kuniga nisbatan, Toshkent vaqti)', () => {
  const at = '2026-12-17T05:00:00Z'; // payshanba, 10:00 Toshkent
  const cases = {
    Juma: '2026-12-18',
    Payshanba: '2026-12-24', // bugungi kun nomi — keyingi hafta
    'dushanba kuni': '2026-12-21',
    'Kelasi hafta boshi (taxminan)': '2026-12-21',
    ertaga: '2026-12-18',
    bugun: '2026-12-17',
    '3 kun ichida': '2026-12-20',
    'ikki hafta': '2026-12-31',
    '25-dekabr': '2026-12-25',
    10.01: '2027-01-10', // o'tib ketgan sana — keyingi yil
    '2027-01-10': '2027-01-10',
    'oy oxirigacha': '2026-12-31',
    'hafta oxirigacha': '2026-12-18',
  };
  for (const [text, want] of Object.entries(cases))
    assert.equal(parseDeadline(text, at, TZ), want, text);
  for (const text of ['Belgilanmagan', '', 'Keyingi uchrashuvgacha', '30-fevral', null])
    assert.equal(parseDeadline(text, at, TZ), null, String(text));
  // Kech kechqurun (UTC bo'yicha hali 16-dekabr) yozilgan suhbat — Toshkentda allaqachon 17-dekabr.
  assert.equal(parseDeadline('ertaga', '2026-12-16T20:30:00Z', TZ), '2026-12-18');
});

// ---------------------------------------------------------------- Holatlar
const meetingAt = '2026-12-17T05:00:00Z';
const day = (iso, h = 10) => Date.parse(`${iso}T${String(h - 5).padStart(2, '0')}:00:00Z`);

test('vazifalar holati: ochiq → muddat yaqin → muddati o‘tdi; bajarildi; qo‘lda muddat', () => {
  const meeting = { id: 'm', createdAt: meetingAt };
  const tasks = listTasks(meeting, DEMO_ANALYSIS, { now: day('2026-12-17'), offsetMin: TZ });
  assert.ok(tasks.length >= 3);
  const ids = new Set(tasks.map((t) => t.id));
  assert.equal(ids.size, tasks.length, 'id takrorlanmaydi');
  // id nomga bog'liq: tahlil qayta o'qilsa ham o'zgarmaydi
  assert.equal(
    taskId({ kind: 'task', title: '  Dizayn  MAKETINI ' }),
    taskId({ kind: 'task', title: 'dizayn maketini' }),
  );

  const friday = tasks.find((t) => t.due === '2026-12-18');
  assert.ok(friday, 'Juma muddatli vazifa bor');
  assert.equal(friday.state, 'soon');
  assert.equal(friday.daysLeft, 1);
  assert.equal(friday.dueSource, 'parsed');
  assert.equal(dueLabel(friday), '18.12');

  const later = listTasks(meeting, DEMO_ANALYSIS, { now: day('2026-12-20'), offsetMin: TZ });
  assert.equal(later.find((t) => t.id === friday.id).state, 'overdue');
  assert.equal(later.find((t) => t.id === friday.id).daysLeft, -2);

  updateTask(meeting, friday.id, { done: true }, 'nazir', day('2026-12-19'));
  const done = listTasks(meeting, DEMO_ANALYSIS, { now: day('2026-12-20'), offsetMin: TZ }).find(
    (t) => t.id === friday.id,
  );
  assert.equal(done.state, 'done');
  assert.equal(done.doneBy, 'nazir');
  assert.ok(done.doneAt);

  // Qayta ochish va qo'lda muddat
  updateTask(meeting, friday.id, { done: false, due: '2026-12-30' }, 'nazir');
  const moved = listTasks(meeting, DEMO_ANALYSIS, { now: day('2026-12-20'), offsetMin: TZ }).find(
    (t) => t.id === friday.id,
  );
  assert.equal(moved.done, false);
  assert.equal(moved.doneAt, null);
  assert.equal(moved.due, '2026-12-30');
  assert.equal(moved.dueSource, 'manual');
  assert.equal(moved.state, 'open');
  assert.throws(() => updateTask(meeting, friday.id, { due: '30.12.2026' }), /YYYY-MM-DD/);
  assert.throws(() => updateTask(meeting, friday.id, { due: '2026-02-30' }), /YYYY-MM-DD/);
  // Qo'lda muddatni olib tashlash — tahlildagi muddatga qaytadi
  updateTask(meeting, friday.id, { due: null }, 'nazir');
  assert.equal(
    listTasks(meeting, DEMO_ANALYSIS, { now: day('2026-12-17'), offsetMin: TZ }).find(
      (t) => t.id === friday.id,
    ).dueSource,
    'parsed',
  );
});

test('eslatma: muddatdan bir kun oldin, ertalab 9 dan keyin, bitta muddat uchun bir marta', () => {
  const meeting = { id: 'm', createdAt: meetingAt };
  const at = (iso, h) => listTasks(meeting, DEMO_ANALYSIS, { now: day(iso, h), offsetMin: TZ });
  const pick = (list) => list.find((t) => t.due === '2026-12-18');
  const opts = (iso, h) => ({ now: day(iso, h), offsetMin: TZ });
  assert.equal(reminderDue(pick(at('2026-12-17', 8)), {}, opts('2026-12-17', 8)), false); // erta
  assert.equal(reminderDue(pick(at('2026-12-17', 10)), {}, opts('2026-12-17', 10)), true);
  assert.equal(
    reminderDue(pick(at('2026-12-17', 10)), { reminded: '2026-12-18' }, opts('2026-12-17', 10)),
    false,
  );
  assert.equal(reminderDue(pick(at('2026-12-16', 10)), {}, opts('2026-12-16', 10)), false); // 2 kun
  assert.equal(
    reminderDue({ ...pick(at('2026-12-17', 10)), done: true }, {}, opts('2026-12-17', 10)),
    false,
  );
  // Muddat o'zgarsa — yangi muddat uchun yana eslatiladi
  const t = pick(at('2026-12-17', 10));
  updateTask(meeting, t.id, { due: '2026-12-25' });
  assert.equal(meeting.tasks[t.id].reminded, undefined);
  assert.equal(localDate(day('2026-12-17', 23), TZ), '2026-12-17');
});

// ---------------------------------------------------------------- Telegram: tugma
function fakeApi() {
  const calls = [];
  let n = 0;
  const handle = (method, params) => {
    calls.push({ method, params });
    if (method === 'getMe') return { ok: true, result: { id: 1, username: 'TinglovchiBot' } };
    if (method === 'sendMessage') return { ok: true, result: { message_id: ++n } };
    if (method === 'getUpdates') return { ok: true, result: [] };
    return { ok: true, result: true };
  };
  return {
    calls,
    of: (m) => calls.filter((c) => c.method === m).map((c) => c.params),
    handle,
    fetch: async (url, init) => {
      const out = handle(url.split('/').pop(), JSON.parse(init.body || '{}'));
      return { status: 200, json: async () => out };
    },
  };
}
const callback = (chatId, data, markup) => ({
  update_id: 1,
  callback_query: {
    id: `cb${chatId}`,
    data,
    from: { id: chatId },
    message: { message_id: 9, chat: { id: chatId, type: 'private' }, reply_markup: markup },
  },
});

test('tugmalar: raqamli, 64 baytdan oshmaydi; bajarilganlar ✅', () => {
  const id = '2026-12-17_10-00_a1b2c3';
  const items = Array.from({ length: 7 }, (_, i) => ({
    id: taskId({ kind: 'task', title: `v${i}` }),
  }));
  const kb = taskKeyboard(id, items, new Set([items[1].id]));
  assert.deepEqual(
    kb.inline_keyboard.map((r) => r.length),
    [5, 2],
  );
  assert.equal(kb.inline_keyboard[0][0].text, '☐ 1');
  assert.equal(kb.inline_keyboard[0][1].text, '✅ 2');
  for (const b of kb.inline_keyboard.flat()) assert.ok(Buffer.byteLength(b.callback_data) <= 64);
});

test('«bajarildi» tugmasi faqat vazifa yuborilgan chatda ishlaydi', async () => {
  const api = fakeApi();
  const dir = tmpDir();
  const toggled = [];
  const bot = createTelegram({
    dataDir: dir,
    config: telegramConfig({ TELEGRAM_BOT_TOKEN: TOKEN }),
    fetchFn: api.fetch,
    log: { warn() {} },
    hooks: {
      onTaskToggle: async ({ meetingId, taskId: t, chatId }) => {
        if (!bot.isRecipient(meetingId, 'sardor', chatId))
          return { ok: false, error: 'Bu vazifa sizga yuborilmagan' };
        toggled.push(t);
        return { ok: true, done: toggled.length % 2 === 1 };
      },
    },
  });
  await bot.init();
  const mid = '2026-12-17_10-00_a1b2c3';
  const tid = taskId({ kind: 'task', title: 'Tijorat taklifini yuborish' });
  const markup = taskKeyboard(mid, [{ id: tid }]);

  // Sardor botni ochgan, vazifa unga to'g'ridan-to'g'ri ketadi va u «oluvchi» sifatida eslab qolinadi.
  await bot.handleUpdate({
    update_id: 1,
    message: {
      message_id: 1,
      text: '/start',
      chat: { id: 501, type: 'private' },
      from: { id: 501, username: 'sardor_dev' },
    },
  });
  const r = await bot.deliver({
    username: 'sardor_dev',
    text: 'vazifa',
    markup,
    meta: { meetingId: mid, owner: 'sardor' },
  });
  assert.equal(r.status, 'sent');
  assert.deepEqual(api.of('sendMessage').at(-1).reply_markup, markup);
  assert.ok(bot.isRecipient(mid, 'sardor', 501));
  assert.deepEqual(bot.recipientChats(mid, 'sardor'), [501]);

  // Begona chat — rad etiladi, belgi o'zgarmaydi
  await bot.handleUpdate(callback(900, `t:${mid}:${tid}`, markup));
  assert.equal(toggled.length, 0);
  assert.equal(api.of('answerCallbackQuery').at(-1).text, 'Bu vazifa sizga yuborilmagan');

  // Soxta/buzilgan ma'lumot — e'tiborsiz
  await bot.handleUpdate(callback(501, 't:../../etc:zzz', markup));
  assert.equal(toggled.length, 0);

  // Egasi bosadi — bajarildi, tugma ✅ ga aylanadi; yana bossa — qaytadi
  await bot.handleUpdate(callback(501, `t:${mid}:${tid}`, markup));
  assert.deepEqual(toggled, [tid]);
  assert.equal(api.of('answerCallbackQuery').at(-1).text, 'Bajarildi ✓');
  const edit = api.of('editMessageReplyMarkup').at(-1);
  assert.equal(edit.chat_id, 501);
  assert.equal(edit.reply_markup.inline_keyboard[0][0].text, '✅ 1');
  await bot.handleUpdate(callback(501, `t:${mid}:${tid}`, edit.reply_markup));
  assert.equal(api.of('answerCallbackQuery').at(-1).text, 'Ochiq deb qaytarildi');
  assert.equal(
    api.of('editMessageReplyMarkup').at(-1).reply_markup.inline_keyboard[0][0].text,
    '☐ 1',
  );

  // /stop — oluvchilik ham o'chadi
  await bot.handleUpdate({
    update_id: 2,
    message: {
      message_id: 2,
      text: '/stop',
      chat: { id: 501, type: 'private' },
      from: { id: 501, username: 'sardor_dev' },
    },
  });
  assert.equal(bot.isRecipient(mid, 'sardor', 501), false);
  await bot.stop();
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
const stop = (child) =>
  new Promise((resolve) => {
    child.removeAllListeners('exit');
    child.on('exit', resolve);
    child.kill();
  });

describe('server: vazifa holati', () => {
  const PORT = 4821;
  const BASE = `http://127.0.0.1:${PORT}`;
  const ORIGIN = { Origin: BASE };
  const api = fakeApi();
  const queue = [];
  let mock;
  let child;
  let dataDir;
  // Soat 12:00 bo'ladigan «mahalliy vaqt» — eslatma (9:00 dan keyin) har doim ishlaydi.
  const OFFSET = (((12 - new Date().getUTCHours()) * 60 + 720) % 1440) - 720;
  const today = localDate(Date.now(), OFFSET);
  const plus = (n) => new Date(Date.parse(today) + n * 86_400_000).toISOString().slice(0, 10);
  const json = (method, url, body) =>
    fetch(BASE + url, {
      method,
      headers: { ...ORIGIN, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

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
      srv.listen(4823, '127.0.0.1', () => resolve(srv));
    });
    dataDir = tmpDir();
    const s = startServer(
      {
        SUHBAT_DEMO: '1',
        SUHBAT_DATA_DIR: dataDir,
        SUHBAT_TZ_OFFSET_MIN: String(OFFSET),
        TASK_REMINDER_MINUTES: '0.01',
        TELEGRAM_BOT_TOKEN: TOKEN,
        TELEGRAM_API_BASE: 'http://127.0.0.1:4823',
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

  test('ro‘yxat, belgilash, muddat, nazorat; Telegram tugmasi va eslatma', async () => {
    const { meeting } = await (await json('POST', '/api/meetings', {})).json();
    const id = meeting.id;
    assert.equal((await fetch(`${BASE}/api/meetings/${id}/tasks`)).status, 409);
    await fetch(`${BASE}/api/meetings/${id}/chunk?seg=1&seq=0&startMs=0&t=5000`, {
      method: 'POST',
      headers: { ...ORIGIN, 'Content-Type': 'audio/webm' },
      body: Buffer.alloc(4000, 1),
    });
    await json('POST', `/api/meetings/${id}/finish`, { durationMs: 5000 });
    await until(
      async () =>
        (await (await fetch(`${BASE}/api/meetings/${id}`)).json()).meeting.status === 'ready',
      'tahlil',
    );

    const list = await (await fetch(`${BASE}/api/meetings/${id}/tasks`)).json();
    assert.equal(list.canEdit, true);
    const sardorTask = list.tasks.find((t) => t.owner === 'Sardor');
    assert.ok(sardorTask);
    const other = list.tasks.find((t) => t.owner !== 'Sardor');

    // Qo'lda: bajarildi + muddat
    let res = await json('PATCH', `/api/meetings/${id}/tasks/${other.id}`, { done: true });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).tasks.find((t) => t.id === other.id).state, 'done');
    res = await json('PATCH', `/api/meetings/${id}/tasks/${other.id}`, { due: 'ertaga' });
    assert.equal(res.status, 400);
    assert.equal(
      (await json('PATCH', `/api/meetings/${id}/tasks/0000000000`, { done: true })).status,
      404,
    );
    // Muddati o'tgan qilib qo'yamiz — nazoratda birinchi turadi
    res = await json('PATCH', `/api/meetings/${id}/tasks/${sardorTask.id}`, { due: plus(-2) });
    assert.equal((await res.json()).tasks.find((t) => t.id === sardorTask.id).state, 'overdue');

    const board = await (await fetch(`${BASE}/api/tasks`)).json();
    assert.equal(board.counts.done, 1);
    assert.equal(board.counts.overdue, 1);
    assert.equal(board.tasks[0].id, sardorTask.id);
    assert.equal(board.tasks[0].meetingId, id);
    assert.equal(board.tasks[0].canEdit, true);
    assert.ok(!board.tasks.some((t) => t.id === other.id), 'bajarilganlar ro‘yxatda emas');

    // Telegram: Sardor botni ochgan, vazifalar tugmalar bilan ketadi
    queue.push({
      update_id: 1,
      message: {
        message_id: 1,
        text: '/start',
        chat: { id: 501, type: 'private' },
        from: { id: 501, username: 'sardor_dev' },
      },
    });
    await until(() => api.of('sendMessage').some((s) => s.chat_id === 501), 'salom');
    const tg = await (await fetch(`${BASE}/api/meetings/${id}/telegram`)).json();
    const key = tg.recipients.find((r) => r.owner === 'Sardor').key;
    const sent = await (
      await json('POST', `/api/meetings/${id}/telegram`, {
        recipients: [{ key, username: 'sardor_dev' }],
      })
    ).json();
    assert.equal(sent.results[0].status, 'sent');
    const msg = api.of('sendMessage').at(-1);
    assert.match(msg.text, /Bajarilgan vazifa raqamini/);
    const button = msg.reply_markup.inline_keyboard
      .flat()
      .find((b) => b.callback_data === `t:${id}:${sardorTask.id}`);
    assert.ok(button, 'vazifa tugmasi bor');

    // Begona chat bosa olmaydi
    queue.push(callback(900, button.callback_data, msg.reply_markup));
    await until(
      () => api.of('answerCallbackQuery').some((a) => a.callback_query_id === 'cb900'),
      'begona',
    );
    assert.equal(
      (await (await fetch(`${BASE}/api/meetings/${id}/tasks`)).json()).tasks.find(
        (t) => t.id === sardorTask.id,
      ).done,
      false,
    );
    // Sardor bosadi — rahbar ekranida bajarildi
    queue.push(callback(501, button.callback_data, msg.reply_markup));
    const done = await until(async () => {
      const t = (await (await fetch(`${BASE}/api/meetings/${id}/tasks`)).json()).tasks.find(
        (x) => x.id === sardorTask.id,
      );
      return t.done && t;
    }, 'Telegram belgisi');
    assert.equal(done.doneBy, 'telegram:501');
    assert.equal((await (await fetch(`${BASE}/api/tasks`)).json()).counts.overdue, 0);

    // Eslatma: qayta ochamiz, muddat — ertaga; server o'zi Sardorga bir marta eslatadi
    await json('PATCH', `/api/meetings/${id}/tasks/${sardorTask.id}`, {
      done: false,
      due: plus(1),
    });
    const reminder = await until(
      () => api.of('sendMessage').find((s) => s.chat_id === 501 && /Ertaga muddat/.test(s.text)),
      'eslatma',
    );
    assert.equal(reminder.reply_markup.inline_keyboard[0][0].callback_data, button.callback_data);
    await new Promise((r) => setTimeout(r, 1500)); // yana bir necha tekshiruv o'tadi
    assert.equal(
      api.of('sendMessage').filter((s) => s.chat_id === 501 && /Ertaga muddat/.test(s.text)).length,
      1,
    );
    const saved = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'suhbatlar', id, 'meeting.json'), 'utf8'),
    );
    assert.equal(saved.tasks[sardorTask.id].reminded, plus(1));
  });
});

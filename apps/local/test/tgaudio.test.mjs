// Telegram botga audio: hisobni ulash havolasi, xabardagi audioni tanish, yuklab olish chegarasi,
// natija xabari va serverdagi to'liq oqim (ulash → ovozli xabar → xulosa va vazifalar botga).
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
  audioFromMessage,
  createTelegram,
  formatDigest,
  telegramConfig,
  TG_MAX_FILE_BYTES,
} from '../lib/telegram.mjs';
import { listTasks } from '../lib/tasks.mjs';
import { DEMO_ANALYSIS } from '../lib/demo.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '..', 'server.mjs');
const TOKEN = '123456:TEST-token';
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'suhbat-tgaudio-'));
const until = async (fn, what) => {
  for (let i = 0; i < 150; i++) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`kutilgan holat bo‘lmadi: ${what}`);
};
const msg = (chatId, extra) => ({
  update_id: 1,
  message: {
    message_id: 7,
    chat: { id: chatId, type: 'private' },
    from: { id: chatId, username: `u${chatId}`, first_name: 'Aziz' },
    ...extra,
  },
});
const voice = (size = 3000) => ({
  voice: { file_id: 'VOICE1', duration: 5, mime_type: 'audio/ogg', file_size: size },
});

test('xabardagi audio taniladi', () => {
  assert.deepEqual(audioFromMessage(voice()), {
    fileId: 'VOICE1',
    name: 'Ovozli xabar.ogg',
    ext: 'ogg',
    size: 3000,
    durationMs: 5000,
  });
  const mp3 = audioFromMessage({
    document: { file_id: 'D', file_name: 'Uchrashuv.MP3', mime_type: 'application/octet-stream' },
  });
  assert.equal(mp3.ext, 'mp3');
  assert.equal(audioFromMessage({ audio: { file_id: 'A', mime_type: 'audio/x-m4a' } }).ext, 'm4a');
  assert.equal(audioFromMessage({ audio: { file_id: 'A', file_name: 'x.opus' } }).ext, 'ogg');
  assert.deepEqual(
    audioFromMessage({
      document: { file_id: 'P', file_name: 'kp.pdf', mime_type: 'application/pdf' },
    }),
    { unsupported: true },
  );
  assert.deepEqual(audioFromMessage({ video: { file_id: 'V' } }), { unsupported: true });
  assert.equal(audioFromMessage({ text: 'salom' }), null);
});

test('natija xabari: xulosa, qarorlar, vazifalar, havola; 4096 belgidan oshmaydi', () => {
  const meeting = { createdAt: '2026-12-17T05:00:00Z' };
  const tasks = listTasks(meeting, DEMO_ANALYSIS);
  const text = formatDigest({
    title: 'Mijoz <bilan> uchrashuv',
    createdAt: meeting.createdAt,
    analysis: DEMO_ANALYSIS,
    tasks,
    url: 'https://app.example.uz/m/x/presentation.html',
  });
  assert.match(text, /<b>Mijoz &lt;bilan&gt; uchrashuv<\/b>/);
  assert.match(text, new RegExp(`Vazifalar \\(${tasks.length}\\)`));
  assert.match(text, /☐ 1\. /);
  assert.match(text, /<a href="https:\/\/app\.example\.uz\/m\/x\/presentation\.html">/);
  const many = Array.from({ length: 40 }, (_, i) => ({
    id: String(i).padStart(10, '0'),
    title: 'Juda uzun vazifa nomi '.repeat(8) + i,
    owner: 'Sardor',
    kind: 'task',
  }));
  const big = formatDigest({ analysis: DEMO_ANALYSIS, tasks: many, url: 'https://x.uz' });
  assert.ok(big.length <= 4096, `uzunlik ${big.length}`);
  assert.match(big, /…/);
  assert.match(big, /saytda ochish/);
  assert.match(formatDigest({ analysis: {}, tasks: [] }), /vazifa chiqmadi/);
});

function fakeApi(fileBytes = Buffer.alloc(3000, 1)) {
  const calls = [];
  const handle = (method, params) => {
    calls.push({ method, params });
    if (method === 'getMe') return { ok: true, result: { id: 1, username: 'TinglovchiBot' } };
    if (method === 'getFile')
      return {
        ok: true,
        result: {
          file_id: params.file_id,
          file_path: 'voice/file_1.oga',
          file_size: fileBytes.length,
        },
      };
    if (method === 'getUpdates') return { ok: true, result: [] };
    return { ok: true, result: { message_id: calls.length } };
  };
  return {
    calls,
    of: (m) => calls.filter((c) => c.method === m).map((c) => c.params),
    handle,
    fileBytes,
    fetch: async (url, init = {}) => {
      if (url.includes('/file/bot'))
        return {
          ok: true,
          status: 200,
          body: [fileBytes.subarray(0, 1000), fileBytes.subarray(1000)],
        };
      const out = handle(url.split('/').pop(), JSON.parse(init.body || '{}'));
      return { ok: true, status: 200, json: async () => out };
    },
  };
}

test('ulash havolasi: bir martalik, hisobga bog‘laydi; ulanmagan chatdan audio qabul qilinmaydi', async () => {
  const api = fakeApi();
  const dir = tmpDir();
  const got = [];
  const bot = createTelegram({
    dataDir: dir,
    config: telegramConfig({ TELEGRAM_BOT_TOKEN: TOKEN }),
    fetchFn: api.fetch,
    log: { warn() {} },
    hooks: { onAudio: async (x) => got.push(x) },
  });
  await bot.init();
  const sent = (chatId) =>
    api
      .of('sendMessage')
      .filter((p) => p.chat_id === chatId)
      .map((p) => p.text)
      .join('\n');

  // Ulanmagan chat
  await bot.handleUpdate(msg(301, voice()));
  assert.match(sent(301), /avval botni tinglovchi hisobingizga ulang/);
  assert.equal(got.length, 0);

  const { link } = await bot.linkAccount('sardor');
  const token = link.match(/start=(acc_[\w-]+)$/)[1];
  assert.match(link, /^https:\/\/t\.me\/tinglovchibot\?start=acc_/);
  await bot.handleUpdate(msg(301, { text: `/start ${token}` }));
  assert.match(sent(301), /Hisobingiz ulandi/);
  assert.equal(bot.accountOf(301), 'sardor');
  assert.equal(bot.accountChat('sardor').name, '@u301');
  // Havola ikkinchi marta ishlamaydi
  await bot.handleUpdate(msg(302, { text: `/start ${token}` }));
  assert.match(sent(302), /eskirgan/);
  assert.equal(bot.accountOf(302), null);

  // 20 MB dan katta — serverga bormaydi
  await bot.handleUpdate(msg(301, voice(TG_MAX_FILE_BYTES + 1)));
  assert.match(sent(301), /20 MB gacha/);
  await bot.handleUpdate(msg(301, { video: { file_id: 'V' } }));
  assert.match(sent(301), /Bu turdagi faylni qabul qila olmayman/);
  assert.equal(got.length, 0);

  await bot.handleUpdate(msg(301, voice()));
  assert.equal(got.length, 1);
  assert.equal(got[0].username, 'sardor');
  assert.equal(got[0].media.fileId, 'VOICE1');

  // Yuklab olish: chegaradan oshsa fayl qolmaydi
  const dest = path.join(dir, 'a.ogg');
  assert.equal(await bot.downloadFile('VOICE1', dest), 3000);
  assert.equal(fs.statSync(dest).size, 3000);
  await assert.rejects(
    bot.downloadFile('VOICE1', path.join(dir, 'b.ogg'), 1500),
    (e) => e.code === 413,
  );
  assert.ok(!fs.existsSync(path.join(dir, 'b.ogg')));

  // Qayta yuklanganda bog'lanish saqlanadi; /stop uzadi
  await bot.stop();
  const again = createTelegram({
    dataDir: dir,
    config: telegramConfig({ TELEGRAM_BOT_TOKEN: TOKEN }),
    fetchFn: api.fetch,
    log: { warn() {} },
  });
  assert.equal(again.accountOf(301), 'sardor');
  await again.handleUpdate(msg(301, { text: '/stop' }));
  assert.equal(again.accountOf(301), null);
  await again.stop();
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

describe('server: botga audio', () => {
  const PORT = 4851;
  const MOCK = 4853;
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

  before(async () => {
    mock = await new Promise((resolve) => {
      const srv = http.createServer((req, res) => {
        if (req.url.startsWith('/file/bot')) {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          return res.end(api.fileBytes);
        }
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

  test('ulash → ovozli xabar → xulosa va vazifalar botga; tugma ishlaydi', async () => {
    let st = await (await fetch(`${BASE}/api/telegram/link`)).json();
    assert.deepEqual(st, {
      enabled: true,
      bot: 'tinglovchibot',
      linked: null,
      weekly: { on: true, day: 1, hour: 9 },
    });
    const { link } = await (await json('POST', '/api/telegram/link')).json();
    const token = link.match(/start=(acc_[\w-]+)$/)[1];

    // Ulanmagan chatdan kelgan audio — yo'l-yo'riq
    queue.push(msg(702, voice()));
    await until(() => to(702).some((p) => /hisobingizga ulang/.test(p.text)), 'yo‘l-yo‘riq');

    queue.push(msg(701, { text: `/start ${token}` }));
    await until(() => to(701).some((p) => /Hisobingiz ulandi/.test(p.text)), 'ulandi');
    st = await (await fetch(`${BASE}/api/telegram/link`)).json();
    assert.equal(st.linked.name, '@u701');

    queue.push(msg(701, voice()));
    await until(() => to(701).some((p) => /Qabul qilindi/.test(p.text)), 'qabul');
    const digest = await until(
      () => to(701).find((p) => /Vazifalar \(\d+\)/.test(p.text)),
      'natija',
    );
    assert.match(digest.text, /\/m\/[^/]+\/presentation\.html/);
    assert.equal(digest.parse_mode, 'HTML');
    const button = digest.reply_markup.inline_keyboard[0][0];
    assert.match(button.callback_data, /^t:[\w-]+:[a-f0-9]{10}$/);

    const { meetings } = await (await fetch(`${BASE}/api/state`)).json();
    const m = meetings.find((x) => x.source === 'telegram');
    assert.ok(m, 'Telegram’dan kelgan suhbat ro‘yxatda');
    assert.equal(m.status, 'ready');
    assert.equal(m.note, 'Ovozli xabar.ogg');

    // Yozuvni yuborgan hisob vazifani Telegram'da belgilay oladi
    queue.push({
      update_id: 2,
      callback_query: {
        id: 'cb1',
        data: button.callback_data,
        from: { id: 701 },
        message: {
          message_id: 9,
          chat: { id: 701, type: 'private' },
          reply_markup: digest.reply_markup,
        },
      },
    });
    await until(() => api.of('answerCallbackQuery').some((p) => p.text === 'Bajarildi ✓'), 'belgi');
    const taskId = button.callback_data.split(':')[2];
    const tasks = await (await fetch(`${BASE}/api/meetings/${m.id}/tasks`)).json();
    assert.equal(tasks.tasks.find((t) => t.id === taskId).state, 'done');

    // Boshqa (ulanmagan) chat belgilay olmaydi
    queue.push({
      update_id: 3,
      callback_query: {
        id: 'cb2',
        data: button.callback_data,
        from: { id: 702 },
        message: { message_id: 9, chat: { id: 702, type: 'private' } },
      },
    });
    await until(
      () => api.of('answerCallbackQuery').some((p) => p.callback_query_id === 'cb2'),
      'rad',
    );
    assert.match(
      api.of('answerCallbackQuery').find((p) => p.callback_query_id === 'cb2').text,
      /sizga yuborilmagan/,
    );

    // Uzish
    st = await (await json('DELETE', '/api/telegram/link')).json();
    assert.equal(st.linked, null);
    queue.push(msg(701, voice()));
    await until(() => to(701).some((p) => /hisobingizga ulang/.test(p.text)), 'uzildi');
  });
});

// Haftalik rahbar hisoboti: yuborish vaqti (kun, soat, haftasiga bir marta), hisobot mazmuni
// (ochiq va kechikkan vazifalar, kim nechta, shu haftaning yangi qarorlari), Telegram matni va
// serverdagi to'liq oqim (avtomatik yuborish, /hisobot, o'chirish/yoqish). Haqiqiy Telegram'ga so'rov ketmaydi.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildWeekly,
  formatWeekly,
  periodLabel,
  weeklyConfig,
  weeklyDue,
  weeklyHasNews,
} from '../lib/weekly.mjs';
import { listTasks, localDay } from '../lib/tasks.mjs';
import { DEMO_ANALYSIS } from '../lib/demo.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '..', 'server.mjs');
const TOKEN = '123456:TEST-token';
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'suhbat-weekly-'));
const clone = (x) => JSON.parse(JSON.stringify(x));
const until = async (fn, what) => {
  for (let i = 0; i < 150; i++) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`kutilgan holat bo‘lmadi: ${what}`);
};

test('sozlama va yuborish vaqti: dushanba 9:00 dan keyin, haftasiga bir marta', () => {
  assert.deepEqual(weeklyConfig({}), { enabled: true, day: 1, hour: 9, checkMs: 900_000 });
  const bad = weeklyConfig({ WEEKLY_REPORT_DAY: '9', WEEKLY_REPORT_HOUR: 'x', WEEKLY_REPORT: '0' });
  assert.equal(bad.day, 1);
  assert.equal(bad.hour, 9);
  assert.equal(bad.enabled, false);

  const cfg = { day: 1, hour: 9 };
  // 2026-12-14 — dushanba. Toshkent UTC+5: 04:00Z = 09:00 mahalliy.
  assert.equal(localDay(Date.parse('2026-12-14T04:00:00Z')).getUTCDay(), 1);
  assert.equal(weeklyDue(null, cfg, Date.parse('2026-12-14T03:59:00Z')), null);
  assert.equal(weeklyDue(null, cfg, Date.parse('2026-12-14T04:00:00Z')), '2026-12-14');
  assert.equal(weeklyDue('2026-12-07', cfg, Date.parse('2026-12-14T12:00:00Z')), '2026-12-14');
  assert.equal(weeklyDue('2026-12-14', cfg, Date.parse('2026-12-14T12:00:00Z')), null);
  assert.equal(weeklyDue(null, cfg, Date.parse('2026-12-15T06:00:00Z')), null); // seshanba
  // Yakshanba 23:30 UTC = dushanba 04:30 mahalliy — hali erta
  assert.equal(weeklyDue(null, cfg, Date.parse('2026-12-13T23:30:00Z')), null);
});

test('hisobot: kechikkanlar, kim nechta ochiq, shu hafta bajarilgan va yangi qarorlar', () => {
  const now = Date.parse('2026-12-21T04:00:00Z'); // dushanba 9:00
  const old = clone(DEMO_ANALYSIS);
  old.client = 'Eski Mijoz MChJ';
  old.decisions = [{ decision: 'Eski qaror', status: 'kelishildi' }];
  old.tasks = [{ title: 'Shartnoma yuborish', owner: 'Aziz', deadline: '1-dekabr' }];
  old.deliverables = [];
  old.reviews = [];
  const fresh = clone(DEMO_ANALYSIS);
  fresh.decisions = [
    { decision: 'Payme ulanadi', status: 'kelishildi' },
    { decision: 'Payme  ulanadi', status: 'kelishildi' },
    { decision: 'Click keyinroq', status: 'taklif' },
  ];
  fresh.tasks = [
    { title: 'Demo stend', owner: 'Dilshod', deadline: '30-dekabr' },
    { title: 'Narx hisob-kitobi', owner: 'Aziz', deadline: '25-dekabr' },
  ];
  fresh.deliverables = [];
  fresh.reviews = [];
  const mOld = { id: 'o1', title: 'Eski', createdAt: '2026-11-25T06:00:00Z', tasks: {} };
  const mNew = { id: 'n1', title: 'Yangi', createdAt: '2026-12-17T06:00:00Z', tasks: {} };
  const t = listTasks(mNew, fresh, { now }).find((x) => x.title === 'Narx hisob-kitobi');
  mNew.tasks[t.id] = { done: true, doneAt: '2026-12-19T06:00:00Z' };

  const r = buildWeekly(
    [
      { meeting: mOld, analysis: old },
      { meeting: mNew, analysis: fresh },
    ],
    { now },
  );
  assert.equal(r.from, '2026-12-14');
  assert.equal(r.to, '2026-12-21');
  assert.deepEqual(r.counts, {
    meetings: 1,
    open: 2,
    overdue: 1,
    doneThisWeek: 1,
    decisions: 1,
  });
  assert.equal(r.overdue[0].title, 'Shartnoma yuborish');
  assert.equal(r.overdue[0].client, 'Eski Mijoz MChJ');
  assert.ok(r.overdue[0].daysLeft < 0);
  assert.deepEqual(
    r.byOwner.map((o) => [o.owner, o.open, o.overdue]),
    [
      ['Aziz', 1, 1],
      ['Dilshod', 1, 0],
    ],
  );
  assert.deepEqual(
    r.decisions.map((d) => d.text),
    ['Payme ulanadi'],
  );
  assert.ok(weeklyHasNews(r));
  assert.ok(!weeklyHasNews(buildWeekly([], { now })));

  const text = formatWeekly(r, { url: 'https://app.example/', company: 'A&B' });
  assert.match(text, /Haftalik hisobot · A&amp;B/);
  assert.match(text, /14–21-dekabr/);
  assert.match(text, /Vazifalar: 2 ochiq, 1 kechikkan · shu hafta bajarildi: 1/);
  assert.match(text, /Muddati o‘tgan/);
  assert.match(text, /<b>Aziz<\/b> — Shartnoma yuborish \(\d+ kun o‘tdi, Eski Mijoz MChJ\)/);
  assert.match(text, /Aziz — 1 ta \(1 kechikkan\)/);
  assert.match(text, /Shu hafta kelishildi/);
  assert.match(text, /\/hisobot_off/);
  assert.equal(periodLabel('2026-11-28', '2026-12-05'), '28-noyabr – 5-dekabr');

  const big = {
    ...r,
    overdue: Array.from({ length: 20 }, () => ({ ...r.overdue[0], title: 'x'.repeat(400) })),
    decisions: Array.from({ length: 20 }, () => ({ text: 'y'.repeat(400), client: 'z' })),
  };
  assert.ok(formatWeekly(big, { url: 'https://x.uz/' }).length <= 4096);
});

// ---------------------------------------------------------------- Server: to'liq oqim
function fakeApi() {
  const calls = [];
  return {
    calls,
    of: (m) => calls.filter((c) => c.method === m).map((c) => c.params),
    handle(method, params) {
      calls.push({ method, params });
      if (method === 'getMe') return { ok: true, result: { id: 1, username: 'TinglovchiBot' } };
      return { ok: true, result: { message_id: calls.length } };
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

describe('server: haftalik hisobot', () => {
  const PORT = 4871;
  const MOCK = 4873;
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
  const reports = (chatId) => to(chatId).filter((p) => /Haftalik hisobot<\/b>/.test(p.text));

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
    child = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env,
        SUHBAT_NO_OPEN: '1',
        SUHBAT_PORT: String(PORT),
        SUHBAT_DEMO: '1',
        SUHBAT_DATA_DIR: dataDir,
        TASK_REMINDER_MINUTES: '0',
        TELEGRAM_BOT_TOKEN: TOKEN,
        TELEGRAM_API_BASE: `http://127.0.0.1:${MOCK}`,
        // Bugungi kun, soat 0 dan: server ishga tushgach darhol yuborish vaqti bo'ladi.
        WEEKLY_REPORT_DAY: String(localDay(Date.now()).getUTCDay()),
        WEEKLY_REPORT_HOUR: '0',
        WEEKLY_REPORT_CHECK_MINUTES: '0.01',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    await new Promise((resolve, reject) => {
      child.stdout.on('data', (d) => String(d).includes('ishga tushdi') && resolve());
      child.on('exit', (code) => reject(new Error(`server chiqib ketdi: ${code}`)));
    });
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

  test('avtomatik bir marta, /hisobot, o‘chirish va yoqish', async () => {
    // Tahlil qilingan suhbat (hisobotda aytadigan narsa bo'lsin)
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

    const { report } = await (await fetch(`${BASE}/api/weekly`)).json();
    assert.equal(report.counts.meetings, 1);
    assert.ok(report.counts.open > 0);
    assert.ok(report.counts.decisions > 0);

    const { link } = await (await json('POST', '/api/telegram/link')).json();
    queue.push(msg(901, `/start ${link.split('start=')[1]}`));
    await until(() => reports(901).length === 1, 'avtomatik hisobot');
    const first = reports(901)[0].text;
    assert.match(first, /Suhbatlar: 1 · yangi qarorlar: \d+/);
    assert.match(first, /Shu hafta kelishildi/);
    // Bir kunda ikkinchi marta yuborilmaydi
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(reports(901).length, 1);

    queue.push(msg(901, '/hisobot'));
    await until(() => reports(901).length === 2, '/hisobot');

    queue.push(msg(901, '/hisobot_off'));
    await until(() => to(901).some((p) => /hisobot o‘chirildi/.test(p.text)), 'o‘chirildi');
    let st = await (await fetch(`${BASE}/api/telegram/link`)).json();
    assert.equal(st.weekly.on, false);

    const put = await json('PUT', '/api/telegram/link', { weekly: true });
    assert.equal(put.status, 200);
    assert.equal((await put.json()).weekly.on, true);
    assert.equal((await json('PUT', '/api/telegram/link', { weekly: 'ha' })).status, 400);

    // Ulanmagan chatdan buyruq — yo'l-yo'riq
    queue.push(msg(902, '/hisobot'));
    await until(() => to(902).some((p) => /hisobingizga ulang/.test(p.text)), 'ulanmagan');
    st = await (await fetch(`${BASE}/api/telegram/link`)).json();
    assert.equal(st.weekly.on, true);
  });
});

// Suhbatga savol berish: transkriptni o'qish, javobdagi vaqtlarni haqiqiy qatorlarga bog'lash,
// Claude so'rovining shakli (kesh, effort, savol oxirida) va server oqimi (namuna rejim).
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseTranscript,
  resolveCites,
  cleanQuestion,
  demoAnswer,
  askMeeting,
  MAX_QUESTION,
} from '../lib/ask.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '..', 'server.mjs');
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'suhbat-ask-'));

const TRANSCRIPT = [
  '[00:00:05] Aziz: Assalomu alaykum, boshlaymiz.',
  '[00:06:12] Jasur (mijoz): Narx bo‘yicha: birinchi bosqich 180 million so‘mdan oshmasin.',
  '[00:06:40] Aziz: Tushunarli, taklifni payshanbagacha yuboramiz.',
  'bu qator vaqtsiz — e’tiborsiz qoladi',
  '[01:02:03] Jasur (mijoz): Yetkazib berish masalasini keyin hal qilamiz.',
].join('\n');

test('transkript qatorlari o‘qiladi', () => {
  const lines = parseTranscript(TRANSCRIPT);
  assert.equal(lines.length, 4);
  assert.deepEqual(lines[1], {
    t: 372,
    label: '00:06:12',
    speaker: 'Jasur (mijoz)',
    text: 'Narx bo‘yicha: birinchi bosqich 180 million so‘mdan oshmasin.',
  });
  assert.equal(lines[3].t, 3723);
});

test('javobdagi vaqtlar haqiqiy qatorlarga bog‘lanadi, to‘qilganlari tashlanadi', () => {
  const lines = parseTranscript(TRANSCRIPT);
  const answer =
    'Jasur 180 mln dedi [00:06:12], keyin yana [06:14]. Aziz javob berdi [00:06:40]. ' +
    'To‘qilgan vaqt [00:30:00], noto‘g‘ri [00:06:99], takror [00:06:12].';
  const cites = resolveCites(answer, lines);
  assert.deepEqual(
    cites.map((c) => c.label),
    ['00:06:12', '00:06:40'], // [06:14] → 06:12 qatori (takror), 30:00 da qator yo'q
  );
  assert.equal(cites[0].speaker, 'Jasur (mijoz)');
  assert.match(cites[0].text, /180 million/);
  assert.deepEqual(resolveCites('vaqtsiz javob', lines), []);
});

test('savol tekshiriladi', () => {
  assert.equal(cleanQuestion('  Mijoz   narx haqida\nnima dedi? '), 'Mijoz narx haqida nima dedi?');
  assert.throws(() => cleanQuestion('   '), /Savolni yozing/);
  assert.throws(() => cleanQuestion('a'.repeat(MAX_QUESTION + 1)), /juda uzun/);
});

test('namuna rejim eng mos qatorni topadi', () => {
  const lines = parseTranscript(TRANSCRIPT);
  assert.match(demoAnswer('Birinchi bosqich narxi qancha?', lines), /\[00:06:12\]/);
  assert.match(demoAnswer('Ob-havo qanday?', lines), /gap bo‘lmagan/);
});

// ---------------------------------------------------------------- Claude so'rovi (soxta API)
function sse(text) {
  const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  return (
    ev('message_start', {
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 20,
          output_tokens: 1,
          cache_read_input_tokens: 5000,
          cache_creation_input_tokens: 0,
        },
      },
    }) +
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
    ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }) +
    ev('content_block_stop', { index: 0 }) +
    ev('message_delta', {
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 40 },
    }) +
    ev('message_stop', {})
  );
}

test('Claude so‘rovi: transkript keshda, savol oxirida, javob vaqtlar bilan', async () => {
  let body;
  let headers;
  const api = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      body = JSON.parse(raw);
      headers = req.headers;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(sse('Jasur birinchi bosqich 180 mln so‘mdan oshmasin dedi [00:06:12].'));
    });
  });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const prev = process.env.ANTHROPIC_BASE_URL;
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${api.address().port}`;
  try {
    const r = await askMeeting({
      question: 'Mijoz narx haqida nima dedi?',
      transcript: TRANSCRIPT,
      meeting: { title: 'Namuna', createdAt: '2026-12-17T05:00:00Z' },
      settings: { anthropicApiKey: 'sk-test' },
    });
    assert.equal(r.cites.length, 1);
    assert.equal(r.cites[0].t, 372);
    assert.ok(r.usd > 0 && r.usd < 0.01); // keshdan o'qish arzon
    assert.match(`${headers['x-api-key'] || ''} ${headers.authorization || ''}`, /sk-test/);
    assert.match(headers['anthropic-beta'], /server-side-fallback/);
    assert.equal(body.output_config.effort, 'low');
    assert.equal(body.stream, true);
    assert.equal(body.system.length, 2);
    assert.deepEqual(body.system[1].cache_control, { type: 'ephemeral' });
    assert.match(body.system[1].text, /<TRANSKRIPT>[\s\S]*06:12[\s\S]*<\/TRANSKRIPT>/);
    assert.doesNotMatch(body.system[0].text + body.system[1].text, /narx haqida nima/);
    assert.equal(body.messages.at(-1).content, 'Savol: Mijoz narx haqida nima dedi?');
  } finally {
    if (prev === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = prev;
    api.close();
  }
});

test('kalit yo‘q yoki transkript bo‘sh — tushunarli xato', async () => {
  const meeting = { createdAt: '2026-12-17T05:00:00Z' };
  await assert.rejects(
    askMeeting({ question: 'x', transcript: TRANSCRIPT, meeting, settings: {} }),
    (e) => e.status === 503,
  );
  await assert.rejects(
    askMeeting({ question: 'x', transcript: '', meeting, settings: { anthropicApiKey: 'k' } }),
    (e) => e.status === 409,
  );
});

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

describe('server: suhbatga savol', () => {
  const PORT = 4841;
  const BASE = `http://127.0.0.1:${PORT}`;
  const ORIGIN = { Origin: BASE };
  const post = (p, json) =>
    fetch(BASE + p, {
      method: 'POST',
      headers: { ...ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify(json),
    });
  let child;
  let dataDir;
  before(async () => {
    dataDir = tmpDir();
    const s = startServer(
      { SUHBAT_DEMO: '1', SUHBAT_DATA_DIR: dataDir, ASK_HOURLY_LIMIT: '3' },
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
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  test('savol → vaqtli javob, tarix saqlanadi, limit ishlaydi', async () => {
    const { meeting } = await (await post('/api/meetings', {})).json();
    const id = meeting.id;
    // Tahlil tugamagan suhbatga savol berilmaydi
    assert.equal((await post(`/api/meetings/${id}/ask`, { question: 'Byudjet?' })).status, 409);

    await fetch(`${BASE}/api/meetings/${id}/chunk?seg=1&seq=0&startMs=0&t=5000`, {
      method: 'POST',
      headers: { ...ORIGIN, 'Content-Type': 'audio/webm' },
      body: Buffer.alloc(4000, 1),
    });
    await post(`/api/meetings/${id}/finish`, { durationMs: 5000 });
    for (let i = 0; i < 100; i++) {
      const m = (await (await fetch(`${BASE}/api/meetings/${id}`)).json()).meeting;
      if (m.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 100));
    }

    assert.equal((await post(`/api/meetings/${id}/ask`, { question: '  ' })).status, 400);
    const r = await post(`/api/meetings/${id}/ask`, {
      question: 'Byudjet birinchi bosqichga qancha?',
    });
    assert.equal(r.status, 200);
    const { ask } = await r.json();
    assert.match(ask.answer, /180 million/);
    assert.equal(ask.cites.length, 1);
    assert.match(ask.cites[0].label, /^\d\d:\d\d:\d\d$/);
    assert.equal(typeof ask.cites[0].t, 'number');

    const hist = await (await fetch(`${BASE}/api/meetings/${id}/ask`)).json();
    assert.equal(hist.asks.length, 1);
    assert.equal(hist.asks[0].question, 'Byudjet birinchi bosqichga qancha?');

    // Soatlik limit (testda 3): 1 ta berildi, yana 2 tasi o'tadi, 4-si — 429
    assert.equal((await post(`/api/meetings/${id}/ask`, { question: 'Payme?' })).status, 200);
    assert.equal((await post(`/api/meetings/${id}/ask`, { question: 'Click?' })).status, 200);
    assert.equal((await post(`/api/meetings/${id}/ask`, { question: 'Uzum?' })).status, 429);
    assert.equal((await (await fetch(`${BASE}/api/meetings/${id}/ask`)).json()).asks.length, 3);
    assert.equal(
      (await post(`/api/meetings/2026-01-01_00-00_000000/ask`, { question: 'x' })).status,
      404,
    );
  });
});

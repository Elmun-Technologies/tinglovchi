#!/usr/bin/env node
// SUHBAT Lokal — kichik server. Ikki rejim:
//  • lokal (standart): faqat shu kompyuterda, 127.0.0.1 da, parolsiz;
//  • server (SUHBAT_PUBLIC_URL berilsa, masalan Hetzner): HTTPS proksi ortida, parol bilan.
// Brauzer mikrofon orqali yozadi, server audio bo'laklarni diskka saqlaydi va tahlil qiladi.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

if (Number(process.versions.node.split('.')[0]) < 20) {
  console.error(
    `Node.js ${process.versions.node} juda eski. https://nodejs.org saytidan LTS versiyasini o'rnating.`,
  );
  process.exit(1);
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
try {
  process.loadEnvFile(path.join(HERE, '.env'));
} catch {
  // .env ixtiyoriy
}

const {
  DATA_DIR,
  readSettings,
  saveSettings,
  createMeeting,
  loadMeeting,
  saveMeeting,
  deleteMeeting,
  listMeetings,
  meetingFile,
  isValidMeetingId,
} = await import('./lib/store.mjs');
const {
  processMeeting,
  transcribeSegment,
  isProcessing,
  whenIdle,
  DEMO,
  refreshPresentation,
  backfillCost,
} = await import('./lib/pipeline.mjs');
const { renderPresentation } = await import('./lib/presentation.mjs');
const { checkStt, sttConfig, providerLabel } = await import('./lib/stt.mjs');
const { checkAnthropic } = await import('./lib/analyze.mjs');
const { DEMO_ANALYSIS } = await import('./lib/demo.mjs');
const { createAuth } = await import('./lib/auth.mjs');
const { createUsers, UserError } = await import('./lib/users.mjs');

const PORT = Number(process.env.SUHBAT_PORT || 4780);
const PUBLIC_URL = (process.env.SUHBAT_PUBLIC_URL || '').trim().replace(/\/+$/, '');
const SERVER_MODE = Boolean(PUBLIC_URL);
const HOST = process.env.SUHBAT_HOST || (SERVER_MODE ? '0.0.0.0' : '127.0.0.1');
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

let publicOrigin = null;
let publicHost = null;
let auth = null;
let users = null;
const ADMIN_USER = (process.env.SUHBAT_ADMIN_USER || 'admin').trim().toLowerCase();
// Lokal rejimda (shu kompyuterda) bitta foydalanuvchi bor va u hamma narsaga ega.
const LOCAL_USER = { username: ADMIN_USER, name: '', admin: true };
function fatal(msg) {
  console.error(`\n  XATO: ${msg}\n`);
  process.exit(1);
}
if (SERVER_MODE) {
  try {
    const u = new URL(PUBLIC_URL);
    publicOrigin = u.origin;
    publicHost = u.host.toLowerCase();
  } catch {
    fatal(`SUHBAT_PUBLIC_URL noto‘g‘ri: ${PUBLIC_URL} (masalan: https://suhbat.firma.uz)`);
  }
  const password = process.env.SUHBAT_PASSWORD || '';
  if (password.length < 10)
    fatal('Server rejimida SUHBAT_PASSWORD kamida 10 belgidan iborat bo‘lishi shart.');
  users = createUsers({ dataDir: DATA_DIR, reserved: [ADMIN_USER] });
  auth = createAuth({
    password,
    adminUser: ADMIN_USER,
    users,
    dataDir: DATA_DIR,
    secure: publicOrigin.startsWith('https://'),
    trustProxy: process.env.SUHBAT_TRUST_PROXY === '1',
  });
} else if (!LOOPBACK.has(HOST)) {
  fatal(
    'Tashqi tarmoqqa ochish uchun SUHBAT_PUBLIC_URL va SUHBAT_PASSWORD ni bering (server rejimi).',
  );
}
const PUBLIC_DIR = path.join(HERE, 'public');
const MAX_CHUNK_BYTES = 64 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;

const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
};
const AUDIO_EXT = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
};
const UPLOAD_EXT = new Set(['webm', 'ogg', 'm4a', 'mp4', 'mp3', 'wav', 'aac', 'flac', 'opus']);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(res, status, body, headers = {}) {
  const isJson = typeof body === 'object' && !Buffer.isBuffer(body);
  const payload = isJson ? JSON.stringify(body) : body;
  res.writeHead(status, {
    'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(payload);
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'So‘rov hajmi juda katta');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const buf = await readBody(req, 1024 * 1024);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw new HttpError(400, 'JSON noto‘g‘ri');
  }
}

// Faqat o'zimizning manzildan kelgan so'rovlarga ruxsat (DNS-rebinding va begona saytlardan himoya).
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const ALLOWED_ORIGINS = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]);
if (publicHost) {
  ALLOWED_HOSTS.add(publicHost);
  ALLOWED_ORIGINS.add(publicOrigin);
}
function assertAllowed(req) {
  if (!ALLOWED_HOSTS.has(String(req.headers.host || '').toLowerCase()))
    throw new HttpError(403, 'Ruxsat yo‘q');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const origin = req.headers.origin;
    if (!origin || !ALLOWED_ORIGINS.has(origin)) throw new HttpError(403, 'Ruxsat yo‘q');
  }
}

// Server rejimida kirishsiz ochiladigan fayllar (kirish sahifasi va uning bezaklari).
const PUBLIC_ASSETS = /^\/(style\.css|login\.html|fonts\/[a-z0-9-]+\.woff2)$/;

/** true qaytarsa — so'rov shu yerning o'zida javob oldi (kirish sahifasi, 401 va h.k.). */
async function handleAuth(req, res, url) {
  if (url.pathname === '/api/login' && req.method === 'POST') {
    const body = await readJson(req);
    const result = await auth.login(
      req,
      typeof body.username === 'string' ? body.username : '',
      typeof body.password === 'string' ? body.password : '',
    );
    if (!result.ok) send(res, result.status, { error: result.error });
    else send(res, 200, { ok: true }, { 'Set-Cookie': result.cookie });
    return true;
  }
  if (url.pathname === '/api/logout' && req.method === 'POST') {
    send(res, 200, { ok: true }, { 'Set-Cookie': auth.logoutCookie() });
    return true;
  }
  req.user = auth.identify(req);
  if (req.user) return false;
  if (url.pathname.startsWith('/api/')) {
    send(res, 401, { error: 'Avval tizimga kiring' });
    return true;
  }
  if (PUBLIC_ASSETS.test(url.pathname)) return false;
  if (url.pathname !== '/') {
    res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' });
    res.end();
    return true;
  }
  await serveFile(res, path.join(PUBLIC_DIR, 'login.html'));
  return true;
}

const ownerOf = (m) => m.owner || ADMIN_USER; // eski suhbatlar administratorniki
const canAccess = (user, m) => user.admin || ownerOf(m) === user.username;

function publicMeeting(m) {
  return {
    id: m.id,
    owner: ownerOf(m),
    createdAt: m.createdAt,
    status: m.status,
    source: m.source,
    title: m.title,
    client: m.client || '',
    note: m.note || '',
    durationMs: m.durationMs || 0,
    stage: m.stage,
    error: m.error,
    counts: m.counts || null,
    cost: m.cost || null,
    segments: m.segments.length,
    audio: m.segments
      .filter((s) => s.bytes > 0)
      .map((s) => ({ index: s.index, file: s.file, bytes: s.bytes })),
    transcribed: m.segments.filter((s) => s.stt === 'done').length,
  };
}

function publicSettings(user = LOCAL_USER) {
  const s = readSettings();
  return {
    me: { username: user.username, name: user.name, admin: user.admin },
    hasAnthropic: Boolean(s.anthropicApiKey) || DEMO,
    hasElevenlabs: Boolean(s.elevenlabsApiKey) || DEMO,
    hasVoicelab: Boolean(s.voicelabApiKey) || DEMO,
    hasStt: Boolean(sttConfig(s).apiKey) || DEMO,
    sttProvider: s.sttProvider,
    sttActive: providerLabel(sttConfig(s).provider),
    companyName: s.companyName,
    teamMembers: s.teamMembers,
    language: s.language,
    dataDir: DATA_DIR,
    demo: DEMO,
    serverMode: SERVER_MODE,
  };
}

const padSeg = (n) => String(n).padStart(3, '0');
const intParam = (url, name, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) => {
  const v = Number(url.searchParams.get(name));
  if (!Number.isInteger(v) || v < min || v > max) throw new HttpError(400, `${name} noto‘g‘ri`);
  return v;
};

async function handleChunk(req, res, url, meeting) {
  // Server yozuv paytida qayta ishga tushgan bo'lsa (masalan, deploy) — brauzer yozishda davom etadi,
  // shuning uchun «uzilgan» suhbatga kelgan parcha yozuvni tiklaydi.
  if (meeting.status === 'interrupted') meeting.status = 'recording';
  if (meeting.status !== 'recording') throw new HttpError(409, 'Suhbat yozilayotgan holatda emas');
  const index = intParam(url, 'seg', { min: 1, max: 9999 });
  const seq = intParam(url, 'seq', { max: 1e6 });
  const startMs = intParam(url, 'startMs', { max: 1e9 });
  const elapsedMs = intParam(url, 't', { max: 1e9 });
  const mime = String(req.headers['content-type'] || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const ext = AUDIO_EXT[mime] || 'webm';
  const body = await readBody(req, MAX_CHUNK_BYTES);

  let seg = meeting.segments.find((s) => s.index === index);
  if (!seg) {
    seg = {
      index,
      file: `seg-${padSeg(index)}.${ext}`,
      startMs,
      durationMs: 0,
      bytes: 0,
      closed: false,
      stt: 'pending',
    };
    meeting.segments.push(seg);
  }
  // Navbatdagi kutilayotgan parcha raqami meeting.json'da saqlanadi — server qayta ishga tushsa ham
  // takror yuborilgan parcha ikkinchi marta yozilmaydi.
  const expected = seg.nextSeq ?? 0;
  if (seq < expected) return send(res, 200, { ok: true, duplicate: true });
  if (seq > expected)
    throw new HttpError(409, `Parcha tartibi buzildi (kutilgan ${expected}, kelgan ${seq})`);
  if (seg.closed && seg.closedByRestart && seg.stt === 'pending') {
    seg.closed = false; // server qayta ishga tushganda yopilgan edi — yozuv davom etmoqda
    delete seg.closedByRestart;
  }
  if (seg.closed) throw new HttpError(409, 'Bu qism yopilgan');

  await fsp.appendFile(meetingFile(meeting.id, `audio/${seg.file}`), body);
  seg.nextSeq = expected + 1;
  seg.bytes += body.length;
  seg.durationMs = Math.max(seg.durationMs, elapsedMs - seg.startMs);
  meeting.durationMs = Math.max(meeting.durationMs || 0, elapsedMs);
  await saveMeeting(meeting);
  send(res, 200, { ok: true, bytes: seg.bytes });
}

async function handleSegmentDone(req, res, url, meeting) {
  const index = intParam(url, 'seg', { min: 1, max: 9999 });
  const seg = meeting.segments.find((s) => s.index === index);
  if (seg && !seg.closed) {
    seg.closed = true;
    delete seg.closedByRestart;
    await saveMeeting(meeting);
    // Suhbat davom etayotganda ham tayyor qismlarni transkripsiya qilib boramiz — oxirida kutish qisqaradi.
    const s = readSettings();
    if (seg.bytes > 0 && (sttConfig(s).apiKey || DEMO))
      transcribeSegment(meeting.id, index).catch(() => {});
  }
  send(res, 200, { ok: true });
}

async function handleUpload(req, res, url) {
  const name = String(url.searchParams.get('name') || 'audio');
  const ext = (path.extname(name).slice(1) || 'webm').toLowerCase();
  if (!UPLOAD_EXT.has(ext))
    throw new HttpError(400, 'Bu fayl turi qo‘llab-quvvatlanmaydi (mp3, m4a, wav, webm, ogg)');
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > MAX_UPLOAD_BYTES) throw new HttpError(413, 'Fayl juda katta (2 GB dan oshmasin)');
  const meeting = await createMeeting({
    owner: req.user.username,
    source: 'upload',
    status: 'processing',
    note: name.slice(0, 200),
    stage: 'Fayl saqlanmoqda',
  });
  const file = `seg-001.${ext}`;
  const dest = fs.createWriteStream(meetingFile(meeting.id, `audio/${file}`));
  let bytes = 0;
  try {
    for await (const c of req) {
      bytes += c.length;
      if (bytes > MAX_UPLOAD_BYTES) throw new HttpError(413, 'Fayl juda katta (2 GB dan oshmasin)');
      if (!dest.write(c)) await new Promise((r) => dest.once('drain', r));
    }
    await new Promise((resolve, reject) => dest.end((err) => (err ? reject(err) : resolve())));
  } catch (err) {
    dest.destroy();
    await deleteMeeting(meeting.id);
    throw err;
  }
  const durationMs = Math.max(0, Math.min(Number(url.searchParams.get('durationMs')) || 0, 1e9));
  meeting.segments.push({
    index: 1,
    file,
    startMs: 0,
    durationMs,
    bytes,
    closed: true,
    stt: 'pending',
  });
  meeting.durationMs = durationMs;
  await saveMeeting(meeting);
  processMeeting(meeting.id);
  send(res, 200, { meeting: publicMeeting(meeting) });
}

function requireAdmin(req) {
  if (!req.user.admin) throw new HttpError(403, 'Bu amal faqat administrator uchun');
}

/** Xodimlar: faqat administrator, faqat server rejimida. */
async function handleUsers(req, res, parts) {
  requireAdmin(req);
  if (!users) throw new HttpError(404, 'Xodimlar faqat server rejimida bor');
  try {
    if (parts.length === 2 && req.method === 'GET') return send(res, 200, { users: users.list() });
    if (parts.length === 2 && req.method === 'POST') {
      const body = await readJson(req);
      const user = await users.add(body);
      return send(res, 200, { user });
    }
    const username = parts[2];
    if (parts.length === 3 && req.method === 'DELETE') {
      await users.remove(username);
      return send(res, 200, { ok: true });
    }
    if (parts.length === 4 && parts[3] === 'password' && req.method === 'POST') {
      const body = await readJson(req);
      await users.setPassword(username, body.password);
      return send(res, 200, { ok: true });
    }
  } catch (err) {
    if (err instanceof UserError) throw new HttpError(err.status, err.message);
    throw err;
  }
  throw new HttpError(404, 'Topilmadi');
}

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const m = req.method;

  if (parts[1] === 'state' && m === 'GET') {
    const meetings = (await listMeetings()).filter((m) => canAccess(req.user, m));
    return send(res, 200, {
      settings: publicSettings(req.user),
      meetings: meetings.map(publicMeeting),
    });
  }
  if (parts[1] === 'settings' && m === 'POST') {
    requireAdmin(req);
    await saveSettings(await readJson(req));
    return send(res, 200, { settings: publicSettings(req.user) });
  }
  if (parts[1] === 'check' && m === 'POST') {
    requireAdmin(req);
    // Ikkala xizmatga juda qisqa haqiqiy so'rov yuborib, kalitlar ishlashini tekshiradi.
    const s = readSettings();
    if (DEMO)
      return send(res, 200, {
        stt: { ok: true, message: 'Sinov rejimi' },
        anthropic: { ok: true, message: 'Sinov rejimi' },
      });
    const [stt, anthropic] = await Promise.all([checkStt(s), checkAnthropic(s.anthropicApiKey)]);
    return send(res, 200, {
      stt: { ...stt, provider: providerLabel(sttConfig(s).provider) },
      anthropic,
    });
  }
  if (parts[1] === 'users') return handleUsers(req, res, parts);
  if (parts[1] === 'upload' && m === 'POST') return handleUpload(req, res, url);
  if (parts[1] === 'meetings' && parts.length === 2 && m === 'POST') {
    const body = await readJson(req);
    const meeting = await createMeeting({
      owner: req.user.username,
      note: String(body.note || '').slice(0, 500),
    });
    return send(res, 200, { meeting: publicMeeting(meeting) });
  }

  if (parts[1] === 'meetings' && parts[2]) {
    if (!isValidMeetingId(parts[2])) throw new HttpError(404, 'Suhbat topilmadi');
    const meeting = await loadMeeting(parts[2]).catch(() => {
      throw new HttpError(404, 'Suhbat topilmadi');
    });
    if (!canAccess(req.user, meeting)) throw new HttpError(404, 'Suhbat topilmadi');
    const action = parts[3];
    if (!action && m === 'GET') return send(res, 200, { meeting: publicMeeting(meeting) });
    if (!action && m === 'DELETE') {
      if (meeting.status === 'processing')
        throw new HttpError(409, 'Suhbat hozir qayta ishlanmoqda');
      await whenIdle(meeting.id); // holat «xato», lekin yozuv hali tugamagan bo'lishi mumkin
      await deleteMeeting(meeting.id);
      return send(res, 200, { ok: true });
    }
    if (action === 'chunk' && m === 'POST') return handleChunk(req, res, url, meeting);
    if (action === 'segment-done' && m === 'POST') return handleSegmentDone(req, res, url, meeting);
    if (action === 'finish' && m === 'POST') {
      const body = await readJson(req);
      if (meeting.status === 'recording' || meeting.status === 'interrupted') {
        const d = Number(body.durationMs);
        if (Number.isFinite(d) && d > 0)
          meeting.durationMs = Math.max(meeting.durationMs || 0, Math.min(d, 1e9));
        if (typeof body.note === 'string' && body.note.trim())
          meeting.note = body.note.trim().slice(0, 500);
        for (const seg of meeting.segments) seg.closed = true;
        meeting.status = 'processing';
        meeting.stage = 'Navbatda';
        await saveMeeting(meeting);
        processMeeting(meeting.id);
      }
      return send(res, 200, { meeting: publicMeeting(meeting) });
    }
    if (action === 'retry' && m === 'POST') {
      if (meeting.status === 'recording') throw new HttpError(409, 'Suhbat hali yozilmoqda');
      if (!isProcessing(meeting.id)) {
        if (meeting.status === 'ready') {
          // Qayta tahlil: eski natija yangisi bilan almashadi — solishtirish uchun nusxasi qoladi
          await fsp
            .copyFile(
              meetingFile(meeting.id, 'analysis.json'),
              meetingFile(meeting.id, 'analysis.prev.json'),
            )
            .catch(() => {});
        }
        for (const seg of meeting.segments) {
          seg.closed = true;
          if (seg.stt !== 'done') seg.stt = 'pending';
        }
        meeting.status = 'processing';
        meeting.stage = 'Navbatda';
        meeting.error = null;
        await saveMeeting(meeting);
        processMeeting(meeting.id);
      }
      return send(res, 200, { meeting: publicMeeting(meeting) });
    }
  }
  throw new HttpError(404, 'Topilmadi');
}

async function serveFile(res, file, { download } = {}) {
  const stat = await fsp.stat(file).catch(() => null);
  if (!stat || !stat.isFile()) throw new HttpError(404, 'Topilmadi');
  const type = STATIC_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(download ? { 'Content-Disposition': `attachment; filename="${download}"` } : {}),
  });
  fs.createReadStream(file).pipe(res);
}

const MEETING_FILES = new Set([
  'presentation.html',
  'transcript.txt',
  'xulosa.md',
  'analysis.json',
]);

async function route(req, res) {
  assertAllowed(req);
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (auth && (await handleAuth(req, res, url))) return;
  if (!auth) req.user = LOCAL_USER;
  if (url.pathname.startsWith('/api/')) return api(req, res, url);
  if (req.method !== 'GET' && req.method !== 'HEAD')
    throw new HttpError(405, 'Ruxsat etilmagan usul');

  if (url.pathname === '/namuna') {
    const html = renderPresentation(DEMO_ANALYSIS, {
      createdAt: new Date().toISOString(),
      durationMs: 3 * 3600_000 + 40 * 60_000,
    });
    return send(res, 200, html, { 'Content-Type': 'text/html; charset=utf-8' });
  }
  // /m/<id>/<fayl>
  const mm = url.pathname.match(/^\/m\/([^/]+)\/([^/]+)$/);
  if (mm) {
    if (!isValidMeetingId(mm[1]) || !MEETING_FILES.has(mm[2]))
      throw new HttpError(404, 'Topilmadi');
    const owned = await loadMeeting(mm[1]).catch(() => null);
    if (!owned || !canAccess(req.user, owned)) throw new HttpError(404, 'Topilmadi');
    return serveFile(
      res,
      meetingFile(mm[1], mm[2]),
      url.searchParams.has('download') ? { download: `${mm[1]}-${mm[2]}` } : {},
    );
  }
  // /m/<id>/audio/<fayl> — yozib olingan audio bo'laklarni eshitish/yuklab olish
  const am = url.pathname.match(/^\/m\/([^/]+)\/audio\/([^/]+)$/);
  if (am) {
    if (!isValidMeetingId(am[1])) throw new HttpError(404, 'Topilmadi');
    const meeting = await loadMeeting(am[1]).catch(() => null);
    if (!meeting || !canAccess(req.user, meeting)) throw new HttpError(404, 'Topilmadi');
    const seg = meeting.segments.find((s) => s.file === am[2]);
    if (!seg) throw new HttpError(404, 'Topilmadi');
    return serveFile(
      res,
      meetingFile(am[1], `audio/${seg.file}`),
      url.searchParams.has('download') ? { download: `${am[1]}-${seg.file}` } : {},
    );
  }
  const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const file = path.join(PUBLIC_DIR, path.normalize(rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, 'Topilmadi');
  return serveFile(res, file);
}

const server = http.createServer((req, res) => {
  if (SERVER_MODE) {
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    if (publicOrigin.startsWith('https://'))
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  }
  route(req, res).catch((err) => {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error(err);
    if (!res.headersSent) send(res, status, { error: err.message || 'Xato' });
    else res.destroy();
  });
});
// Uzun fayl yuklash va sekin so'rovlar uzilmasligi uchun.
server.requestTimeout = 0;
server.headersTimeout = 60_000;

function openBrowser(target) {
  if (process.env.SUHBAT_NO_OPEN === '1' || SERVER_MODE) return;
  const cmd =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', target]]
      : process.platform === 'darwin'
        ? ['open', [target]]
        : ['xdg-open', [target]];
  try {
    spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true })
      .on('error', () => {})
      .unref();
  } catch {
    // brauzerni qo'lda ochish mumkin
  }
}

// Oldingi ishga tushirishdan qolgan holatlarni tiklash.
async function recover() {
  for (const meeting of await listMeetings()) {
    if (meeting.status === 'recording') {
      // Yozuv paytida dastur yoki kompyuter o'chib qolgan — saqlangan audio yo'qolmaydi.
      meeting.status = 'interrupted';
      for (const seg of meeting.segments)
        if (!seg.closed) {
          seg.closed = true;
          seg.closedByRestart = true; // brauzer yozishda davom etsa, qayta ochiladi
        }
      await saveMeeting(meeting);
    } else if (meeting.status === 'processing') {
      for (const seg of meeting.segments) if (seg.stt === 'running') seg.stt = 'pending';
      processMeeting(meeting.id);
    } else {
      try {
        await backfillCost(meeting);
        if (await refreshPresentation(meeting))
          console.log(`[${meeting.id}] prezentatsiya yangi tartibda qayta yig‘ildi`);
      } catch (err) {
        console.warn(`[${meeting.id}] prezentatsiyani qayta yig‘ib bo‘lmadi:`, err.message);
      }
    }
  }
}

const appUrl = `http://localhost:${PORT}`;
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`SUHBAT Lokal allaqachon ishlab turibdi: ${appUrl}`);
    openBrowser(appUrl);
    process.exit(0);
  }
  throw err;
});
await recover();
server.listen(PORT, HOST, () => {
  console.log(
    `\n  SUHBAT ishga tushdi:  ${SERVER_MODE ? `${PUBLIC_URL} (server rejimi, ${HOST}:${PORT})` : appUrl}`,
  );
  console.log(`  Ma'lumotlar papkasi:        ${DATA_DIR}`);
  if (DEMO)
    console.log(
      '  SINOV REJIMI: haqiqiy transkripsiya/tahlil o‘rniga namuna ma’lumot ishlatiladi.',
    );
  console.log('  To‘xtatish uchun: Ctrl+C\n');
  openBrowser(appUrl);
});

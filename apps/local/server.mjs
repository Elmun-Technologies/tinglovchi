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
import crypto from 'node:crypto';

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
  withMeetingLock,
  flushWrites,
} = await import('./lib/store.mjs');
const {
  processMeeting,
  transcribeSegment,
  isProcessing,
  whenIdle,
  DEMO,
  refreshPresentation,
  backfillCost,
  setProfileResolver,
} = await import('./lib/pipeline.mjs');
const { renderPresentation, DECK_SECTIONS, DEFAULT_SECTIONS, cleanSections } =
  await import('./lib/presentation.mjs');
const { draftProposal, sanitizeProposal, renderProposal } = await import('./lib/proposal.mjs');
const { checkStt, sttConfig, providerLabel } = await import('./lib/stt.mjs');
const { checkAnthropic } = await import('./lib/analyze.mjs');
const { DEMO_ANALYSIS } = await import('./lib/demo.mjs');
const { createAuth } = await import('./lib/auth.mjs');
const { createUsers, UserError } = await import('./lib/users.mjs');
const { loadPlans, PLAN_DAYS, UNLIMITED_FEATURES } = await import('./lib/plans.mjs');
const { billingConfig, createBilling } = await import('./lib/billing.mjs');
const { probeDurationMs, remuxSeekable } = await import('./lib/media.mjs');
const { playableSegments, parseRange } = await import('./lib/playback.mjs');
const {
  telegramConfig,
  createTelegram,
  tasksByOwner,
  formatTasks,
  taskKeyboard,
  formatDigest,
  esc,
  normalizeUsername,
  TelegramError,
} = await import('./lib/telegram.mjs');
const { listTasks, updateTask, reminderDue, dueLabel } = await import('./lib/tasks.mjs');
const { askMeeting, cleanQuestion } = await import('./lib/ask.mjs');
const { weeklyConfig, weeklyDue, buildWeekly, weeklyHasNews, formatWeekly } =
  await import('./lib/weekly.mjs');
const WEEKLY = weeklyConfig();
const { clientKey, clientHash, listClients, findClient, buildBrief, formatBrief } =
  await import('./lib/brief.mjs');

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
const envInt = (name, fallback) => {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v >= 0 ? v : fallback;
};
// Mijozlar o'zi ro'yxatdan o'tishi (faqat server rejimida) va bepul suhbatlar limiti.
const SIGNUP = SERVER_MODE && process.env.SUHBAT_SIGNUP === '1';
const FREE_MEETINGS = envInt('SUHBAT_FREE_MEETINGS', 2);
// Limitli (bepul) hisobda bitta suhbatning eng uzun davomiyligi, daqiqada (standart 60). 0 — cheklovsiz.
const FREE_MAX_MINUTES = envInt('SUHBAT_FREE_MAX_MINUTES', 60);
// Limit tugaganda mijozga ko'rsatiladigan aloqa (masalan, Telegram yoki telefon).
const CONTACT = (process.env.SUHBAT_CONTACT || '').trim().slice(0, 200);
// Tariflar va to'lovlar (Payme/Click). Merchant ma'lumotlari berilmasa, to'lov tugmalari ko'rinmaydi.
let PRICING;
try {
  PRICING = loadPlans();
} catch (err) {
  console.error(`\n  XATO: ${err.message}\n`);
  process.exit(1);
}
const BILLING_CONFIG = billingConfig();
let billing = null;
// Vazifalarni Telegram orqali yuborish: bot tokeni faqat serverda (TELEGRAM_BOT_TOKEN). Berilmasa, tugma chiqmaydi.
const TELEGRAM_CONFIG = telegramConfig();
const REMIND_MINUTES = Math.max(0, Number(process.env.TASK_REMINDER_MINUTES ?? 15) || 0);
let telegram = null;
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
  users = createUsers({
    dataDir: DATA_DIR,
    reserved: [ADMIN_USER],
    plans: PRICING.plans,
    planDays: PLAN_DAYS,
    freeMaxMinutes: FREE_MAX_MINUTES,
  });
  if (BILLING_CONFIG.payme || BILLING_CONFIG.click)
    billing = createBilling({
      dataDir: DATA_DIR,
      users,
      pricing: PRICING,
      config: BILLING_CONFIG,
      publicUrl: PUBLIC_URL,
      onPaid: (o) =>
        console.log(`  To‘lov qabul qilindi: ${o.provider} ${o.id} ${o.username} ${o.amount} so‘m`),
    });
  auth = createAuth({
    password,
    adminUser: ADMIN_USER,
    users,
    dataDir: DATA_DIR,
    secure: publicOrigin.startsWith('https://'),
    trustProxy: process.env.SUHBAT_TRUST_PROXY === '1',
  });
  setProfileResolver((username) => users.get(username));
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
  // Safari/iOS MediaRecorder MP4 (AAC) beradi — .webm deb saqlansa, transkripsiya xizmati uni o'qiy olmaydi.
  'video/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
};
const UPLOAD_EXT = new Set(['webm', 'ogg', 'm4a', 'mp4', 'mp3', 'wav', 'aac', 'flac', 'opus']);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Brauzer uchun xavfsizlik qoidalari. Ilova sahifalari faqat o'z fayllarini yuklaydi; prezentatsiya — mustaqil
// fayl (ichki CSS/JS va shrift), lekin hech qayerga so'rov yubora olmaydi (tahlil matni ichida biror narsa
// «kod» bo'lib qolsa ham, ma'lumot tashqariga chiqmaydi).
const APP_CSP = [
  "default-src 'self'",
  "img-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');
const DOC_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  'img-src data:',
  'font-src data:',
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');
const cspFor = (file) => (/(presentation|kp)\.html$/.test(file) ? DOC_CSP : APP_CSP);
const sendHtml = (res, html, extra = {}) =>
  send(res, 200, html, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': DOC_CSP,
    ...extra,
  });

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
const PUBLIC_ASSETS = /^\/(style\.css|login\.html|login\.js|fonts\/[a-z0-9-]+\.woff2)$/;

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
  if (url.pathname === '/api/signup-info' && req.method === 'GET') {
    send(res, 200, { signup: SIGNUP, freeMeetings: FREE_MEETINGS });
    return true;
  }
  if (url.pathname === '/api/signup' && req.method === 'POST') {
    await handleSignup(req, res);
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

/** Mijoz o'zi ro'yxatdan o'tadi va bepul limit bilan darhol ishlay boshlaydi. */
async function handleSignup(req, res) {
  if (!SIGNUP) throw new HttpError(404, 'Ro‘yxatdan o‘tish yoqilmagan');
  if (!auth.allowSignup(req))
    throw new HttpError(429, 'Juda ko‘p urinish. Bir soatdan so‘ng qayta urining.');
  const body = await readJson(req);
  const company = String(body.company || '').trim();
  if (!company) throw new HttpError(400, 'Kompaniya nomini kiriting');
  try {
    const user = await users.add({
      username: body.username,
      name: body.name,
      password: body.password,
      company,
      quota: FREE_MEETINGS,
      signup: true,
    });
    send(res, 200, { ok: true }, { 'Set-Cookie': auth.issue({ ...user, admin: false }) });
  } catch (err) {
    if (err instanceof UserError) throw new HttpError(err.status, err.message);
    throw err;
  }
}

const ownerOf = (m) => m.owner || ADMIN_USER; // eski suhbatlar administratorniki
const orgIdOf = (username) => (users && users.get(username)?.orgId) || null;
/** Suhbat qaysi kompaniyaniki (eski suhbatlar — egasining kompaniyasi). */
const meetingOrg = (m) => m.org || orgIdOf(ownerOf(m));

/**
 * Kim ko'ra oladi: administrator — hammasini; muallif — o'zinikini; kompaniya egasi — kompaniyaning
 * barcha suhbatlarini; a'zo — kompaniya «suhbatlarni jamoa bilan ulashish»ni yoqqan bo'lsa, hammasini.
 */
function canAccess(user, m) {
  if (user.admin || ownerOf(m) === user.username) return true;
  if (!users) return false;
  const u = users.get(user.username);
  if (!u?.orgId || meetingOrg(m) !== u.orgId) return false;
  return u.role !== 'member' || Boolean(users.org(u.orgId)?.settings.shareMeetings);
}

/** Administrator (operator) va lokal rejim uchun prezentatsiya/KP sozlamalari — settings.json'da. */
function operatorDocSettings() {
  const s = readSettings();
  const list = String(s.deckSections || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  return {
    shareMeetings: false,
    sections: list.length ? cleanSections(list) : null,
    kpContact: s.kpContact || '',
  };
}

/** Suhbat egasining kompaniyasi bo'yicha: qaysi bo'limlar, KP aloqasi, kompaniya nomi, brending. */
function docSettingsFor(m) {
  const orgId = users ? meetingOrg(m) : null;
  const org = orgId ? users.org(orgId) : null;
  if (org)
    return {
      sections: org.settings.sections,
      contact: org.settings.kpContact,
      company: org.name,
      branding: !org.features.kpBranding,
    };
  const op = operatorDocSettings();
  return {
    sections: op.sections,
    contact: op.kpContact,
    company: readSettings().companyName,
    branding: false,
  };
}

// Tahlil fayli o'zgarmaguncha xotirada: vazifalar ro'yxati har so'rovda barcha suhbatlarni o'qiydi.
const analysisCache = new Map();
async function readAnalysis(id) {
  try {
    const file = meetingFile(id, 'analysis.json');
    const { mtimeMs } = await fsp.stat(file);
    const hit = analysisCache.get(id);
    if (hit && hit.mtimeMs === mtimeMs) return hit.data;
    const data = JSON.parse(await fsp.readFile(file, 'utf8'));
    analysisCache.set(id, { mtimeMs, data });
    return data;
  } catch {
    analysisCache.delete(id);
    return null;
  }
}

/** Saqlangan KP yoki tahlildan yangi qoralama. */
async function loadProposal(meeting) {
  try {
    const saved = JSON.parse(await fsp.readFile(meetingFile(meeting.id, 'kp.json'), 'utf8'));
    return { kp: sanitizeProposal(saved), edited: true };
  } catch {
    const analysis = await readAnalysis(meeting.id);
    if (!analysis) return null;
    const d = docSettingsFor(meeting);
    return {
      kp: draftProposal(analysis, meeting, { company: d.company, contact: d.contact }),
      edited: false,
    };
  }
}

/** O'zgartira oladimi (o'chirish, qayta tahlil, KP tahriri, havola): muallif, kompaniya egasi, administrator. */
function canManage(user, m) {
  if (user.admin || ownerOf(m) === user.username) return true;
  const u = users ? users.get(user.username) : null;
  return Boolean(u && u.role !== 'member' && u.orgId && meetingOrg(m) === u.orgId);
}

function publicMeeting(m) {
  return {
    id: m.id,
    owner: ownerOf(m),
    ownerName: (users && users.get(ownerOf(m))?.name) || '',
    createdAt: m.createdAt,
    status: m.status,
    source: m.source,
    title: m.title,
    client: m.client || '',
    note: m.note || '',
    durationMs: m.durationMs || 0,
    // Yozuv hozir haqiqatan davom etyaptimi (boshqa tab yoki qurilmada) — «uzilgan» deb ko'rsatmaslik uchun.
    live: m.status === 'recording' && Date.now() - (m.lastChunkAt || 0) < 90_000,
    stage: m.stage,
    error: m.error,
    counts: m.counts || null,
    cost: m.cost || null,
    askCost: m.askCost || null,
    shared: Boolean(m.share?.token),
    segments: m.segments.length,
    audio: m.segments
      .filter((s) => s.bytes > 0)
      .map((s) => ({ index: s.index, file: s.file, bytes: s.bytes })),
    transcribed: m.segments.filter((s) => s.stt === 'done').length,
  };
}

/** Foydalanuvchi profili va limiti (lokal rejimda yoki administrator uchun — cheklovsiz). */
function account(user) {
  const u = !user.admin && users ? users.get(user.username) : null;
  const limited = Boolean(u && Number.isInteger(u.quota));
  const allow = u ? users.allowance(user.username) : { kind: 'unlimited', maxMinutes: null };
  const org = u?.orgId ? users.org(u.orgId) : null;
  return {
    role: u ? u.role : 'owner',
    orgId: u?.orgId || null,
    features: u ? users.features(user.username) : UNLIMITED_FEATURES,
    members: org ? org.members : 1,
    // Kompaniya sozlamalari: prezentatsiya bo'limlari, KP aloqa satri, suhbatlarni ulashish.
    orgSettings: org ? org.settings : operatorDocSettings(),
    company: u?.company || '',
    team: u?.team || '',
    quota: limited ? u.quota : null,
    used: u?.used || 0,
    maxMinutes: allow.maxMinutes ?? null,
    allowance: allow.kind,
    minutesLeft: allow.minutesLeft ?? null,
    plan: u?.plan && u.planUntil && Date.parse(u.planUntil) > Date.now() ? u.plan : null,
    planUntil: u?.planUntil || null,
    extraMinutes: u?.extraMinutes || 0,
  };
}

/** Tariflar ro'yxati va qaysi to'lov usullari yoqilgani (mijoz UI uchun). */
function billingInfo() {
  return {
    plans: Object.values(PRICING.plans),
    extraHourPrice: PRICING.extraHourPrice,
    planDays: PLAN_DAYS,
    providers: billing ? billing.providers() : { payme: false, click: false },
  };
}

function publicSettings(user = LOCAL_USER) {
  const s = readSettings();
  const base = {
    me: { username: user.username, name: user.name, admin: user.admin, ...account(user) },
    contact: CONTACT,
    demo: DEMO,
    serverMode: SERVER_MODE,
    billing: SERVER_MODE ? billingInfo() : null,
  };
  // Xodim/mijoz: operatorning kompaniyasi, kalitlari va papkasi haqida hech narsa ko'rmaydi.
  if (!user.admin) return base;
  return {
    ...base,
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
  };
}

const padSeg = (n) => String(n).padStart(3, '0');
const intParam = (url, name, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) => {
  const v = Number(url.searchParams.get(name));
  if (!Number.isInteger(v) || v < min || v > max) throw new HttpError(400, `${name} noto‘g‘ri`);
  return v;
};

/** Limitli hisob yangi suhbat boshlay oladimi. Hali tahlilga yuborilmagan ochiq suhbatlar ham hisobga olinadi. */
// Bitta foydalanuvchining «limitni tekshirish + suhbat yaratish» qadamlari navbat bilan:
// bir vaqtda kelgan ikki so'rov oxirgi bepul suhbatni ikki marta ololmasin.
// Kalit — kompaniya: ikki a'zo bir vaqtda oxirgi bepul suhbatni ikki marta ololmasin.
const userLocks = new Map();
function withUserLock(username, fn) {
  const key = orgIdOf(username) || `u:${username}`;
  const prev = userLocks.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  userLocks.set(key, tail);
  tail.then(() => {
    if (userLocks.get(key) === tail) userLocks.delete(key);
  });
  return run;
}

/** Hali hisoblanmagan ochiq suhbatlar (soni va daqiqalari) — ular uchun limit band. */
async function openUsage(username, exceptId = null) {
  // Limit kompaniyaga umumiy: a'zolarning ochiq suhbatlari ham band hisoblanadi.
  const org = orgIdOf(username);
  const open = (await listMeetings()).filter(
    (m) =>
      m.id !== exceptId &&
      (org ? meetingOrg(m) === org : ownerOf(m) === username) &&
      !m.charged &&
      (m.status === 'recording' || m.status === 'interrupted' || m.status === 'processing'),
  );
  const minutes = open.reduce(
    (sum, m) => sum + Math.max(1, Math.ceil((m.durationMs || 0) / 60_000)),
    0,
  );
  return { count: open.length, minutes };
}

async function assertQuota(user) {
  if (user.admin || !users) return;
  const open = await openUsage(user.username);
  if (users.canStart(user.username, open.count, open.minutes)) return;
  const u = users.get(user.username);
  if (users.allowance(user.username).kind === 'seats')
    throw new HttpError(
      402,
      'Kompaniya tarifidagi o‘rinlar soni a’zolardan kam. Kompaniya egasi tarifni yangilashi yoki ortiqcha a’zolarni o‘chirishi kerak.',
    );
  const planOn = u?.plan && u.planUntil && Date.parse(u.planUntil) > Date.now();
  const head = planOn
    ? 'Tarifingizdagi daqiqalar tugadi.'
    : u?.plan
      ? 'Tarifingiz muddati tugadi.'
      : `Bepul suhbatlar soni tugadi (${u?.quota ?? 0} ta).`;
  const tail = billing
    ? planOn
      ? ' Davom ettirish uchun «Profil»da qo‘shimcha soat sotib oling.'
      : ' Davom ettirish uchun «Profil»da tarif tanlang.'
    : CONTACT
      ? ` Davom ettirish uchun biz bilan bog‘laning: ${CONTACT}`
      : ' Davom ettirish uchun administrator bilan bog‘laning.';
  throw new HttpError(402, head + tail);
}

/** Suhbat birinchi marta tahlilga yuborilganda limitdan bitta ayiriladi (qayta tahlil hisoblanmaydi). */
async function charge(meeting) {
  if (meeting.charged) return;
  meeting.charged = true;
  if (users && ownerOf(meeting) !== ADMIN_USER)
    await users.consume(ownerOf(meeting), meeting.durationMs, { orgId: meetingOrg(meeting) });
}

/** Limitli hisobda bitta suhbatning eng uzun davomiyligi (ms) yoki null.
 *  Boshqa ochiq suhbatlarning daqiqalari ayiriladi — bir vaqtda ikki yozuv bir daqiqani ikki marta ishlatmasin. */
async function maxDurationMs(username, exceptId = null) {
  if (!users || !users.get(username)) return null;
  const open = await openUsage(username, exceptId);
  const allow = users.allowance(username, 0, open.minutes);
  if (allow.kind === 'unlimited') return null;
  if (allow.kind === 'free') return allow.maxMinutes ? allow.maxMinutes * 60_000 : null;
  return Math.max(1, allow.maxMinutes || 0) * 60_000;
}

async function handleChunk(req, res, url, meeting, body) {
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
  const limit = await maxDurationMs(ownerOf(meeting), meeting.id);
  // Brauzer limitda o'zi to'xtaydi; 2 daqiqa zaxira — kechikkan parchalar yo'qolmasin.
  if (limit && elapsedMs > limit + 120_000)
    throw new HttpError(409, 'Hisobingizdagi vaqt chegarasi tugadi');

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
  meeting.lastChunkAt = Date.now();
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
  const durationClaim = Math.max(0, Math.min(Number(url.searchParams.get('durationMs')) || 0, 1e9));
  const meeting = await ingestAudio({
    user: req.user,
    name,
    ext,
    durationClaim,
    source: 'upload',
    fill: async (destPath) => {
      const dest = fs.createWriteStream(destPath);
      let bytes = 0;
      try {
        for await (const c of req) {
          bytes += c.length;
          if (bytes > MAX_UPLOAD_BYTES)
            throw new HttpError(413, 'Fayl juda katta (2 GB dan oshmasin)');
          if (!dest.write(c)) await new Promise((r) => dest.once('drain', r));
        }
        await new Promise((resolve, reject) => dest.end((err) => (err ? reject(err) : resolve())));
      } catch (err) {
        dest.destroy();
        throw err;
      }
      return bytes;
    },
  });
  send(res, 200, { meeting: publicMeeting(meeting) });
}

/**
 * Tayyor audio fayldan suhbat (saytga yuklash yoki Telegram bot): limit tekshiruvi, faylni saqlash (fill),
 * davomiylikni o'lchash, hisobdan yechish va tahlilni boshlash. extra — suhbatga qo'shimcha maydonlar.
 */
async function ingestAudio({ user, name, ext, durationClaim = 0, source, fill, extra = {} }) {
  const limit = await maxDurationMs(user.username);
  // Aytilgan davomiylik bo'yicha tez rad etish; haqiqiy tekshiruv fayl saqlangandan keyin (ffprobe).
  if (limit && durationClaim > limit)
    throw new HttpError(
      413,
      `Hisobingizda ${Math.round(limit / 60_000)} daqiqa bor — fayl undan uzun bo‘lmasin.`,
    );
  const meeting = await withUserLock(user.username, async () => {
    await assertQuota(user);
    return createMeeting({
      owner: user.username,
      org: orgIdOf(user.username),
      source,
      status: 'processing',
      note: String(name || '').slice(0, 200),
      stage: 'Fayl saqlanmoqda',
    });
  });
  const file = `seg-001.${ext}`;
  let bytes;
  try {
    bytes = await fill(meetingFile(meeting.id, `audio/${file}`));
  } catch (err) {
    await deleteMeeting(meeting.id);
    throw err;
  }
  // Davomiylikni serverning o'zi o'lchaydi: limit va daqiqa hisobi mijoz aytgan raqamga tayanmasin.
  const measured = await probeDurationMs(meetingFile(meeting.id, `audio/${file}`));
  // Tekshiruv va hisobdan yechish bitta qulf ichida, joriy qoldiqqa qarab: bir vaqtda yuklangan
  // fayllar eski qoldiq bilan o'tib ketmasin.
  await withUserLock(user.username, async () => {
    const left = await maxDurationMs(user.username, meeting.id);
    const tooLong = left && measured && measured > left + 60_000; // 1 daqiqa zaxira (sarlavha xatoligi)
    const unknown = left && !measured && !durationClaim;
    if (tooLong || unknown) {
      await deleteMeeting(meeting.id);
      throw new HttpError(
        tooLong ? 413 : 400,
        tooLong
          ? `Hisobingizda ${Math.round(left / 60_000)} daqiqa bor — fayl undan uzun bo‘lmasin.`
          : 'Fayl davomiyligini aniqlab bo‘lmadi. Uni mp3 yoki m4a qilib yuklang yoki suhbatni shu yerda yozib oling.',
      );
    }
    if (!measured && left)
      console.warn('  ffprobe topilmadi: yuklangan fayl davomiyligi aytilgan raqamdan olindi');
    const durationMs = measured || durationClaim;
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
    Object.assign(meeting, extra);
    await charge(meeting);
    await saveMeeting(meeting);
  });
  processMeeting(meeting.id);
  return meeting;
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
    if (parts.length === 4 && parts[3] === 'quota' && req.method === 'POST') {
      const body = await readJson(req);
      return send(res, 200, { user: await users.setQuota(username, body.quota) });
    }
    if (parts.length === 4 && parts[3] === 'plan' && req.method === 'POST') {
      // Qo'lda tarif berish (masalan, bank o'tkazmasi bilan to'lagan kompaniya uchun).
      const body = await readJson(req);
      const item = String(body.item || '');
      if (!PRICING.plans[item] && item !== 'hour') throw new HttpError(400, 'Noma’lum tarif');
      const qty = Number(body.qty) || 1;
      if (!Number.isInteger(qty) || qty < 1 || qty > 50)
        throw new HttpError(400, 'Miqdor noto‘g‘ri');
      return send(res, 200, { user: await users.applyPurchase(username, { item, qty }) });
    }
  } catch (err) {
    if (err instanceof UserError) throw new HttpError(err.status, err.message);
    throw err;
  }
  throw new HttpError(404, 'Topilmadi');
}

/** Kompaniya: a'zolar, sozlamalar (faqat egasi), analitika (Pro/Jamoa). */
async function handleOrg(req, res, parts, url) {
  const m = req.method;
  const me = users && !req.user.admin ? users.get(req.user.username) : null;
  const owner = req.user.admin || !me || me.role !== 'member';
  const requireOwner = () => {
    if (!owner) throw new HttpError(403, 'Bu amalni faqat kompaniya hisobi egasi bajaradi');
  };
  try {
    if (parts.length === 2 && m === 'GET') {
      const org = me ? users.org(me.orgId) : null;
      return send(res, 200, {
        org,
        role: me ? me.role : 'owner',
        settings: org ? org.settings : operatorDocSettings(),
        members: me && owner ? users.members(me.orgId) : [],
        sections: DECK_SECTIONS,
        defaultSections: DEFAULT_SECTIONS,
      });
    }
    if (parts.length === 2 && m === 'POST') {
      requireOwner();
      const body = await readJson(req);
      const sections = body.sections === null ? null : cleanSections(body.sections);
      if (!me) {
        // Administrator/lokal rejim: settings.json'ga yoziladi.
        await saveSettings({
          ...(body.sections !== undefined ? { deckSections: (sections || []).join(',') } : {}),
          ...(typeof body.kpContact === 'string'
            ? { kpContact: body.kpContact.slice(0, 300) }
            : {}),
        });
        return send(res, 200, { settings: operatorDocSettings() });
      }
      const org = await users.updateOrgSettings(req.user.username, {
        ...(body.sections !== undefined ? { sections } : {}),
        ...(typeof body.kpContact === 'string' ? { kpContact: body.kpContact } : {}),
        ...(typeof body.shareMeetings === 'boolean' ? { shareMeetings: body.shareMeetings } : {}),
      });
      return send(res, 200, { settings: org.settings });
    }
    if (parts[2] === 'members') {
      if (!me) throw new HttpError(400, 'A’zolarni administrator «Xodimlar» bo‘limida qo‘shadi');
      requireOwner();
      if (parts.length === 3 && m === 'GET')
        return send(res, 200, { members: users.members(me.orgId) });
      if (parts.length === 3 && m === 'POST') {
        const body = await readJson(req);
        const user = await users.addMember(req.user.username, {
          username: body.username,
          name: body.name,
          password: body.password,
        });
        return send(res, 200, { user });
      }
      if (parts.length === 4 && m === 'DELETE') {
        await users.removeMember(req.user.username, parts[3]);
        return send(res, 200, { ok: true });
      }
    }
    if (parts[2] === 'analytics' && parts.length === 3 && m === 'GET') {
      const features = me ? users.features(req.user.username) : UNLIMITED_FEATURES;
      if (!features.analytics)
        throw new HttpError(402, 'Kompaniya analitikasi Pro va Jamoa tariflarida bor');
      return send(res, 200, { analytics: await orgAnalytics(req.user, url) });
    }
  } catch (err) {
    if (err instanceof UserError) throw new HttpError(err.status, err.message);
    throw err;
  }
  throw new HttpError(404, 'Topilmadi');
}

const monthKey = (iso) => String(iso || '').slice(0, 7);
const minutesOf = (m) => Math.max(0, Math.round((m.durationMs || 0) / 60_000));

/** Kompaniya bo'yicha umumiy ko'rinish: foydalanuvchi ko'ra oladigan suhbatlar asosida. */
async function orgAnalytics(user, url) {
  const orgFilter = user.admin ? url.searchParams.get('org') : null;
  const meetings = (await listMeetings()).filter(
    (m) => canAccess(user, m) && (!orgFilter || meetingOrg(m) === orgFilter),
  );
  const done = meetings.filter((m) => m.status === 'ready');
  const now = new Date();
  const thisMonth = monthKey(now.toISOString());
  const months = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    months.push(monthKey(d.toISOString()));
  }
  const byMonth = months.map((month) => {
    const list = done.filter((m) => monthKey(m.createdAt) === month);
    return { month, meetings: list.length, minutes: list.reduce((n, m) => n + minutesOf(m), 0) };
  });
  const members = new Map();
  for (const m of done) {
    const key = ownerOf(m);
    const row = members.get(key) || {
      username: key,
      name: (users && users.get(key)?.name) || key,
      meetings: 0,
      minutes: 0,
    };
    row.meetings += 1;
    row.minutes += minutesOf(m);
    members.set(key, row);
  }
  const clients = new Map();
  for (const m of done) {
    const name = String(m.client || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const row = clients.get(key) || { client: name, meetings: 0, last: m.createdAt };
    row.meetings += 1;
    if (m.createdAt > row.last) row.last = m.createdAt;
    clients.set(key, row);
  }
  // Ochiq ishlar, kelishuvlar va jiddiy risklar — oxirgi 40 ta tayyor suhbatdan.
  const recent = [...done]
    .sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt)))
    .slice(0, 40);
  const tasks = [];
  const decisions = [];
  const risks = [];
  for (const m of recent) {
    const a = await readAnalysis(m.id);
    if (!a) continue;
    const ref = { meetingId: m.id, meeting: m.title || a.title || '', date: m.createdAt };
    for (const t of Array.isArray(a.tasks) ? a.tasks : [])
      if (t && (t.priority === 'P1' || t.priority === 'P2'))
        tasks.push({
          ...ref,
          title: t.title,
          owner: t.owner,
          deadline: t.deadline,
          priority: t.priority,
        });
    for (const d of Array.isArray(a.decisions) ? a.decisions : [])
      if (d && d.status === 'kelishildi') decisions.push({ ...ref, decision: d.decision });
    for (const r of Array.isArray(a.risks) ? a.risks : [])
      if (r && r.impact === 'yuqori')
        risks.push({ ...ref, risk: r.risk, mitigation: r.mitigation });
  }
  const byPri = (x, y) => (x.priority === y.priority ? 0 : x.priority === 'P1' ? -1 : 1);
  return {
    totals: {
      meetings: done.length,
      minutes: done.reduce((n, m) => n + minutesOf(m), 0),
      monthMeetings: done.filter((m) => monthKey(m.createdAt) === thisMonth).length,
      monthMinutes: done
        .filter((m) => monthKey(m.createdAt) === thisMonth)
        .reduce((n, m) => n + minutesOf(m), 0),
      clients: clients.size,
    },
    byMonth,
    byMember: [...members.values()].sort((x, y) => y.minutes - x.minutes),
    topClients: [...clients.values()].sort((x, y) => y.meetings - x.meetings).slice(0, 8),
    openTasks: tasks.sort(byPri).slice(0, 15),
    decisions: decisions.slice(0, 10),
    risks: risks.slice(0, 10),
  };
}

/** Payme (JSON-RPC) va Click (prepare/complete) chaqiruvlari. true — so'rov shu yerda javob oldi. */
async function handlePaymentCallback(req, res) {
  const pathname = String(req.url || '').split('?')[0];
  if (pathname === '/api/payme') {
    let body = null;
    try {
      body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8'));
    } catch {
      return (
        send(res, 200, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' },
        }),
        true
      );
    }
    let reply;
    try {
      reply = await billing.payme(req.headers, body);
    } catch (err) {
      console.error('  Payme xatosi:', err.message);
      reply = {
        jsonrpc: '2.0',
        id: body?.id ?? null,
        error: { code: -32400, message: 'System error' },
      };
    }
    send(res, 200, reply);
    return true;
  }
  const cm = pathname.match(/^\/api\/click\/(prepare|complete)$/);
  if (cm) {
    const raw = (await readBody(req, 64 * 1024)).toString('utf8');
    const type = String(req.headers['content-type'] || '');
    let params;
    if (type.includes('application/json')) {
      try {
        params = JSON.parse(raw);
      } catch {
        params = {};
      }
    } else params = Object.fromEntries(new URLSearchParams(raw));
    let reply;
    try {
      reply = await billing.click(cm[1] === 'prepare' ? 0 : 1, params);
    } catch (err) {
      console.error('  Click xatosi:', err.message);
      reply = { error: -7, error_note: 'Failed to update user' };
    }
    send(res, 200, reply);
    return true;
  }
  return false;
}

/** Mijoz: tarif yoki qo'shimcha soat uchun to'lov havolasi; o'z buyurtmalari. */
async function handleBilling(req, res, parts) {
  if (!SERVER_MODE) throw new HttpError(404, 'Topilmadi');
  if (parts[2] === 'orders' && req.method === 'GET')
    return send(res, 200, { orders: billing ? billing.ordersOf(req.user.username) : [] });
  if (parts[2] === 'checkout' && req.method === 'POST') {
    if (req.user.admin) throw new HttpError(400, 'Administrator hisobi uchun to‘lov kerak emas');
    if (users && users.get(req.user.username)?.role === 'member')
      throw new HttpError(403, 'Tarifni kompaniya hisobi egasi tanlaydi');
    if (!billing)
      throw new HttpError(
        503,
        'Onlayn to‘lov hali yoqilmagan.' + (CONTACT ? ` Biz bilan bog‘laning: ${CONTACT}` : ''),
      );
    const body = await readJson(req);
    try {
      const { order, url } = await billing.createOrder(req.user.username, {
        item: String(body.item || ''),
        qty: Number(body.qty) || 1,
        provider: String(body.provider || ''),
      });
      return send(res, 200, { order, url });
    } catch (err) {
      if (err.status) throw new HttpError(err.status, err.message);
      throw err;
    }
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
      meetings: meetings.map((x) => ({ ...publicMeeting(x), canManage: canManage(req.user, x) })),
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
  if (parts[1] === 'orgs' && parts.length === 2 && m === 'GET') {
    requireAdmin(req);
    if (!users) throw new HttpError(404, 'Kompaniyalar faqat server rejimida bor');
    return send(res, 200, { orgs: users.listOrgs() });
  }
  if (parts[1] === 'org') return handleOrg(req, res, parts, url);
  if (parts[1] === 'telegram' && parts[2] === 'link' && parts.length === 3)
    return handleTelegramLink(req, res);
  if (parts[1] === 'me' && m === 'POST') {
    // Xodim/mijoz o'z profilini (kompaniya va jamoa — tahlil uchun) o'zgartiradi.
    if (req.user.admin || !users)
      throw new HttpError(400, 'Administrator Sozlamalar’dan foydalanadi');
    const body = await readJson(req);
    try {
      await users.updateProfile(req.user.username, {
        name: typeof body.name === 'string' ? body.name : undefined,
        company: typeof body.company === 'string' ? body.company : undefined,
        team: typeof body.team === 'string' ? body.team : undefined,
      });
    } catch (err) {
      if (err instanceof UserError) throw new HttpError(err.status, err.message);
      throw err;
    }
    return send(res, 200, { settings: publicSettings(req.user) });
  }
  if (parts[1] === 'billing') return handleBilling(req, res, parts);
  if (parts[1] === 'tasks' && parts.length === 2 && m === 'GET') return handleTaskBoard(req, res);
  if (parts[1] === 'weekly' && parts.length === 2 && m === 'GET') {
    return send(res, 200, { report: buildWeekly(await clientEntries(req.user)) });
  }
  if (parts[1] === 'clients' && parts.length === 2 && m === 'GET') {
    return send(res, 200, { clients: listClients(await clientEntries(req.user)) });
  }
  if (parts[1] === 'brief' && parts.length === 2 && m === 'GET') {
    const brief = await briefFor(req.user, url.searchParams.get('client') || '');
    if (!brief) throw new HttpError(404, 'Bu mijoz bilan tahlil qilingan suhbat topilmadi');
    return send(res, 200, { brief });
  }
  if (parts[1] === 'telegram' && parts.length === 2 && m === 'GET')
    return send(res, 200, { enabled: Boolean(telegram), bot: telegram?.botUsername || '' });
  if (parts[1] === 'upload' && m === 'POST') return handleUpload(req, res, url);
  if (parts[1] === 'meetings' && parts.length === 2 && m === 'POST') {
    const body = await readJson(req);
    const meeting = await withUserLock(req.user.username, async () => {
      await assertQuota(req.user);
      return createMeeting({
        owner: req.user.username,
        org: orgIdOf(req.user.username),
        note: String(body.note || '').slice(0, 500),
      });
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
    // Savol berish suhbatni o'zgartirmaydi: ko'ra oladigan har kim so'ray oladi. Claude javobi uzoq davom
    // etishi mumkin, shuning uchun suhbat navbatidan (withMeetingLock) tashqarida bajariladi.
    if (action === 'ask') return handleAsk(req, res, meeting);
    if (m !== 'GET' && !canManage(req.user, meeting))
      throw new HttpError(403, 'Bu suhbatni faqat muallifi yoki kompaniya egasi o‘zgartiradi');
    if (!action && m === 'GET') return send(res, 200, { meeting: publicMeeting(meeting) });
    // O'zgartiruvchi amallar shu suhbat bo'yicha navbat bilan bajariladi (parallel so'rovlar audioni buzmasin).
    // Parcha tanasi navbatdan oldin o'qiladi — sekin tarmoq boshqa so'rovlarni ushlab turmasin.
    if (action === 'chunk' && m === 'POST') {
      const body = await readBody(req, MAX_CHUNK_BYTES);
      return withMeetingLock(meeting.id, () => handleChunk(req, res, url, meeting, body));
    }
    return withMeetingLock(meeting.id, () => meetingAction(req, res, url, meeting, action));
  }
  throw new HttpError(404, 'Topilmadi');
}

async function meetingAction(req, res, url, meeting, action) {
  const m = req.method;
  {
    if (!action && m === 'DELETE') {
      if (meeting.status === 'processing')
        throw new HttpError(409, 'Suhbat hozir qayta ishlanmoqda');
      await whenIdle(meeting.id); // holat «xato», lekin yozuv hali tugamagan bo'lishi mumkin
      await deleteMeeting(meeting.id);
      return send(res, 200, { ok: true });
    }
    if (action === 'segment-done' && m === 'POST') return handleSegmentDone(req, res, url, meeting);
    if (action === 'kp') {
      if (meeting.status !== 'ready') throw new HttpError(409, 'Suhbat hali tahlil qilinmagan');
      if (m === 'GET') {
        const p = await loadProposal(meeting);
        if (!p) throw new HttpError(404, 'Tahlil topilmadi');
        return send(res, 200, { ...p, shared: Boolean(meeting.share?.token) });
      }
      if (m === 'PUT') {
        const kp = sanitizeProposal(await readJson(req));
        await fsp.writeFile(meetingFile(meeting.id, 'kp.json'), JSON.stringify(kp, null, 2));
        return send(res, 200, { kp, edited: true });
      }
      if (m === 'DELETE') {
        // Tahrirlarni bekor qilish: tahlildan yangi qoralama.
        await fsp.rm(meetingFile(meeting.id, 'kp.json'), { force: true });
        return send(res, 200, await loadProposal(meeting));
      }
    }
    if (action === 'telegram') return handleTelegramSend(req, res, meeting);
    if (action === 'tasks') return handleMeetingTasks(req, res, url, meeting);
    if (action === 'audio' && m === 'GET') {
      const segments = playableSegments(meeting).map((s) => ({
        ...s,
        url: `/m/${meeting.id}/audio/${encodeURIComponent(s.file)}`,
      }));
      return send(res, 200, {
        id: meeting.id,
        title: meeting.title || '',
        createdAt: meeting.createdAt,
        durationMs: meeting.durationMs || null,
        hasTranscript: meeting.status === 'ready',
        segments,
      });
    }
    if (action === 'share') {
      if (m === 'POST') {
        if (meeting.status !== 'ready') throw new HttpError(409, 'Suhbat hali tahlil qilinmagan');
        if (!meeting.share?.token) {
          meeting.share = {
            token: crypto.randomBytes(18).toString('base64url'),
            createdAt: new Date().toISOString(),
            by: req.user.username,
          };
          await saveMeeting(meeting);
        }
        return send(res, 200, { path: `/s/${meeting.share.token}`, shared: true });
      }
      if (m === 'DELETE') {
        delete meeting.share;
        await saveMeeting(meeting);
        return send(res, 200, { shared: false });
      }
    }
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
        await charge(meeting);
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

// ---------------------------------------------------------------- Vazifalarni Telegram'ga yuborish
async function handleTelegramWebhook(req, res) {
  if (!telegram.checkSecret(req.headers['x-telegram-bot-api-secret-token']))
    return send(res, 401, { ok: false });
  let update;
  try {
    update = JSON.parse((await readBody(req, 1024 * 1024)).toString('utf8'));
  } catch {
    return send(res, 200, { ok: true }); // buzuq yangilanishni Telegram qayta yubormasin
  }
  await telegram.handleUpdate(update).catch((err) => console.warn(`  Telegram: ${err.message}`));
  return send(res, 200, { ok: true });
}

// Bir foydalanuvchi soatiga ko'pi bilan shuncha odamga yuboradi (botni spam uchun ishlatmaslik).
const TG_HOURLY = envInt('TELEGRAM_HOURLY_LIMIT', 100);
const tgSent = new Map();
// ---- Suhbatga savol berish
const ASK_HOURLY = Math.max(1, Number(process.env.ASK_HOURLY_LIMIT || 30) || 30);
const ASK_HISTORY = 30;
const askWindow = new Map(); // username -> {start, count}
function askAllow(username) {
  const now = Date.now();
  const w = askWindow.get(username);
  const cur = w && now - w.start < 3600_000 ? w : { start: now, count: 0 };
  if (cur.count >= ASK_HOURLY) return false;
  cur.count++;
  askWindow.set(username, cur);
  return true;
}

// Savol berish tarif bo'yicha: Pro va Jamoa (mahalliy rejim va administrator — cheklovsiz).
const ASK_LOCKED = 'Suhbatga savol berish Pro va Jamoa tariflarida bor';
const canAsk = (user) => (users && !user.admin ? Boolean(users.features(user.username).ask) : true);

/** GET — oldingi savollar; POST {question} — Claude transkriptdan vaqt belgilari bilan javob beradi. */
async function handleAsk(req, res, meeting) {
  const allowed = canAsk(req.user);
  if (req.method === 'GET') return send(res, 200, { asks: meeting.asks || [], allowed });
  if (req.method !== 'POST') throw new HttpError(405, 'Ruxsat etilmagan usul');
  if (!allowed) throw new HttpError(402, ASK_LOCKED);
  if (meeting.status !== 'ready') throw new HttpError(409, 'Suhbat hali tahlil qilinmagan');
  const body = await readJson(req);
  let question;
  try {
    question = cleanQuestion(body.question);
  } catch (err) {
    throw new HttpError(err.status || 400, err.message);
  }
  if (!askAllow(req.user.username))
    throw new HttpError(429, 'Bir soatda juda ko‘p savol berildi. Birozdan keyin urinib ko‘ring');
  const transcript = await fsp
    .readFile(meetingFile(meeting.id, 'transcript.txt'), 'utf8')
    .catch(() => '');
  let result;
  try {
    result = await askMeeting({
      question,
      transcript,
      meeting,
      settings: readSettings(),
      demo: DEMO,
    });
  } catch (err) {
    if (err.status) throw new HttpError(err.status, err.message);
    console.error(`[${meeting.id}] savolga javob olinmadi:`, err);
    throw new HttpError(502, 'Javob olinmadi. Birozdan keyin qayta urinib ko‘ring');
  }
  const entry = {
    id: crypto.randomBytes(6).toString('hex'),
    question,
    answer: result.answer,
    cites: result.cites,
    by: req.user.username,
    at: new Date().toISOString(),
  };
  await withMeetingLock(meeting.id, async () => {
    const fresh = await loadMeeting(meeting.id);
    fresh.asks = [...(fresh.asks || []), entry].slice(-ASK_HISTORY);
    if (result.usage)
      fresh.askCost = {
        usd:
          fresh.askCost?.usd === null || result.usd === null
            ? null
            : (fresh.askCost?.usd || 0) + result.usd,
        inputTokens:
          (fresh.askCost?.inputTokens || 0) +
          (Number(result.usage.input_tokens) || 0) +
          (Number(result.usage.cache_read_input_tokens) || 0) +
          (Number(result.usage.cache_creation_input_tokens) || 0),
        outputTokens:
          (fresh.askCost?.outputTokens || 0) + (Number(result.usage.output_tokens) || 0),
        count: (fresh.askCost?.count || 0) + 1,
      };
    await saveMeeting(fresh);
  });
  return send(res, 200, { ask: entry });
}

function tgAllow(username, n) {
  const now = Date.now();
  const w = tgSent.get(username);
  const cur = w && now - w.start < 3600_000 ? w : { start: now, count: 0 };
  if (cur.count + n > TG_HOURLY) return false;
  cur.count += n;
  tgSent.set(username, cur);
  return true;
}

/** GET — kimga nechta vazifa va oldin kimga yuborilgan; POST {recipients:[{key, username}]} — yuborish. */
async function handleTelegramSend(req, res, meeting) {
  if (!telegram) throw new HttpError(404, 'Telegram orqali yuborish yoqilmagan');
  if (meeting.status !== 'ready') throw new HttpError(409, 'Suhbat hali tahlil qilinmagan');
  const analysis = await readAnalysis(meeting.id);
  if (!analysis) throw new HttpError(404, 'Tahlil topilmadi');
  const groups = tasksByOwner(analysis);
  const saved = meeting.telegram || {};
  const view = () =>
    groups.map((g) => {
      const r = saved[g.key] || {};
      let status = r.status || '';
      let link = '';
      if (status === 'waiting') {
        const p = telegram.pendingFor(meeting.id, g.key);
        if (p) link = p.link;
        else status = telegram.deliveredFor(meeting.id, g.key) ? 'sent' : 'expired';
      }
      return {
        key: g.key,
        owner: g.owner,
        count: g.items.length,
        titles: g.items.map((t) => t.title),
        username: r.username || '',
        status,
        link,
        at: r.at || null,
      };
    });
  if (req.method === 'GET')
    return send(res, 200, { bot: telegram.botUsername, recipients: view() });
  if (req.method !== 'POST') throw new HttpError(405, 'Ruxsat etilmagan usul');

  const body = await readJson(req);
  const wanted = Array.isArray(body.recipients) ? body.recipients.slice(0, 50) : [];
  if (!wanted.length) throw new HttpError(400, 'Kimga yuborishni tanlang');
  if (!tgAllow(req.user.username, wanted.length))
    throw new HttpError(429, 'Bir soatda juda ko‘p yuborildi. Birozdan keyin urinib ko‘ring');
  const d = docSettingsFor(meeting);
  const sender = (users && users.get(req.user.username)?.name) || req.user.name || '';
  const results = [];
  for (const w of wanted) {
    const g = groups.find((x) => x.key === String(w?.key || ''));
    if (!g) continue;
    const raw = String(w.username || '').trim();
    const username = raw ? normalizeUsername(raw) : '';
    if (raw && !username) {
      results.push({ key: g.key, status: 'error', error: 'Telegram username noto‘g‘ri' });
      continue;
    }
    const done = new Set(Object.keys(meeting.tasks || {}).filter((k) => meeting.tasks[k].done));
    const markup = taskKeyboard(meeting.id, g.items, done);
    const text = formatTasks({
      title: meeting.title || analysis.title,
      createdAt: meeting.createdAt,
      company: d.company,
      sender,
      owner: g.owner,
      items: g.items,
    });
    try {
      const r = await telegram.deliver({
        username,
        text,
        markup,
        meta: { meetingId: meeting.id, owner: g.key, by: req.user.username },
      });
      saved[g.key] = { username, status: r.status, at: new Date().toISOString() };
      results.push({ key: g.key, ...r });
    } catch (err) {
      results.push({ key: g.key, status: 'error', error: err.message });
    }
  }
  meeting.telegram = saved;
  await saveMeeting(meeting);
  return send(res, 200, { results, recipients: view() });
}

// ---------------------------------------------------------------- Vazifa holatini kuzatish
/** GET — suhbat vazifalari holati bilan; PATCH /tasks/<id> {done?, due?} — belgilash yoki muddat. */
async function handleMeetingTasks(req, res, url, meeting) {
  if (meeting.status !== 'ready') throw new HttpError(409, 'Suhbat hali tahlil qilinmagan');
  const analysis = await readAnalysis(meeting.id);
  if (!analysis) throw new HttpError(404, 'Tahlil topilmadi');
  const taskId = url.pathname.split('/')[5];
  const view = () => ({
    tasks: listTasks(meeting, analysis).map((t) => ({
      ...t,
      sentTo: meeting.telegram?.[t.ownerKey]?.username || '',
    })),
    canEdit: canManage(req.user, meeting),
  });
  if (req.method === 'GET' && !taskId) return send(res, 200, view());
  if (req.method !== 'PATCH' || !taskId) throw new HttpError(405, 'Ruxsat etilmagan usul');
  if (!listTasks(meeting, analysis).some((t) => t.id === taskId))
    throw new HttpError(404, 'Vazifa topilmadi');
  const body = await readJson(req);
  const patch = {
    done: typeof body.done === 'boolean' ? body.done : undefined,
    due: body.due === null || typeof body.due === 'string' ? body.due : undefined,
  };
  // meetingAction allaqachon shu suhbat navbatida (withMeetingLock) ishlaydi; holatlar
  // navbatdan oldin o'qilgan bo'lishi mumkin — Telegram'dan kelgan belgini yo'qotmaslik uchun qayta o'qiymiz.
  meeting.tasks = (await loadMeeting(meeting.id)).tasks;
  try {
    updateTask(meeting, taskId, patch, req.user.username);
  } catch (err) {
    throw new HttpError(400, err.message);
  }
  await saveMeeting(meeting);
  return send(res, 200, view());
}

/** Ko'ra oladigan barcha tayyor suhbatlarning vazifalari (vazifa obyekti + suhbat). */
async function accessibleTasks(user) {
  const out = [];
  for (const m of await listMeetings()) {
    if (m.status !== 'ready' || !canAccess(user, m)) continue;
    const analysis = await readAnalysis(m.id);
    if (!analysis) continue;
    for (const t of listTasks(m, analysis)) out.push({ task: t, meeting: m });
  }
  return out;
}

const STATE_ORDER = { overdue: 0, soon: 1, open: 2, done: 3 };
/** Rahbar ko'rinishi: kechikkan va ochiq vazifalar barcha suhbatlar bo'yicha. */
async function handleTaskBoard(req, res) {
  const all = await accessibleTasks(req.user);
  const counts = { open: 0, overdue: 0, soon: 0, done: 0 };
  for (const { task } of all) counts[task.state]++;
  const open = all
    .filter(({ task }) => !task.done)
    .sort(
      (a, b) =>
        STATE_ORDER[a.task.state] - STATE_ORDER[b.task.state] ||
        String(a.task.due || '9999').localeCompare(String(b.task.due || '9999')) ||
        (a.meeting.createdAt < b.meeting.createdAt ? 1 : -1),
    )
    .slice(0, 200)
    .map(({ task, meeting }) => ({
      ...task,
      meetingId: meeting.id,
      meetingTitle: meeting.title || 'Suhbat',
      meetingAt: meeting.createdAt,
      canEdit: canManage(req.user, meeting),
    }));
  return send(res, 200, { counts, tasks: open });
}

// ---------------------------------------------------------------- Uchrashuv oldidan eslatma
/** Foydalanuvchi ko'ra oladigan tayyor suhbatlar tahlili bilan (mijozlar bo'yicha guruhlash uchun). */
async function clientEntries(user) {
  const out = [];
  for (const m of await listMeetings()) {
    if (m.status !== 'ready' || !canAccess(user, m)) continue;
    const analysis = await readAnalysis(m.id);
    if (analysis) out.push({ meeting: m, analysis });
  }
  return out;
}

/** Mijoz (kalit, nom yoki uning bir qismi) bo'yicha eslatma; topilmasa — null. */
async function briefFor(user, query, entries = null) {
  entries ||= await clientEntries(user);
  const client = findClient(listClients(entries), query);
  if (!client) return null;
  return buildBrief(entries.filter((e) => clientKey(e.analysis.client) === client.key));
}

const TG_COMMANDS = ['/eslatma', '/hisobot', '/hisobot_off', '/hisobot_on'];

/** Botdagi buyruqlar (faqat ulangan hisobdan). */
async function onTelegramCommand({ username, command, args, reply }) {
  const user = telegramUser(username);
  if (!user) {
    await telegram.unlinkAccount(username);
    return reply(
      'Bu chat ulangan hisob topilmadi. Saytda «Profil» → «Telegram’ni ulash» orqali qayta ulang.',
    );
  }
  if (command === '/eslatma') return telegramBrief(user, args, reply);
  if (command.startsWith('/hisobot')) return telegramWeekly(user, command, reply);
}

// ---------------------------------------------------------------- Haftalik rahbar hisoboti
/** Hisobotni oladiganlar: administrator, lokal foydalanuvchi va kompaniya egasi (a'zo emas). */
function managerUser(username) {
  const u = telegramUser(username);
  if (!u) return null;
  if (u.admin || !users) return u;
  return users.get(username)?.role === 'member' ? null : u;
}

function companyName(user) {
  if (users && !user.admin) return users.org(orgIdOf(user.username))?.name || '';
  return readSettings().companyName || '';
}

async function weeklyText(user, now = Date.now()) {
  const report = buildWeekly(await clientEntries(user), { now });
  return {
    report,
    text: formatWeekly(report, { url: `${PUBLIC_URL || appUrl}/`, company: companyName(user) }),
  };
}

const DAYS = ['yakshanba', 'dushanba', 'seshanba', 'chorshanba', 'payshanba', 'juma', 'shanba'];
async function telegramWeekly(user, command, reply) {
  if (!managerUser(user.username))
    return reply(
      'Haftalik hisobot kompaniya egasi uchun. Vazifalaringizni saytda ko‘rishingiz mumkin.',
    );
  const when = `har ${DAYS[WEEKLY.day]} soat ${WEEKLY.hour}:00 da`;
  if (command === '/hisobot_off') {
    await telegram.setWeekly(user.username, { on: false });
    return reply(`Haftalik hisobot o‘chirildi. Qayta yoqish: /hisobot_on`);
  }
  if (command === '/hisobot_on') {
    await telegram.setWeekly(user.username, { on: true });
    return reply(`Haftalik hisobot yoqildi: ${when} shu yerga keladi. Hozir olish: /hisobot`);
  }
  if (command === '/hisobot') return reply((await weeklyText(user)).text);
}

/** Belgilangan kun va soatda ulangan rahbarlarga hisobot (har hisobga haftasiga bir marta). */
async function sendWeeklyReports(now = Date.now()) {
  if (!telegram || !WEEKLY.enabled) return 0;
  let sent = 0;
  for (const acc of telegram.linkedAccounts()) {
    const st = telegram.weeklyOf(acc.username);
    if (!st.on) continue;
    const due = weeklyDue(st.lastSent, WEEKLY, now);
    if (!due) continue;
    const user = managerUser(acc.username);
    if (!user) continue;
    const { report, text } = await weeklyText(user, now);
    if (weeklyHasNews(report)) {
      try {
        await telegram.sendTo(acc.chatId, text);
        sent++;
      } catch (err) {
        console.warn(`  Haftalik hisobot yetmadi: ${err.message}`);
        if (err.code !== 403) continue; // keyingi tekshiruvda qayta urinamiz
      }
    }
    await telegram.setWeekly(acc.username, { sent: due });
  }
  return sent;
}

async function telegramBrief(user, query, reply) {
  const entries = await clientEntries(user);
  const clients = listClients(entries);
  if (!clients.length)
    return reply(
      'Hali mijoz nomi aniqlangan suhbat yo‘q. Mijoz bilan suhbatni yozib oling yoki yuboring — keyingi uchrashuv oldidan shu yerda eslatma tayyor bo‘ladi.',
    );
  const hash = query.match(/^#([a-f0-9]{8})$/)?.[1];
  const client = hash
    ? clients.find((c) => clientHash(c.key) === hash)
    : query
      ? findClient(clients, query)
      : null;
  if (!client) {
    const keyboard = clients.slice(0, 8).map((c) => [
      {
        text: `${c.name.slice(0, 40)} · ${c.meetings} ta`,
        callback_data: `cmd:/eslatma #${clientHash(c.key)}`,
      },
    ]);
    return reply(
      query && !hash
        ? `«${esc(query.slice(0, 80))}» nomli mijoz topilmadi. Ro‘yxatdan tanlang:`
        : 'Qaysi mijoz bilan uchrashasiz?',
      { inline_keyboard: keyboard },
    );
  }
  const brief = buildBrief(entries.filter((e) => clientKey(e.analysis.client) === client.key));
  const url = `${PUBLIC_URL || appUrl}/?eslatma=${encodeURIComponent(client.key)}`;
  return reply(formatBrief(brief, { url }));
}

// ---------------------------------------------------------------- Telegram botga audio
const TG_AUDIO_HOURLY = Math.max(1, Number(process.env.TELEGRAM_AUDIO_HOURLY_LIMIT) || 10);
const tgAudio = new Map(); // username -> { start, count }

/** Botga ulangan hisob → server foydalanuvchisi (hisob o'chirilgan bo'lsa — null). */
function telegramUser(username) {
  if (!username) return null;
  if (!auth) return username === LOCAL_USER.username ? LOCAL_USER : null;
  if (username === ADMIN_USER) return { username, name: '', admin: true };
  const u = users?.get(username);
  return u ? { username, name: u.name || '', admin: false } : null;
}

function telegramLinkState(username) {
  const chat = telegram ? telegram.accountChat(username) : null;
  return {
    enabled: Boolean(telegram),
    bot: telegram?.botUsername || '',
    linked: chat ? { name: chat.name, at: chat.at } : null,
    weekly:
      telegram && WEEKLY.enabled && managerUser(username)
        ? { on: telegram.weeklyOf(username).on, day: WEEKLY.day, hour: WEEKLY.hour }
        : null,
  };
}

/** «Telegram’ni ulash»: GET — holat, POST — bir martalik havola, DELETE — uzish. */
async function handleTelegramLink(req, res) {
  const username = req.user.username;
  if (req.method === 'GET') {
    return send(res, 200, telegramLinkState(username));
  }
  if (!telegram) throw new HttpError(404, 'Telegram bot yoqilmagan');
  if (req.method === 'PUT') {
    const body = await readJson(req);
    if (typeof body.weekly !== 'boolean') throw new HttpError(400, 'weekly: true yoki false');
    if (!managerUser(username)) throw new HttpError(403, 'Haftalik hisobot kompaniya egasi uchun');
    await telegram.setWeekly(username, { on: body.weekly });
    return send(res, 200, telegramLinkState(username));
  }
  if (req.method === 'POST') {
    try {
      return send(res, 200, await telegram.linkAccount(username));
    } catch (err) {
      if (err instanceof TelegramError) throw new HttpError(503, err.message);
      throw err;
    }
  }
  if (req.method === 'DELETE') {
    await telegram.unlinkAccount(username);
    return send(res, 200, { linked: null });
  }
  throw new HttpError(405, 'Ruxsat etilmagan usul');
}

/** Botga yuborilgan ovozli xabar/audio: suhbat yaratiladi, natija tayyor bo'lgach shu chatga qaytadi. */
async function onTelegramAudio({ chatId, username, media, reply }) {
  const user = telegramUser(username);
  if (!user) {
    await telegram.unlinkAccount(username);
    return reply(
      'Bu chat ulangan hisob topilmadi. Saytda «Profil» → «Telegram’ni ulash» orqali qayta ulang.',
    );
  }
  const now = Date.now();
  const w = tgAudio.get(username);
  const cur = w && now - w.start < 3600_000 ? w : { start: now, count: 0 };
  if (cur.count >= TG_AUDIO_HOURLY)
    return reply('Bir soatda juda ko‘p yozuv yuborildi. Birozdan keyin urinib ko‘ring.');
  cur.count++;
  tgAudio.set(username, cur);
  let meeting;
  try {
    meeting = await ingestAudio({
      user,
      name: media.name,
      ext: media.ext,
      durationClaim: media.durationMs,
      source: 'telegram',
      extra: { notifyChat: chatId },
      fill: (dest) =>
        telegram.downloadFile(media.fileId, dest).catch((err) => {
          if (err instanceof TelegramError && err.code === 413)
            throw new HttpError(
              413,
              'Telegram bot orqali 20 MB gacha fayl qabul qilinadi. Kattaroq yozuvni saytda yuklang.',
            );
          throw err;
        }),
    });
  } catch (err) {
    if (err instanceof HttpError || err instanceof TelegramError) return reply(esc(err.message));
    throw err;
  }
  await reply(
    'Qabul qilindi ✓ Tahlil qilinmoqda. Tayyor bo‘lishi bilan xulosa va vazifalarni shu yerga yuboraman.',
  );
  notifyTelegramWhenReady(meeting.id);
}

/** Tahlil tugagach (server qayta ishga tushgan bo'lsa ham) natijani botga yozuv yuborgan chatga yuboradi. */
function notifyTelegramWhenReady(meetingId) {
  (async () => {
    await whenIdle(meetingId);
    if (!telegram) return;
    const m = await loadMeeting(meetingId).catch(() => null);
    if (!m?.notifyChat) return;
    if (m.status === 'processing') return; // boshqa ishlov hali davom etmoqda — o'sha tugaganda
    const chatId = m.notifyChat;
    let text;
    let markup = null;
    if (m.status === 'ready') {
      const analysis = (await readAnalysis(m.id)) || {};
      const tasks = listTasks(m, analysis);
      text = formatDigest({
        title: m.title,
        createdAt: m.createdAt,
        analysis,
        tasks,
        url: `${PUBLIC_URL || appUrl}/m/${m.id}/presentation.html`,
      });
      markup = taskKeyboard(m.id, tasks, new Set(tasks.filter((t) => t.done).map((t) => t.id)));
    } else
      text = `Yozuvni tahlil qilib bo‘lmadi: ${esc(m.error || 'noma’lum xato')}\nSaytda suhbatni ochib qayta urinib ko‘rishingiz mumkin.`;
    await withMeetingLock(m.id, async () => {
      const fresh = await loadMeeting(m.id);
      delete fresh.notifyChat;
      await saveMeeting(fresh);
    });
    await telegram.sendTo(chatId, text, markup);
  })().catch((err) => console.warn(`  Telegram: natija yuborilmadi (${err.message})`));
}

/** Telegram'dagi «bajarildi» tugmasi: faqat shu vazifalar yuborilgan chat belgilay oladi. */
async function onTaskToggle({ meetingId, taskId, chatId }) {
  if (!isValidMeetingId(meetingId)) return { ok: false };
  const meeting = await loadMeeting(meetingId).catch(() => null);
  if (!meeting || meeting.status !== 'ready') return { ok: false, error: 'Suhbat topilmadi' };
  const analysis = await readAnalysis(meetingId);
  const task = listTasks(meeting, analysis).find((t) => t.id === taskId);
  if (!task) return { ok: false, error: 'Vazifa suhbatdan olib tashlangan' };
  // Vazifa egasi (unga yuborilgan) yoki botga yozuvni yuborgan, suhbatni boshqara oladigan hisob.
  const account = telegramUser(telegram.accountOf(chatId));
  if (
    !telegram.isRecipient(meetingId, task.ownerKey, chatId) &&
    !(account && canManage(account, meeting))
  )
    return { ok: false, error: 'Bu vazifa sizga yuborilmagan' };
  return withMeetingLock(meetingId, async () => {
    const fresh = await loadMeeting(meetingId);
    const done = !fresh.tasks?.[taskId]?.done;
    const st = updateTask(fresh, taskId, { done }, `telegram:${chatId}`);
    await saveMeeting(fresh);
    return { ok: true, done: st.done };
  });
}

/** Muddatga bir kun qolganda vazifa egasiga Telegram'da eslatma (bitta muddat uchun bir marta). */
async function sendTaskReminders(now = Date.now()) {
  if (!telegram) return 0;
  let sent = 0;
  for (const m of await listMeetings()) {
    if (m.status !== 'ready') continue;
    const analysis = await readAnalysis(m.id);
    if (!analysis) continue;
    for (const t of listTasks(m, analysis, { now })) {
      if (!reminderDue(t, m.tasks?.[t.id], { now })) continue;
      const chats = telegram.recipientChats(m.id, t.ownerKey);
      if (!chats.length) continue;
      const text = [
        `⏰ <b>Ertaga muddat</b> (${esc(dueLabel(t))})`,
        '',
        esc(t.title),
        `<i>${esc(m.title || analysis.title || 'Suhbat')}</i>`,
        '',
        'Bajarilgan bo‘lsa, pastdagi tugmani bosing.',
      ].join('\n');
      const markup = {
        inline_keyboard: [[{ text: '☐ Bajarildi', callback_data: `t:${m.id}:${t.id}` }]],
      };
      let ok = false;
      for (const chatId of chats) {
        try {
          await telegram.sendTo(chatId, text, markup);
          ok = true;
        } catch (err) {
          console.warn(`  Telegram eslatma yetmadi: ${err.message}`);
        }
      }
      if (ok) {
        sent++;
        await withMeetingLock(m.id, async () => {
          const fresh = await loadMeeting(m.id);
          fresh.tasks ||= {};
          fresh.tasks[t.id] = { ...(fresh.tasks[t.id] || {}), reminded: t.due };
          await saveMeeting(fresh);
        });
      }
    }
  }
  return sent;
}

async function serveFile(res, file, { download, range } = {}) {
  const stat = await fsp.stat(file).catch(() => null);
  if (!stat || !stat.isFile()) throw new HttpError(404, 'Topilmadi');
  const type = STATIC_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const headers = {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(type.startsWith('text/html') ? { 'Content-Security-Policy': cspFor(file) } : {}),
    ...(download ? { 'Content-Disposition': `attachment; filename="${download}"` } : {}),
  };
  // Audio pleyer yozuvning o'rtasiga o'tishi uchun Range (206) kerak.
  const isMedia = type.startsWith('audio/') || type.startsWith('video/');
  if (isMedia) headers['Accept-Ranges'] = 'bytes';
  const r = isMedia ? parseRange(range, stat.size) : null;
  if (r === 'invalid') {
    res.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}` });
    return res.end();
  }
  if (r) {
    res.writeHead(206, {
      ...headers,
      'Content-Length': r.end - r.start + 1,
      'Content-Range': `bytes ${r.start}-${r.end}/${stat.size}`,
    });
    return fs.createReadStream(file, { start: r.start, end: r.end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  fs.createReadStream(file).pipe(res);
}

// Eshitish uchun izlanadigan nusxa (audio/.play/<fayl>): bir marta yasaladi, asl fayl o'zgarsa yangilanadi.
const remuxing = new Map();
async function playableFile(meetingId, seg) {
  const src = meetingFile(meetingId, `audio/${seg.file}`);
  if (!/\.(webm|ogg)$/i.test(seg.file) || !seg.closed) return src;
  const dst = meetingFile(meetingId, `audio/.play/${seg.file}`);
  const [a, b] = await Promise.all([
    fsp.stat(src).catch(() => null),
    fsp.stat(dst).catch(() => null),
  ]);
  if (!a) return src;
  if (b && b.mtimeMs >= a.mtimeMs) return dst;
  const key = dst;
  if (!remuxing.has(key))
    remuxing.set(
      key,
      fsp
        .mkdir(path.dirname(dst), { recursive: true })
        .then(() => remuxSeekable(src, dst))
        .catch(() => false)
        .finally(() => remuxing.delete(key)),
    );
  return (await remuxing.get(key)) ? dst : src;
}

const MEETING_FILES = new Set([
  'presentation.html',
  'transcript.txt',
  'xulosa.md',
  'analysis.json',
]);

async function serveShared(res, token) {
  const want = Buffer.from(token);
  const meeting = (await listMeetings()).find((m) => {
    const t = m.share?.token;
    if (typeof t !== 'string' || t.length !== token.length) return false;
    return crypto.timingSafeEqual(Buffer.from(t), want);
  });
  if (!meeting || meeting.status !== 'ready')
    throw new HttpError(404, 'Havola topilmadi yoki o‘chirilgan');
  const p = await loadProposal(meeting);
  if (!p) throw new HttpError(404, 'Topilmadi');
  return sendHtml(
    res,
    renderProposal(p.kp, meeting, { branding: docSettingsFor(meeting).branding }),
    {
      'X-Robots-Tag': 'noindex',
      'Referrer-Policy': 'no-referrer',
    },
  );
}

async function route(req, res) {
  // Konteyner/proksi holat tekshiruvi: hech qanday ma'lumot qaytarmaydi, Host tekshirilmaydi.
  if (req.url === '/healthz' && (req.method === 'GET' || req.method === 'HEAD'))
    return send(res, shuttingDown ? 503 : 200, { ok: !shuttingDown });
  // To'lov tizimlarining serverdan-serverga chaqiruvlari: Origin yo'q, o'z imzosi/paroli bilan tekshiriladi.
  if (billing && req.method === 'POST' && (await handlePaymentCallback(req, res))) return;
  // Telegram bot yangilanishlari (server rejimi, webhook): o'z sir sarlavhasi bilan tekshiriladi.
  if (telegram && req.method === 'POST' && req.url === '/api/telegram/webhook')
    return handleTelegramWebhook(req, res);
  assertAllowed(req);
  const url = new URL(req.url, `http://localhost:${PORT}`);
  // Mijozga yuborilgan KP havolasi: kirishsiz, faqat KP (ichki ma'lumotlarsiz).
  const sm = url.pathname.match(/^\/s\/([A-Za-z0-9_-]{20,40})$/);
  if (sm && (req.method === 'GET' || req.method === 'HEAD')) return serveShared(res, sm[1]);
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
    return send(res, 200, html, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': DOC_CSP,
    });
  }
  // /m/<id>/<fayl>
  const mm = url.pathname.match(/^\/m\/([^/]+)\/([^/]+)$/);
  // /m/<id>/play?t=<soniya> — yozuvni kerakli joydan eshitish sahifasi (transkript bilan).
  if (mm && mm[2] === 'play') {
    if (!isValidMeetingId(mm[1])) throw new HttpError(404, 'Topilmadi');
    const meeting = await loadMeeting(mm[1]).catch(() => null);
    if (!meeting || !canAccess(req.user, meeting)) throw new HttpError(404, 'Topilmadi');
    return serveFile(res, path.join(PUBLIC_DIR, 'play.html'));
  }
  if (mm) {
    if (!isValidMeetingId(mm[1]) || !(MEETING_FILES.has(mm[2]) || mm[2] === 'kp.html'))
      throw new HttpError(404, 'Topilmadi');
    const owned = await loadMeeting(mm[1]).catch(() => null);
    if (!owned || !canAccess(req.user, owned)) throw new HttpError(404, 'Topilmadi');
    if (mm[2] === 'kp.html') {
      const p = await loadProposal(owned);
      if (!p) throw new HttpError(404, 'Topilmadi');
      return sendHtml(
        res,
        renderProposal(p.kp, owned, { branding: docSettingsFor(owned).branding }),
      );
    }
    // Prezentatsiya saqlangan tahlildan har safar yig'iladi: qisqa (kompaniya bo'limlari) yoki ?full=1 — to'liq.
    if (mm[2] === 'presentation.html' && !url.searchParams.has('download')) {
      const analysis = owned.status === 'ready' ? await readAnalysis(owned.id) : null;
      if (analysis) {
        const full = url.searchParams.get('full') === '1';
        const d = docSettingsFor(owned);
        return sendHtml(
          res,
          renderPresentation(analysis, owned, {
            ...(full
              ? {}
              : { short: true, sections: d.sections || DEFAULT_SECTIONS, fullHref: '?full=1' }),
            ...(playableSegments(owned).length ? { playHref: `/m/${owned.id}/play` } : {}),
          }),
        );
      }
    }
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
    if (url.searchParams.has('download'))
      return serveFile(res, meetingFile(am[1], `audio/${seg.file}`), {
        download: `${am[1]}-${seg.file}`,
      });
    return serveFile(res, await playableFile(am[1], seg), { range: req.headers.range });
  }

  const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const file = path.join(PUBLIC_DIR, path.normalize(rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, 'Topilmadi');
  return serveFile(res, file);
}

let shuttingDown = false;
const server = http.createServer((req, res) => {
  res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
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
const telegramNotifyLater = []; // natijasi botga hali yuborilmagan suhbatlar (bot ishga tushgach)
async function recover() {
  for (const meeting of await listMeetings()) {
    if (meeting.notifyChat) telegramNotifyLater.push(meeting.id);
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
// To'xtatish (deploy, Ctrl+C): yangi so'rov qabul qilinmaydi, diskka yozilayotgan meeting.json lar tugatiladi.
// Tahlil jarayoni keyingi ishga tushishda recover() orqali davom etadi.
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n  ${signal}: to‘xtatilmoqda…`);
  const force = setTimeout(() => process.exit(0), 10_000);
  force.unref();
  // Yangi ulanish qabul qilinmaydi; davom etayotgan so'rovlar (parcha, yuklash) tugashini kutamiz,
  // keyin navbatdagi meeting.json yozuvlarini. 10 soniyadan oshsa — majburan chiqish.
  const closed = new Promise((resolve) => server.close(resolve));
  server.closeIdleConnections?.();
  await closed;
  await flushWrites().catch(() => {});
  await telegram?.stop();
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

await recover();
if (TELEGRAM_CONFIG) {
  telegram = createTelegram({
    dataDir: DATA_DIR,
    config: TELEGRAM_CONFIG,
    hooks: {
      onTaskToggle,
      onAudio: onTelegramAudio,
      onCommand: onTelegramCommand,
      commands: TG_COMMANDS,
    },
  });
  const bot = await telegram.init();
  for (const id of telegramNotifyLater.splice(0)) notifyTelegramWhenReady(id);
  if (SERVER_MODE)
    telegram
      .setWebhook(`${PUBLIC_URL}/api/telegram/webhook`)
      .catch((err) => console.warn(`  Telegram webhook o‘rnatilmadi: ${err.message}`));
  else if (TELEGRAM_CONFIG.polling) telegram.startPolling();
  console.log(`  Telegram bot:               ${bot ? `@${bot}` : 'nomi aniqlanmadi'}`);
  // Muddat eslatmalari: har REMIND_MINUTES daqiqada tekshiriladi (0 — o'chirilgan).
  if (REMIND_MINUTES > 0) {
    const tick = () =>
      sendTaskReminders().catch((err) => console.warn(`  Eslatmalar xatosi: ${err.message}`));
    setTimeout(tick, Math.min(30_000, REMIND_MINUTES * 60_000)).unref();
    setInterval(tick, REMIND_MINUTES * 60_000).unref();
  }
  // Haftalik rahbar hisoboti: WEEKLY.checkMs da bir tekshiriladi, yuborish kuni va soatini o'zi biladi.
  if (WEEKLY.enabled) {
    let running = false; // oldingi tekshiruv tugamaguncha yangisi boshlanmaydi (ikki marta yubormaslik)
    const tick = () => {
      if (running) return;
      running = true;
      sendWeeklyReports()
        .catch((err) => console.warn(`  Haftalik hisobot xatosi: ${err.message}`))
        .finally(() => (running = false));
    };
    setTimeout(tick, Math.min(30_000, WEEKLY.checkMs)).unref();
    setInterval(tick, WEEKLY.checkMs).unref();
  }
}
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

// Suhbatdagi vazifalarni ishtirokchilarga Telegram bot orqali yuborish.
//
// Telegram cheklovi: bot odamga birinchi bo'lib yoza olmaydi va @username bo'yicha chat_id ni topa olmaydi —
// odam botga bir marta /start bosishi kerak. Shuning uchun oqim:
//  1. Odam botni avval ishga tushirgan bo'lsa (username → chat_id bizda bor) — xabar darhol yetadi.
//  2. Bo'lmasa, xabar navbatga qo'yiladi va shu odam uchun shaxsiy havola (t.me/<bot>?start=<token>) qaytadi.
//     Havolani ochib Start bosgan zahoti (yoki shu username bilan botga istalgan vaqtda /start bosganda)
//     navbatdagi vazifalar unga yetadi va keyingi safar to'g'ridan-to'g'ri boradi.
// Bot tokeni faqat serverda (env), mijoz hech qanday kalit kiritmaydi.
//
// Botga audio: foydalanuvchi saytda «Telegram’ni ulash» havolasini (t.me/<bot>?start=acc_<token>) ochadi —
// chat uning hisobiga bog'lanadi. Shundan keyin botga yuborgan ovozli xabar yoki audio fayli shu hisobda
// suhbat bo'lib tahlil qilinadi va qisqa xulosa bilan vazifalar shu chatga qaytadi (hooks.onAudio).
// Bog'lanishlar va navbat DATA_DIR/telegram.json da (fayl 0600).
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildActions, formatDate } from './presentation.mjs';
import { keyOf, taskId, UNASSIGNED } from './tasks.mjs';

const PENDING_TTL_MS = 14 * 24 * 3600_000; // navbatdagi xabar 14 kun kutadi
const MAX_TEXT = 4000; // Telegram chegarasi 4096 belgi
const MAX_BUTTONS = 40;
const UPDATES = ['message', 'callback_query']; // bitta xabardagi «bajarildi» tugmalari
const LINK_TTL_MS = 30 * 60_000; // «Telegram’ni ulash» havolasi 30 daqiqa amal qiladi
/** Bot API getFile orqali 20 MB dan katta fayl yuklab bo'lmaydi. */
export const TG_MAX_FILE_BYTES = 20 * 1024 * 1024;
const AUDIO_EXTS = new Set([
  'ogg',
  'oga',
  'opus',
  'mp3',
  'm4a',
  'mp4',
  'wav',
  'aac',
  'flac',
  'webm',
]);
const MIME_EXT = {
  'audio/ogg': 'ogg',
  'audio/opus': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/webm': 'webm',
};

/**
 * Xabardagi audio: ovozli xabar, audio yoki audio-hujjat. Video va boshqa fayllar — { unsupported }.
 * ext — serverdagi yuklash turlaridan biri (oga/opus → ogg, chunki ichi ogg/opus).
 */
export function audioFromMessage(msg) {
  const pick = (f, fallbackName) => {
    const name = String(f.file_name || fallbackName || 'audio').slice(0, 200);
    const mime = String(f.mime_type || '').toLowerCase();
    let ext = path.extname(name).slice(1).toLowerCase();
    if (!AUDIO_EXTS.has(ext)) ext = MIME_EXT[mime] || '';
    if (ext === 'oga' || ext === 'opus') ext = 'ogg';
    if (!ext) return { unsupported: true };
    return {
      fileId: String(f.file_id || ''),
      name,
      ext,
      size: Number(f.file_size) || 0,
      durationMs: Math.max(0, Number(f.duration) || 0) * 1000,
    };
  };
  if (msg?.voice) return pick(msg.voice, 'Ovozli xabar.ogg');
  if (msg?.audio) return pick(msg.audio, 'Audio');
  if (msg?.document) {
    const mime = String(msg.document.mime_type || '').toLowerCase();
    const ext = path
      .extname(String(msg.document.file_name || ''))
      .slice(1)
      .toLowerCase();
    if (mime.startsWith('audio/') || AUDIO_EXTS.has(ext)) return pick(msg.document, 'Audio');
    return { unsupported: true };
  }
  if (msg?.video || msg?.video_note) return { unsupported: true };
  return null;
}

export function telegramConfig(env = process.env) {
  const token = String(env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!token) return null;
  return {
    token,
    apiBase: String(env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, ''),
    botUsername: normalizeUsername(env.TELEGRAM_BOT_USERNAME || '') || '',
    polling: env.TELEGRAM_POLLING !== '0',
    // Webhook so'rovlari shu sir bilan keladi (X-Telegram-Bot-Api-Secret-Token). Alohida berilmasa, tokendan.
    secret:
      String(env.TELEGRAM_WEBHOOK_SECRET || '').trim() ||
      crypto.createHash('sha256').update(`tinglovchi-webhook:${token}`).digest('hex').slice(0, 48),
  };
}

/** «@Aziz_dev», «t.me/aziz_dev», «https://t.me/aziz_dev» → «aziz_dev». Noto'g'ri bo'lsa — null. */
export function normalizeUsername(input) {
  let s = String(input || '').trim();
  s = s.replace(/^(https?:\/\/)?(www\.)?(t|telegram)\.me\//i, '').replace(/^@/, '');
  s = s.split(/[/?#]/)[0].toLowerCase();
  return /^[a-z][a-z0-9_]{3,31}$/.test(s) ? s : null;
}

/** Vazifalar egasi bo'yicha guruhlanadi: [{ key, owner, items }]. «Belgilanmagan» — oxirida. */
export function tasksByOwner(analysis) {
  const groups = new Map();
  for (const item of buildActions(analysis || {})) {
    const owner = String(item.owner || '').trim() || UNASSIGNED;
    const key = keyOf(owner);
    if (!groups.has(key)) groups.set(key, { key, owner, items: [] });
    groups.get(key).items.push({ ...item, id: taskId(item) });
  }
  const list = [...groups.values()];
  return [
    ...list.filter((g) => g.key !== keyOf(UNASSIGNED)),
    ...list.filter((g) => g.key === keyOf(UNASSIGNED)),
  ];
}

export const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
const KIND = { task: '', send: 'Yuborish: ', review: 'Ko‘rib chiqish: ' };
const PRIORITY = { P1: 'shoshilinch', P2: '', P3: '' };
const filled = (s) => Boolean(s) && s !== UNASSIGNED;

/** Bitta odamga ketadigan xabar (Telegram HTML). */
export function formatTasks({ title, createdAt, company, sender, owner, items }) {
  const head = [
    `<b>${esc(title || 'Suhbat')}</b>`,
    [createdAt ? formatDate(createdAt) : '', company].filter(Boolean).map(esc).join(' · '),
    '',
    owner && owner !== UNASSIGNED
      ? `${esc(owner)}, suhbatdan sizga ${items.length} ta vazifa:`
      : `Suhbatdan ${items.length} ta vazifa:`,
    '',
  ];
  const foot = [
    '',
    'Bajarilgan vazifa raqamini pastda bosing — rahbar ko‘radi.',
    `Yubordi: ${esc(sender || company || 'tinglovchi')} · tinglovchi`,
  ];
  const lines = [];
  items.forEach((t, i) => {
    const meta = [
      t.to ? `kimga: ${t.to}` : '',
      filled(t.deadline) ? `muddat: ${t.deadline}` : '',
      PRIORITY[t.priority] || '',
    ].filter(Boolean);
    lines.push(`☐ ${i + 1}. ${esc(KIND[t.kind] || '')}${esc(t.title)}`);
    if (meta.length) lines.push(`    <i>${esc(meta.join(' · '))}</i>`);
    if (t.details) lines.push(`    ${esc(t.details)}`);
  });
  let body = lines.join('\n');
  const room = MAX_TEXT - head.join('\n').length - foot.join('\n').length - 40;
  if (body.length > room) {
    // Qator o'rtasidan (teg ichidan) kesmaslik uchun butun qatorlar olinadi.
    const kept = [];
    let len = 0;
    for (const l of lines) {
      if (len + l.length + 1 > room) break;
      kept.push(l);
      len += l.length + 1;
    }
    body = `${kept.join('\n')}\n…`;
  }
  return [...head, body, ...foot].join('\n');
}

/** Butun qatorlar bilan qisqartirish (HTML teg o'rtasidan kesilmasin). */
function fitLines(lines, room) {
  const kept = [];
  let len = 0;
  for (const l of lines) {
    if (len + l.length + 1 > room) {
      kept.push('…');
      break;
    }
    kept.push(l);
    len += l.length + 1;
  }
  return kept;
}
const clip = (s, n) => {
  const t = String(s || '').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

/**
 * Botga yuborilgan yozuvning natijasi (Telegram HTML): qisqa xulosa, qarorlar va hamma vazifalar.
 * tasks — listTasks() natijasi (id, title, owner, deadline, done ...).
 */
export function formatDigest({ title, createdAt, analysis = {}, tasks = [], url = '' }) {
  const head = [
    `<b>${esc(title || analysis.title || 'Suhbat')}</b>`,
    createdAt ? esc(formatDate(createdAt)) : '',
    '',
  ];
  const lines = [];
  if (analysis.executive_summary) lines.push(esc(clip(analysis.executive_summary, 900)), '');
  const takeaways = (analysis.key_takeaways || []).filter(Boolean).slice(0, 5);
  if (takeaways.length) {
    lines.push('<b>Asosiy xulosalar</b>');
    for (const t of takeaways) lines.push(`• ${esc(clip(t, 220))}`);
    lines.push('');
  }
  const decisions = (analysis.decisions || []).filter((d) => d?.decision).slice(0, 5);
  if (decisions.length) {
    lines.push('<b>Qarorlar</b>');
    for (const d of decisions) lines.push(`• ${esc(clip(d.decision, 220))}`);
    lines.push('');
  }
  if (tasks.length) {
    lines.push(`<b>Vazifalar (${tasks.length})</b>`);
    tasks.slice(0, MAX_BUTTONS).forEach((t, i) => {
      const meta = [
        filled(t.owner) ? t.owner : 'egasi aniqlanmagan',
        filled(t.deadline) ? `muddat: ${t.deadline}` : '',
      ].filter(Boolean);
      lines.push(
        `${t.done ? '✅' : '☐'} ${i + 1}. ${esc(KIND[t.kind] || '')}${esc(clip(t.title, 200))} — <i>${esc(meta.join(' · '))}</i>`,
      );
    });
  } else lines.push('Bu suhbatdan vazifa chiqmadi.');
  const foot = [
    '',
    tasks.length ? 'Bajarilgan vazifa raqamini pastda bosing.' : '',
    url ? `To‘liq natija: <a href="${esc(url).replace(/"/g, '&quot;')}">saytda ochish</a>` : '',
  ].filter((l, i) => i === 0 || l);
  const room = MAX_TEXT - head.join('\n').length - foot.join('\n').length - 10;
  return [...head, ...fitLines(lines, room), ...foot].join('\n');
}

/** «Bajarildi» tugmalari: har vazifa raqami bilan, bosilsa holati almashadi. */
export function taskKeyboard(meetingId, items, done = new Set()) {
  const buttons = items.slice(0, MAX_BUTTONS).map((t, i) => ({
    text: `${done.has(t.id) ? '✅' : '☐'} ${i + 1}`,
    callback_data: `t:${meetingId}:${t.id}`,
  }));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 5) rows.push(buttons.slice(i, i + 5));
  return rows.length ? { inline_keyboard: rows } : null;
}

export class TelegramError extends Error {
  constructor(message, code = 0) {
    super(message);
    this.code = code;
  }
}

/**
 * hooks.onTaskToggle({ meetingId, taskId, chatId }) → { ok, done, error } — «bajarildi» tugmasi bosilganda.
 * hooks.onAudio({ chatId, username, media, reply }) — ulangan hisobdan kelgan audio.
 * hooks.onCommand({ chatId, username, command, args, reply }) — ulangan hisob buyrug'i (hooks.commands'dan).
 */
export function createTelegram({
  dataDir,
  config,
  fetchFn = globalThis.fetch,
  log = console,
  hooks = {},
}) {
  const file = path.join(dataDir, 'telegram.json');
  // accounts: chatId → { username } (botga audio yuborish uchun bog'langan hisob); links: ulash havolalari.
  const empty = () => ({
    chats: {},
    pending: [],
    delivered: [],
    recipients: [],
    accounts: {},
    links: [],
    // Haftalik hisobot: sent — hisob → oxirgi yuborilgan mahalliy sana; off — o'chirganlar.
    weekly: { sent: {}, off: {} },
  });
  let db = empty();
  try {
    db = { ...empty(), ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    db.weekly = { sent: {}, off: {}, ...db.weekly };
  } catch {
    db = empty();
  }
  let botUsername = config.botUsername || '';
  let chain = Promise.resolve();
  const save = () => {
    const now = Date.now();
    db.pending = db.pending.filter((p) => now - Date.parse(p.createdAt) < PENDING_TTL_MS);
    db.delivered = db.delivered.slice(-2000);
    db.recipients = db.recipients.slice(-5000);
    db.links = db.links.filter((l) => now - Date.parse(l.createdAt) < LINK_TTL_MS);
    chain = chain
      .catch(() => {})
      .then(async () => {
        const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
        await fsp.writeFile(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
        await fsp.rename(tmp, file);
      });
    return chain;
  };

  async function call(method, params = {}, { timeoutMs = 15_000 } = {}) {
    let res;
    try {
      res = await fetchFn(`${config.apiBase}/bot${config.token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new TelegramError(`Telegram bilan aloqa yo‘q: ${err.message}`);
    }
    const data = await res.json().catch(() => ({}));
    if (!data.ok)
      throw new TelegramError(
        data.description || `Telegram xatosi ${res.status}`,
        data.error_code || res.status,
      );
    return data.result;
  }

  const send = (chatId, text, markup = null) =>
    call('sendMessage', {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...(markup ? { reply_markup: markup } : {}),
    });

  /** Kim qaysi suhbatning qaysi egasi vazifalarini olgan: «bajarildi» va eslatmalar shu bo'yicha. */
  function remember(meetingId, owner, chatId) {
    if (!meetingId || !owner) return;
    db.recipients = db.recipients.filter(
      (r) => !(r.meetingId === meetingId && r.owner === owner && r.chatId === chatId),
    );
    db.recipients.push({ meetingId, owner, chatId, at: new Date().toISOString() });
  }
  const recipientChats = (meetingId, owner) => [
    ...new Set(
      db.recipients
        .filter((r) => r.meetingId === meetingId && r.owner === owner)
        .map((r) => r.chatId),
    ),
  ];
  const isRecipient = (meetingId, owner, chatId) =>
    db.recipients.some(
      (r) => r.meetingId === meetingId && r.owner === owner && r.chatId === chatId,
    );

  const linkFor = (token) => (botUsername ? `https://t.me/${botUsername}?start=${token}` : '');

  // ------------------------------------------------ Hisobni ulash (botga audio yuborish)
  /** Bir martalik «Telegram’ni ulash» havolasi. Oldingi ochilmagan havolalar bekor bo'ladi. */
  async function linkAccount(username) {
    if (!botUsername)
      throw new TelegramError('Bot nomi aniqlanmadi — TELEGRAM_BOT_USERNAME ni bering');
    const token = crypto.randomBytes(16).toString('base64url');
    db.links = db.links.filter((l) => l.username !== username);
    db.links.push({ token, username, createdAt: new Date().toISOString() });
    await save();
    return {
      link: `https://t.me/${botUsername}?start=acc_${token}`,
      expiresInMin: LINK_TTL_MS / 60_000,
    };
  }
  const accountOf = (chatId) => db.accounts[String(chatId)]?.username || null;
  /** Hisobga ulangan chat (birinchisi) — holatni ko'rsatish uchun. */
  function accountChat(username) {
    const e = Object.entries(db.accounts).find(([, a]) => a.username === username);
    return e ? { chatId: Number(e[0]), name: e[1].name || '', at: e[1].at } : null;
  }
  /** Hisobga ulangan barcha chatlar (haftalik hisobot uchun), hisob bo'yicha bittadan. */
  function linkedAccounts() {
    const seen = new Set();
    const out = [];
    for (const [chatId, a] of Object.entries(db.accounts)) {
      if (!a.username || seen.has(a.username)) continue;
      seen.add(a.username);
      out.push({ chatId: Number(chatId), username: a.username, name: a.name || '' });
    }
    return out;
  }
  const weeklyOf = (username) => ({
    on: !db.weekly.off[username],
    lastSent: db.weekly.sent[username] || null,
  });
  /** Haftalik hisobot sozlamasi: { on } — yoqish/o'chirish, { sent } — yuborilgan sana. */
  async function setWeekly(username, { on, sent } = {}) {
    if (on === true) delete db.weekly.off[username];
    if (on === false) db.weekly.off[username] = true;
    if (sent) db.weekly.sent[username] = sent;
    await save();
    return weeklyOf(username);
  }
  async function unlinkAccount(username) {
    for (const [chatId, a] of Object.entries(db.accounts))
      if (a.username === username) delete db.accounts[chatId];
    db.links = db.links.filter((l) => l.username !== username);
    await save();
  }

  /** Telegram'dagi faylni diskka yuklab oladi (maxBytes dan oshsa — xato, fayl o'chadi). */
  async function downloadFile(fileId, dest, maxBytes = TG_MAX_FILE_BYTES) {
    const info = await call('getFile', { file_id: fileId });
    if (!info?.file_path) throw new TelegramError('Faylni Telegram’dan olib bo‘lmadi');
    if (info.file_size && info.file_size > maxBytes)
      throw new TelegramError('Fayl juda katta', 413);
    let res;
    try {
      res = await fetchFn(`${config.apiBase}/file/bot${config.token}/${info.file_path}`, {
        signal: AbortSignal.timeout(5 * 60_000),
      });
    } catch (err) {
      throw new TelegramError(`Faylni yuklab bo‘lmadi: ${err.message}`);
    }
    if (!res.ok || !res.body) throw new TelegramError(`Faylni yuklab bo‘lmadi (${res.status})`);
    const out = fs.createWriteStream(dest, { mode: 0o600 });
    let bytes = 0;
    try {
      for await (const chunk of res.body) {
        bytes += chunk.length;
        if (bytes > maxBytes) throw new TelegramError('Fayl juda katta', 413);
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
      }
      await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
    } catch (err) {
      out.destroy();
      await fsp.rm(dest, { force: true });
      throw err;
    }
    return bytes;
  }

  /** Bot nomini aniqlaydi (havolalar uchun). Xato bo'lsa ham server ishlayveradi. */
  async function init() {
    try {
      const me = await call('getMe');
      botUsername = normalizeUsername(me.username) || botUsername;
    } catch (err) {
      log.warn?.(`  Telegram: bot ma’lumotini olib bo‘lmadi (${err.message})`);
    }
    return botUsername;
  }

  /**
   * Bitta odamga xabar: bog'langan bo'lsa — darhol, bo'lmasa — navbat + shaxsiy havola.
   * meta: { meetingId, owner, by } — kim yuborgani (jurnal uchun).
   */
  async function deliver({ username, text, markup = null, meta = {} }) {
    const u = username ? normalizeUsername(username) : null;
    const chat = u ? db.chats[u] : null;
    if (chat) {
      try {
        await send(chat.chatId, text, markup);
        remember(meta.meetingId, meta.owner, chat.chatId);
        await save();
        return { status: 'sent' };
      } catch (err) {
        // 403 — odam botni to'xtatgan/bloklagan: bog'lanish o'chadi, navbatga qo'yamiz.
        if (err.code !== 403) throw err;
        delete db.chats[u];
      }
    }
    if (!botUsername)
      throw new TelegramError('Bot nomi aniqlanmadi — TELEGRAM_BOT_USERNAME ni bering');
    // Bir odamga shu suhbat bo'yicha oldingi navbat yangisi bilan almashadi (ikki marta yubormaslik uchun).
    const same = (p) => p.meetingId && p.meetingId === meta.meetingId && p.owner === meta.owner;
    db.pending = db.pending.filter((p) => !same(p));
    db.delivered = db.delivered.filter((p) => !same(p));
    const token = crypto.randomBytes(12).toString('base64url');
    db.pending.push({
      token,
      username: u,
      text,
      markup,
      meetingId: meta.meetingId || null,
      owner: meta.owner || null,
      by: meta.by || null,
      createdAt: new Date().toISOString(),
    });
    await save();
    return { status: 'waiting', link: linkFor(token) };
  }

  /** Shu suhbat/odam uchun navbatda turgan xabar bormi (holatni ko'rsatish uchun). */
  function pendingFor(meetingId, owner) {
    const p = db.pending.find((x) => x.meetingId === meetingId && x.owner === owner);
    return p ? { link: linkFor(p.token), createdAt: p.createdAt } : null;
  }

  /** Navbatdagi xabar keyinroq (odam Start bosganda) yetib borganmi. */
  const deliveredFor = (meetingId, owner) =>
    db.delivered.find((x) => x.meetingId === meetingId && x.owner === owner) || null;

  const isLinked = (username) => {
    const u = normalizeUsername(username);
    return Boolean(u && db.chats[u]);
  };

  /** «Bajarildi» tugmasi: holat serverda almashadi, tugma belgisi xabarning o'zida yangilanadi. */
  async function handleCallback(q) {
    const data = String(q.data || '');
    const chatId = q.message?.chat?.id;
    const answer = (text) =>
      call('answerCallbackQuery', { callback_query_id: q.id, text }).catch(() => {});
    // «cmd:/eslatma #ab12cd34» — tugma bilan tanlangan buyruq (masalan, mijozni tanlash).
    if (data.startsWith('cmd:') && chatId) {
      await answer('');
      const [command, ...rest] = data.slice(4).trim().split(/\s+/);
      return handleCommand(chatId, command.toLowerCase(), rest.join(' '));
    }
    const m = data.match(/^t:([0-9a-z_-]{10,40}):([a-f0-9]{10})$/);
    if (!m || !chatId || !hooks.onTaskToggle) return answer('');
    let r;
    try {
      r = await hooks.onTaskToggle({ meetingId: m[1], taskId: m[2], chatId });
    } catch (err) {
      log.warn?.(`  Telegram: vazifa belgilanmadi (${err.message})`);
      r = { ok: false, error: 'Xato, birozdan keyin urinib ko‘ring' };
    }
    if (!r?.ok) return answer(r?.error || 'Bu vazifani belgilab bo‘lmaydi');
    await answer(r.done ? 'Bajarildi ✓' : 'Ochiq deb qaytarildi');
    const rows = q.message.reply_markup?.inline_keyboard;
    if (!Array.isArray(rows)) return;
    const next = rows.map((row) =>
      row.map((b) =>
        b.callback_data === data
          ? { ...b, text: `${r.done ? '✅' : '☐'} ${String(b.text).replace(/^\S+\s*/, '')}` }
          : b,
      ),
    );
    await call('editMessageReplyMarkup', {
      chat_id: chatId,
      message_id: q.message.message_id,
      reply_markup: { inline_keyboard: next },
    }).catch(() => {}); // «message is not modified» va h.k. — muhim emas
  }

  /**
   * Ulangan hisob buyruqlari (/eslatma, /hisobot …): serverda bajariladi (hooks.onCommand).
   * hooks.commands — qaysi buyruqlar serverga tegishli (ulanmagan chatga yo'l-yo'riq shular uchun).
   */
  async function handleCommand(chatId, command, args) {
    if (!hooks.onCommand || !(hooks.commands || []).includes(command)) return false;
    const reply = (text, markup = null) =>
      send(chatId, text, markup).catch((err) =>
        log.warn?.(`  Telegram: javob yuborilmadi (${err.message})`),
      );
    const username = accountOf(chatId);
    if (!username) {
      await reply(
        'Bu buyruq uchun avval botni tinglovchi hisobingizga ulang: saytda «Profil» → «Telegram’ni ulash».',
      );
      return true;
    }
    try {
      await hooks.onCommand({ chatId, username, command, args: String(args || '').trim(), reply });
    } catch (err) {
      log.warn?.(`  Telegram: ${command} bajarilmadi (${err.message})`);
      await reply('Xato yuz berdi, birozdan keyin urinib ko‘ring.');
    }
    return true;
  }

  /** Botga yuborilgan audio: hisob ulangan bo'lsa — serverga (hooks.onAudio), bo'lmasa — yo'l-yo'riq. */
  async function handleAudio(chatId, msg, media) {
    const reply = (text) =>
      call('sendMessage', {
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
      }).catch(() => {});
    const username = accountOf(chatId);
    if (!username || !hooks.onAudio)
      return reply(
        'Audio tahlili uchun avval botni tinglovchi hisobingizga ulang: saytda «Profil» → «Telegram’ni ulash».',
      );
    if (media.unsupported)
      return reply(
        'Bu turdagi faylni qabul qila olmayman. Ovozli xabar yoki audio fayl (mp3, m4a, ogg, wav) yuboring.',
      );
    if (media.size > TG_MAX_FILE_BYTES)
      return reply(
        'Telegram bot orqali 20 MB gacha fayl qabul qilinadi. Kattaroq yozuvni saytda «Fayl yuklash» orqali yuklang.',
      );
    try {
      await hooks.onAudio({ chatId, username, media, reply });
    } catch (err) {
      log.warn?.(`  Telegram: audio qabul qilinmadi (${err.message})`);
      await reply(`Yozuvni qabul qilib bo‘lmadi: ${esc(err.message)}`);
    }
  }

  /** Botga kelgan yangilanish (webhook yoki getUpdates). */
  async function handleUpdate(update) {
    if (update?.callback_query) return handleCallback(update.callback_query);
    const msg = update?.message;
    if (!msg || msg.chat?.type !== 'private') return;
    const chatId = msg.chat.id;
    const media = audioFromMessage(msg);
    if (media) return handleAudio(chatId, msg, media);
    if (typeof msg.text !== 'string') return;
    const u = normalizeUsername(msg.from?.username || '');
    const [cmd, payload = ''] = msg.text.trim().split(/\s+/, 2);
    const command = cmd.split('@')[0].toLowerCase();

    if (command === '/stop') {
      for (const [name, c] of Object.entries(db.chats))
        if (c.chatId === chatId) delete db.chats[name];
      if (u) db.pending = db.pending.filter((p) => p.username !== u);
      db.recipients = db.recipients.filter((r) => r.chatId !== chatId);
      delete db.accounts[String(chatId)];
      await save();
      await send(
        chatId,
        'Vazifalar endi bu yerga kelmaydi va chat tinglovchi hisobingizdan uzildi. Qayta yoqish uchun /start bosing.',
      ).catch(() => {});
      return;
    }
    if (command !== '/start') {
      const args = msg.text.trim().slice(cmd.length);
      await handleCommand(chatId, command, args);
      return;
    }

    if (u) db.chats[u] = { chatId, at: new Date().toISOString() };
    if (payload.startsWith('acc_')) {
      const token = payload.slice(4);
      const l = db.links.find(
        (x) => x.token === token && Date.now() - Date.parse(x.createdAt) < LINK_TTL_MS,
      );
      db.links = db.links.filter((x) => x !== l);
      if (l) {
        const name = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ');
        db.accounts[String(chatId)] = {
          username: l.username,
          name: (u ? `@${u}` : name).slice(0, 80),
          at: new Date().toISOString(),
        };
      }
      await save();
      await send(
        chatId,
        l
          ? 'Hisobingiz ulandi ✓\nEndi shu yerga ovozli xabar yoki suhbat yozuvini (mp3, m4a, ogg, wav — 20 MB gacha) yuboring: tahlil qilib, qisqa xulosa va vazifalarni shu yerga qaytaraman.\nUchrashuv oldidan: /eslatma va mijoz nomi — oldin nima kelishilgani va nima ochiq qolgani.'
          : 'Bu havola eskirgan yoki ishlatilgan. Saytda «Profil» → «Telegram’ni ulash» orqali yangisini oling.',
      ).catch(() => {});
      if (!l) return;
    }
    const linkedNow = payload.startsWith('acc_');
    const due = db.pending.filter(
      (p) => (payload && p.token === payload) || (u && p.username === u),
    );
    db.pending = db.pending.filter((p) => !due.includes(p));
    let delivered = 0;
    for (const p of due) {
      try {
        await send(chatId, p.text, p.markup || null);
        delivered++;
        remember(p.meetingId, p.owner, chatId);
        if (p.meetingId)
          db.delivered.push({
            meetingId: p.meetingId,
            owner: p.owner,
            at: new Date().toISOString(),
          });
      } catch (err) {
        log.warn?.(`  Telegram: navbatdagi xabar yetmadi (${err.message})`);
        db.pending.push(p); // keyingi /start'da qayta urinib ko'riladi
      }
    }
    await save();
    if (!delivered && !linkedNow)
      await send(
        chatId,
        'Salom! Endi suhbatlardan sizga tegishli vazifalar tinglovchi orqali shu yerga keladi.\nTo‘xtatish uchun: /stop',
      ).catch(() => {});
  }

  /** Server rejimi: Telegram yangilanishlarni shu manzilga yuboradi. */
  async function setWebhook(url) {
    await call('setWebhook', {
      url,
      secret_token: config.secret,
      allowed_updates: UPDATES,
    });
  }

  const checkSecret = (header) => {
    const a = Buffer.from(String(header || ''));
    const b = Buffer.from(config.secret);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  // Lokal rejim (ommaviy manzil yo'q): uzun so'rov bilan yangilanishlarni o'zimiz olamiz.
  let polling = false;
  async function startPolling() {
    if (polling) return;
    polling = true;
    await call('deleteWebhook').catch(() => {});
    let offset = 0;
    while (polling) {
      try {
        const updates = await call(
          'getUpdates',
          { offset, timeout: 25, allowed_updates: UPDATES },
          { timeoutMs: 35_000 },
        );
        for (const upd of updates || []) {
          offset = Math.max(offset, upd.update_id + 1);
          await handleUpdate(upd).catch((err) => log.warn?.(`  Telegram: ${err.message}`));
        }
      } catch (err) {
        if (!polling) break;
        log.warn?.(`  Telegram: yangilanishlarni olib bo‘lmadi (${err.message})`);
        await new Promise((r) => setTimeout(r, 5000).unref());
      }
    }
  }
  const stop = () => {
    polling = false;
    return chain.catch(() => {});
  };

  return {
    get botUsername() {
      return botUsername;
    },
    init,
    deliver,
    pendingFor,
    deliveredFor,
    isLinked,
    recipientChats,
    isRecipient,
    linkAccount,
    accountOf,
    accountChat,
    linkedAccounts,
    weeklyOf,
    setWeekly,
    unlinkAccount,
    downloadFile,
    /** Bog'langan chatga xabar. 403 (bot to'xtatilgan) — chat ro'yxatlardan o'chadi. */
    async sendTo(chatId, text, markup) {
      try {
        return await send(chatId, text, markup);
      } catch (err) {
        if (err.code === 403) {
          db.recipients = db.recipients.filter((r) => r.chatId !== chatId);
          for (const [name, c] of Object.entries(db.chats))
            if (c.chatId === chatId) delete db.chats[name];
          delete db.accounts[String(chatId)];
          await save();
        }
        throw err;
      }
    },
    handleUpdate,
    setWebhook,
    checkSecret,
    startPolling,
    stop,
  };
}

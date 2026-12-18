// Haftalik rahbar hisoboti: har dushanba (standart: Toshkent vaqti bilan 9:00) Telegram'ga — ochiq
// vazifalar (kim nechta), muddati o'tganlar va o'tgan haftada kelishilgan yangi qarorlar. Hammasi
// saqlangan tahlil va vazifa holatlaridan yig'iladi (Claude chaqirilmaydi, xarajat yo'q).
import { listTasks, localDate, localDay, localHour, daysBetween, TZ_OFFSET_MIN } from './tasks.mjs';
import { clientKey } from './brief.mjs';
import { esc } from './telegram.mjs';

const arr = (v) => (Array.isArray(v) ? v : []);
const text = (s) => String(s ?? '').trim();
const clip = (s, n) => {
  const t = text(s).replace(/\s+/g, ' ');
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const WEEK_MS = 7 * 86_400_000;

/** Sozlama: qaysi kun (0 — yakshanba … 6 — shanba) va soatdan keyin yuboriladi. */
export function weeklyConfig(env = process.env) {
  const day = Number(env.WEEKLY_REPORT_DAY ?? 1);
  const hour = Number(env.WEEKLY_REPORT_HOUR ?? 9);
  const check = Number(env.WEEKLY_REPORT_CHECK_MINUTES ?? 15);
  return {
    enabled: env.WEEKLY_REPORT !== '0',
    day: Number.isInteger(day) && day >= 0 && day <= 6 ? day : 1,
    hour: Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : 9,
    checkMs: Math.max(500, (Number.isFinite(check) && check > 0 ? check : 15) * 60_000),
  };
}

/**
 * Hozir yuborish vaqtimi: belgilangan kun, belgilangan soatdan keyin va shu kuni hali yuborilmagan.
 * lastSent — oxirgi yuborilgan mahalliy sana («YYYY-MM-DD»). → yuboriladigan sana yoki null.
 */
export function weeklyDue(lastSent, { day, hour }, now = Date.now(), offsetMin = TZ_OFFSET_MIN) {
  if (localDay(now, offsetMin).getUTCDay() !== day) return null;
  if (localHour(now, offsetMin) < hour) return null;
  const today = localDate(now, offsetMin);
  return lastSent === today ? null : today;
}

const STATE_ORDER = { overdue: 0, soon: 1, open: 2, done: 3 };

/**
 * entries: [{ meeting, analysis }] — foydalanuvchi ko'ra oladigan tayyor suhbatlar.
 * Davr: oxirgi 7 kun (now − 7 kun … now).
 */
export function buildWeekly(entries, { now = Date.now(), offsetMin = TZ_OFFSET_MIN } = {}) {
  const since = now - WEEK_MS;
  const today = localDate(now, offsetMin);
  const inWeek = (at) => {
    const t = Date.parse(at || '');
    return Number.isFinite(t) && t >= since && t <= now;
  };
  const ref = ({ meeting, analysis }) => ({
    meetingId: meeting.id,
    meetingTitle: text(meeting.title || analysis.title) || 'Suhbat',
    client: clientKey(analysis.client) ? text(analysis.client) : '',
  });

  const tasks = entries.flatMap((e) =>
    listTasks(e.meeting, e.analysis, { now, offsetMin }).map((t) => ({
      id: t.id,
      kind: t.kind,
      title: t.title,
      owner: t.owner,
      ownerKey: t.ownerKey,
      due: t.due,
      daysLeft: t.due ? daysBetween(today, t.due) : null,
      state: t.state,
      done: t.done,
      doneAt: t.doneAt,
      ...ref(e),
    })),
  );
  const open = tasks
    .filter((t) => !t.done)
    .sort(
      (a, b) =>
        STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
        String(a.due || '9999').localeCompare(String(b.due || '9999')),
    );
  const overdue = open.filter((t) => t.state === 'overdue');

  // Kim nechta ochiq vazifa ushlab turibdi (kechikkani ko'p bo'lgan birinchi).
  const owners = new Map();
  for (const t of open) {
    const o = owners.get(t.ownerKey) || { owner: t.owner, open: 0, overdue: 0 };
    o.open++;
    if (t.state === 'overdue') o.overdue++;
    owners.set(t.ownerKey, o);
  }
  const byOwner = [...owners.values()].sort(
    (a, b) => b.overdue - a.overdue || b.open - a.open || a.owner.localeCompare(b.owner),
  );

  // Shu hafta tahlil qilingan suhbatlardagi kelishilgan qarorlar (takrorsiz, yangisi birinchi).
  const weekEntries = entries
    .filter((e) => inWeek(e.meeting.createdAt))
    .sort((a, b) => (a.meeting.createdAt < b.meeting.createdAt ? 1 : -1));
  const seen = new Set();
  const decisions = [];
  for (const e of weekEntries)
    for (const d of arr(e.analysis.decisions)) {
      const k = text(d.decision).toLowerCase().replace(/\s+/g, ' ');
      if (d.status !== 'kelishildi' || !k || seen.has(k)) continue;
      seen.add(k);
      decisions.push({ text: text(d.decision), ...ref(e) });
    }

  return {
    from: localDate(since, offsetMin),
    to: today,
    counts: {
      meetings: weekEntries.length,
      open: open.length,
      overdue: overdue.length,
      doneThisWeek: tasks.filter((t) => t.done && inWeek(t.doneAt)).length,
      decisions: decisions.length,
    },
    overdue: overdue.slice(0, 20),
    byOwner: byOwner.slice(0, 20),
    decisions: decisions.slice(0, 20),
  };
}

/** Hisobotda aytadigan narsa bormi (bo'sh hisobot yuborilmaydi). */
export const weeklyHasNews = (r) =>
  Boolean(r && (r.counts.meetings || r.counts.open || r.counts.doneThisWeek || r.counts.decisions));

const MONTHS = [
  'yanvar',
  'fevral',
  'mart',
  'aprel',
  'may',
  'iyun',
  'iyul',
  'avgust',
  'sentabr',
  'oktabr',
  'noyabr',
  'dekabr',
];
const day = (iso) => {
  const [, m, d] = String(iso || '').split('-');
  return { d: Number(d), m: MONTHS[Number(m) - 1] };
};
/** «2026-12-11», «2026-12-18» → «11–18-dekabr» (oylar har xil bo'lsa — ikkalasi). */
export function periodLabel(from, to) {
  const a = day(from);
  const b = day(to);
  return a.m === b.m ? `${a.d}–${b.d}-${b.m}` : `${a.d}-${a.m} – ${b.d}-${b.m}`;
}

/** Telegram uchun HTML matn (4096 belgigacha, butun qatorlar bilan). */
export function formatWeekly(r, { url = '', company = '' } = {}) {
  const c = r.counts;
  const head = [
    `📊 <b>Haftalik hisobot${company ? ` · ${esc(company)}` : ''}</b>`,
    periodLabel(r.from, r.to),
    '',
    `Suhbatlar: ${c.meetings} · yangi qarorlar: ${c.decisions}`,
    `Vazifalar: ${c.open} ochiq${c.overdue ? `, ${c.overdue} kechikkan` : ''} · shu hafta bajarildi: ${c.doneThisWeek}`,
  ];
  const body = [];
  if (r.overdue.length) {
    body.push('', '⚠️ <b>Muddati o‘tgan</b>');
    for (const t of r.overdue.slice(0, 10))
      body.push(
        `• <b>${esc(t.owner)}</b> — ${esc(clip(t.title, 140))} (${-t.daysLeft} kun o‘tdi${t.client ? `, ${esc(clip(t.client, 40))}` : ''})`,
      );
  }
  if (r.byOwner.length) {
    body.push('', '<b>Ochiq vazifalar kimda</b>');
    for (const o of r.byOwner.slice(0, 10))
      body.push(`• ${esc(o.owner)} — ${o.open} ta${o.overdue ? ` (${o.overdue} kechikkan)` : ''}`);
  }
  if (r.decisions.length) {
    body.push('', '<b>Shu hafta kelishildi</b>');
    for (const d of r.decisions.slice(0, 10))
      body.push(`• ${esc(clip(d.text, 180))}${d.client ? ` — ${esc(clip(d.client, 40))}` : ''}`);
  }
  if (!r.overdue.length && !r.byOwner.length && !r.decisions.length)
    body.push('', 'Ochiq vazifa va yangi qaror yo‘q.');
  const foot = [
    '',
    ...(url
      ? [`<a href="${esc(url).replace(/"/g, '&quot;')}">Vazifalar nazoratini ochish</a>`]
      : []),
    'O‘chirish: /hisobot_off · hozir olish: /hisobot',
  ];
  const room = 4096 - head.join('\n').length - foot.join('\n').length - 4;
  const kept = [];
  let len = 0;
  for (const l of body) {
    if (len + l.length + 1 > room) {
      kept.push('…');
      break;
    }
    kept.push(l);
    len += l.length + 1;
  }
  return [...head, ...kept, ...foot].join('\n');
}

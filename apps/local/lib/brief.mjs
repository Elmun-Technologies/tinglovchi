// Uchrashuv oldidan eslatma: shu mijoz bilan oldingi suhbatlardan nima kelishilgan, kim nima va'da
// qilgan va nima ochiq qolgan — bir sahifada. Hammasi saqlangan tahlillardan yig'iladi (Claude
// chaqirilmaydi, xarajat yo'q). Mijoz tahlildagi `client` maydoni bo'yicha guruhlanadi.
import crypto from 'node:crypto';
import { listTasks, localDate, daysBetween, TZ_OFFSET_MIN } from './tasks.mjs';
import { esc } from './telegram.mjs';

const arr = (v) => (Array.isArray(v) ? v : []);
const text = (s) => String(s ?? '').trim();
const clip = (s, n) => {
  const t = text(s).replace(/\s+/g, ' ');
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

// Yuridik shakllar mijoz nomini ajratmasin: «Namuna Savdo MChJ» = «"Namuna Savdo" ООО».
const LEGAL =
  /(?<![\p{L}\p{N}'])(mchj|mas'uliyati cheklangan jamiyati?|ooo|llc|ltd|inc|aj|xk|qk|yatt|ип|ооо|оао|зао|ао|ичп|чп)(?![\p{L}\p{N}'])/gu;
const UNKNOWN = new Set([
  '',
  'nomalum',
  "noma'lum",
  'aniqlanmagan',
  'belgilanmagan',
  'yoq',
  "yo'q",
  'mijoz',
  'unknown',
  'n/a',
  '-',
  'неизвестно',
]);

/** Mijoz nomidan solishtirish kaliti (katta-kichik harf, qo'shtirnoq va yuridik shakl farq qilmaydi). */
export function clientKey(name) {
  const k = String(name ?? '')
    .toLowerCase()
    .replace(/[ʻʼ’‘`´]/g, "'")
    .replace(/["«»“”„]/g, ' ')
    .replace(LEGAL, ' ')
    .replace(/[.,;:()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return UNKNOWN.has(k) || UNKNOWN.has(k.replace(/'/g, '')) ? '' : k;
}

/** Telegram tugmasi uchun qisqa kalit (callback_data 64 baytdan oshmasin). */
export const clientHash = (key) =>
  crypto.createHash('sha1').update(String(key)).digest('hex').slice(0, 8);

/**
 * entries: [{ meeting, analysis }] (tayyor va foydalanuvchi ko'ra oladigan suhbatlar).
 * → [{ key, name, meetings, lastAt }], oxirgi uchrashuv bo'yicha yangisi birinchi.
 */
export function listClients(entries) {
  const groups = new Map();
  for (const { meeting, analysis } of entries) {
    const key = clientKey(analysis?.client);
    if (!key) continue;
    const g = groups.get(key) || { key, name: '', meetings: 0, lastAt: '' };
    g.meetings++;
    const at = meeting.createdAt || '';
    if (at >= g.lastAt) {
      g.lastAt = at;
      g.name = text(analysis.client).replace(/\s+/g, ' ');
    }
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
}

/** Mijoz nomi yoki kaliti bo'yicha ro'yxatdan topish (aniq moslik, keyin boshlanishi, keyin ichida). */
export function findClient(clients, query) {
  const q = clientKey(query);
  if (!q) return null;
  return (
    clients.find((c) => c.key === q) ||
    clients.find((c) => c.key.startsWith(q)) ||
    clients.find((c) => c.key.includes(q)) ||
    null
  );
}

const STATE_ORDER = { overdue: 0, soon: 1, open: 2, done: 3 };
const LIMIT = { meetings: 10, agreed: 10, promises: 15, open: 10, risks: 3 };

const norm = (s) =>
  text(s)
    .toLowerCase()
    .replace(/[ʻʼ’‘`´]/g, "'")
    .replace(/\s+/g, ' ');

/** Takrorlar (bir xil matn bir necha suhbatda) — faqat eng yangisi qoladi. */
function uniq(list, keyFn) {
  const seen = new Set();
  return list.filter((x) => {
    const k = norm(keyFn(x));
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Bitta mijoz bo'yicha eslatma. entries — shu mijozning suhbatlari ({ meeting, analysis }).
 * Natija JSON (sayt va Telegram uchun bir xil manba).
 */
export function buildBrief(entries, { now = Date.now(), offsetMin = TZ_OFFSET_MIN } = {}) {
  const list = [...entries]
    .filter((e) => e?.meeting && e?.analysis)
    .sort((a, b) => (a.meeting.createdAt < b.meeting.createdAt ? 1 : -1));
  if (!list.length) return null;
  const today = localDate(now, offsetMin);
  const ref = ({ meeting, analysis }) => ({
    meetingId: meeting.id,
    meetingTitle: text(meeting.title || analysis.title) || 'Suhbat',
    meetingAt: meeting.createdAt,
  });

  const meetings = list.map(({ meeting, analysis }) => ({
    id: meeting.id,
    title: text(meeting.title || analysis.title) || 'Suhbat',
    createdAt: meeting.createdAt,
    date: localDate(meeting.createdAt, offsetMin),
    summary: clip(analysis.executive_summary, 600),
  }));

  // Kelishilgan qarorlar (yangi suhbatdagisi oldin) va hali kelishilmagan takliflar.
  const decisions = list.flatMap((e) =>
    arr(e.analysis.decisions).map((d) => ({
      text: text(d.decision),
      status: d.status,
      time: text(d.time),
      ...ref(e),
    })),
  );
  const agreed = uniq(
    decisions.filter((d) => d.status === 'kelishildi'),
    (d) => d.text,
  );

  // Kim nima va'da qilgan: suhbatlardagi vazifalar, yuborishlar va ko'rib chiqishlar (holati bilan).
  const tasks = list.flatMap((e) =>
    listTasks(e.meeting, e.analysis, { now, offsetMin }).map((t) => ({
      id: t.id,
      kind: t.kind,
      title: t.title,
      owner: t.owner,
      to: t.to,
      deadline: t.deadline,
      due: t.due,
      daysLeft: t.due ? daysBetween(today, t.due) : null,
      state: t.state,
      done: t.done,
      time: t.time,
      ...ref(e),
    })),
  );
  const openTasks = tasks
    .filter((t) => !t.done)
    .sort(
      (a, b) =>
        STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
        String(a.due || '9999').localeCompare(String(b.due || '9999')),
    );
  const doneTasks = tasks.filter((t) => t.done);

  // Ochiq qolganlar: javobsiz savollar va «ochiq»/«taklif» holatidagi qarorlar (keyin kelishilmagan bo'lsa).
  const agreedKeys = new Set(agreed.map((d) => norm(d.text)));
  const open = uniq(
    [
      ...list.flatMap((e) =>
        arr(e.analysis.open_questions).map((q) => ({
          kind: 'question',
          text: text(q.question),
          who: text(q.who_answers),
          time: text(q.time),
          ...ref(e),
        })),
      ),
      ...decisions
        .filter((d) => d.status !== 'kelishildi' && !agreedKeys.has(norm(d.text)))
        .map((d) => ({
          kind: d.status === 'taklif' ? 'proposal' : 'decision',
          text: d.text,
          who: '',
          time: d.time,
          meetingId: d.meetingId,
          meetingTitle: d.meetingTitle,
          meetingAt: d.meetingAt,
        })),
    ],
    (x) => x.text,
  );

  const last = list[0];
  return {
    client: text(last.analysis.client).replace(/\s+/g, ' '),
    key: clientKey(last.analysis.client),
    last: {
      ...meetings[0],
      daysAgo: Math.max(0, daysBetween(meetings[0].date, today)),
    },
    meetings: meetings.slice(0, LIMIT.meetings),
    agreed: agreed.slice(0, LIMIT.agreed),
    promises: openTasks.slice(0, LIMIT.promises),
    open: open.slice(0, LIMIT.open),
    risks: arr(last.analysis.risks)
      .slice(0, LIMIT.risks)
      .map((r) => ({ risk: text(r.risk), mitigation: text(r.mitigation) }))
      .filter((r) => r.risk),
    counts: {
      meetings: list.length,
      open: openTasks.length,
      overdue: openTasks.filter((t) => t.state === 'overdue').length,
      done: doneTasks.length,
      agreed: agreed.length,
      questions: open.length,
    },
  };
}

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
/** «2026-12-12» → «12-dekabr». */
export function dayLabel(iso) {
  const [, m, d] = String(iso || '').split('-');
  return m && d ? `${Number(d)}-${MONTHS[Number(m) - 1]}` : '';
}
export const agoLabel = (n) => (n === 0 ? 'bugun' : n === 1 ? 'kecha' : `${n} kun oldin`);

/** Muddat yozuvi: «20-dekabr · 2 kun o'tdi» yoki tahlildagi matn. */
export function promiseDue(t) {
  if (!t.due) return t.deadline && t.deadline !== 'Belgilanmagan' ? t.deadline : '';
  const label = dayLabel(t.due);
  if (t.daysLeft < 0) return `${label} · ${-t.daysLeft} kun o‘tdi`;
  if (t.daysLeft === 0) return `${label} · bugun`;
  if (t.daysLeft === 1) return `${label} · ertaga`;
  return label;
}

const KIND = { task: '', send: 'yuboradi: ', review: 'ko‘rib chiqadi: ' };

/** Telegram uchun HTML matn (4096 belgigacha, butun qatorlar bilan). */
export function formatBrief(brief, { url = '' } = {}) {
  if (!brief) return '';
  const c = brief.counts;
  const head = [
    `🗓 <b>Uchrashuv oldidan: ${esc(brief.client)}</b>`,
    `Oxirgi uchrashuv: ${dayLabel(brief.last.date)} (${agoLabel(brief.last.daysAgo)}) · jami ${c.meetings} ta suhbat`,
  ];
  const body = [];
  if (brief.last.summary) body.push('', esc(clip(brief.last.summary, 500)));
  if (brief.agreed.length) {
    body.push('', '<b>Kelishilgan</b>');
    for (const d of brief.agreed.slice(0, 6)) body.push(`• ${esc(clip(d.text, 200))}`);
  }
  if (brief.promises.length) {
    body.push(
      '',
      `<b>Kim nima va’da qilgan</b> (ochiq: ${c.open}${c.overdue ? `, kechikkan: ${c.overdue}` : ''})`,
    );
    for (const t of brief.promises.slice(0, 8)) {
      const due = promiseDue(t);
      const mark = t.state === 'overdue' ? '⚠️ ' : '';
      body.push(
        `• ${mark}<b>${esc(t.owner)}</b> ${KIND[t.kind] || ''}${esc(clip(t.title, 160))}${due ? ` — ${esc(due)}` : ''}`,
      );
    }
  }
  if (brief.open.length) {
    body.push('', '<b>Ochiq qolgan</b>');
    for (const q of brief.open.slice(0, 6))
      body.push(
        `• ${q.kind === 'proposal' ? 'Taklif: ' : ''}${esc(clip(q.text, 200))}${q.who ? ` (${esc(q.who)})` : ''}`,
      );
  }
  if (brief.risks.length) {
    body.push('', '<b>E’tibor bering</b>');
    for (const r of brief.risks) body.push(`• ${esc(clip(r.risk, 200))}`);
  }
  if (!brief.agreed.length && !brief.promises.length && !brief.open.length)
    body.push('', 'Oldingi suhbatlarda kelishuv, va’da yoki ochiq savol topilmadi.');
  const foot = url
    ? ['', `To‘liq: <a href="${esc(url).replace(/"/g, '&quot;')}">saytda ochish</a>`]
    : [];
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

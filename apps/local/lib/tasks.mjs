// Vazifa holatini kuzatish: suhbatdan chiqqan vazifalar (tasks + deliverables + reviews) uchun
// barqaror id, «bajarildi» belgisi, muddat (tahlildagi matndan sana yoki qo'lda kiritilgan) va holat.
// Holatlar meeting.json'dagi `tasks` maydonida: { [id]: { done, doneAt, doneBy, due, reminded } }.
import crypto from 'node:crypto';
import { buildActions } from './presentation.mjs';

export const UNASSIGNED = 'Belgilanmagan';

/** Vaqt mintaqasi (daqiqada). Standart: Toshkent, UTC+5. */
export const TZ_OFFSET_MIN = (() => {
  const v = Number(process.env.SUHBAT_TZ_OFFSET_MIN);
  return Number.isInteger(v) && Math.abs(v) <= 14 * 60 ? v : 300;
})();

export const keyOf = (name) =>
  String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

const norm = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[ʻʼ’‘`´]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

/** Vazifaning barqaror id'si: turi va nomidan (qayta tahlilda nom o'zgarmasa, belgi saqlanadi). */
export function taskId(item) {
  return crypto
    .createHash('sha1')
    .update(`${item.kind}|${norm(item.title)}`)
    .digest('hex')
    .slice(0, 10);
}

// ---------------------------------------------------------------- Sanalar (mahalliy vaqt bo'yicha)
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
/** Mahalliy kunning boshi (UTC Date sifatida, faqat yil/oy/kun ishlatiladi). */
export function localDay(at = Date.now(), offsetMin = TZ_OFFSET_MIN) {
  const d = new Date(new Date(at).getTime() + offsetMin * 60_000);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}
export const localDate = (at, offsetMin) => iso(localDay(at, offsetMin));
export const localHour = (at = Date.now(), offsetMin = TZ_OFFSET_MIN) =>
  new Date(new Date(at).getTime() + offsetMin * 60_000).getUTCHours();
const addDays = (d, n) => new Date(d.getTime() + n * 86_400_000);
/** Ikki «YYYY-MM-DD» orasidagi kunlar (b − a). */
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

const MONTHS = [
  ['yanvar', 'январ'],
  ['fevral', 'феврал'],
  ['mart', 'март'],
  ['aprel', 'апрел'],
  ['may', 'ма[йя]'],
  ['iyun', 'июн'],
  ['iyul', 'июл'],
  ['avgust', 'август'],
  ['sentabr', 'sentyabr', 'сентябр'],
  ['oktabr', 'oktyabr', 'октябр'],
  ['noyabr', 'ноябр'],
  ['dekabr', 'декабр'],
];
const MONTH_RE = MONTHS.map((v) => v.join('|')).join('|');
const monthOf = (word) => MONTHS.findIndex((v) => new RegExp(`^(${v.join('|')})`).test(word));

// Hafta kunlari: getUTCDay() raqami. «shanba» boshqalarining ichida — chegara bilan tekshiriladi.
const WEEKDAYS = [
  ['yakshanba', 0],
  ['dushanba', 1],
  ['seshanba', 2],
  ['chorshanba', 3],
  ['payshanba', 4],
  ['juma', 5],
  ['shanba', 6],
];
const NUMBERS = {
  bir: 1,
  ikki: 2,
  uch: 3,
  "to'rt": 4,
  besh: 5,
  olti: 6,
  yetti: 7,
  sakkiz: 8,
  "to'qqiz": 9,
  "o'n": 10,
};
const B = "(?:^|[^a-z'а-я])"; // so'z boshi

function validDate(y, m, d) {
  const dt = new Date(Date.UTC(y, m, d));
  return dt.getUTCMonth() === m && dt.getUTCDate() === d ? dt : null;
}

/** Sana yil ko'rsatilmagan bo'lsa: suhbatdan 60 kundan ko'p oldin qolsa — keyingi yil. */
function nearYear(base, m, d) {
  const dt = validDate(base.getUTCFullYear(), m, d);
  if (!dt) return null;
  return daysBetween(iso(base), iso(dt)) < -60 ? validDate(base.getUTCFullYear() + 1, m, d) : dt;
}

/**
 * Tahlildagi muddat matnidan sana: «Juma», «ertaga», «15-dekabr», «20.12», «2 hafta ichida»,
 * «kelasi hafta boshi», «oy oxirigacha»… Hisob suhbat kunidan (mahalliy vaqt). Tushunilmasa — null.
 * @returns {string|null} «YYYY-MM-DD»
 */
export function parseDeadline(text, createdAt = Date.now(), offsetMin = TZ_OFFSET_MIN) {
  const s = norm(text);
  if (!s || s === norm(UNASSIGNED)) return null;
  const base = localDay(createdAt, offsetMin);
  let m;

  if ((m = s.match(/(20\d\d)-(\d\d)-(\d\d)/))) {
    const d = validDate(+m[1], +m[2] - 1, +m[3]);
    return d ? iso(d) : null;
  }
  if ((m = s.match(/(?:^|\D)(\d{1,2})[./](\d{1,2})(?:[./](20\d\d|\d\d))?(?!\d)/))) {
    const [day, mon] = [+m[1], +m[2] - 1];
    const d = m[3]
      ? validDate(m[3].length === 2 ? 2000 + +m[3] : +m[3], mon, day)
      : nearYear(base, mon, day);
    if (d) return iso(d);
  }
  if ((m = s.match(new RegExp(`(\\d{1,2})\\s*-?\\s*(${MONTH_RE})`)))) {
    const d = nearYear(base, monthOf(m[2]), +m[1]);
    if (d) return iso(d);
  }
  if ((m = s.match(new RegExp(`(${MONTH_RE})[a-zа-я]*\\s+(\\d{1,2})(?!\\d)`)))) {
    const d = nearYear(base, monthOf(m[1]), +m[2]);
    if (d) return iso(d);
  }

  const next = /(keyingi|kelasi|kelgusi|следующ)/.test(s);
  // Hafta kuni: eng yaqin kelgusi (bugun shu kun bo'lsa — keyingi haftadagisi).
  for (const [name, dow] of WEEKDAYS) {
    if (!new RegExp(`${B}${name}`).test(s)) continue;
    let delta = (dow - base.getUTCDay() + 7) % 7 || 7;
    if (next) {
      // «keyingi hafta seshanba» — kelasi haftaning (dushanbadan boshlanadigan) seshanbasi.
      const mondayNext = 7 - ((base.getUTCDay() + 6) % 7);
      delta = mondayNext + ((dow + 6) % 7);
    }
    return iso(addDays(base, delta));
  }
  if (new RegExp(`${B}bugun`).test(s)) return iso(base);
  if (new RegExp(`${B}ertaga`).test(s)) return iso(addDays(base, 1));
  if (new RegExp(`${B}indin`).test(s)) return iso(addDays(base, 2));

  const num = (w) => (/^\d+$/.test(w) ? +w : NUMBERS[w]);
  const NUM = `(\\d{1,3}|${Object.keys(NUMBERS).join('|')})`;
  if ((m = s.match(new RegExp(`${NUM}\\s*(kun|hafta|oy)`)))) {
    const n = num(m[1]);
    if (n) return iso(addDays(base, n * { kun: 1, hafta: 7, oy: 30 }[m[2]]));
  }
  if (/oy oxir/.test(s))
    return iso(new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)));
  if (/hafta (oxir|ichida)/.test(s) && !next)
    return iso(addDays(base, (5 - base.getUTCDay() + 7) % 7 || 7));
  if (next && /hafta/.test(s)) {
    const mondayNext = 7 - ((base.getUTCDay() + 6) % 7);
    return iso(addDays(base, /bosh/.test(s) ? mondayNext : mondayNext + 4));
  }
  return null;
}

// ---------------------------------------------------------------- Ro'yxat va holat
/**
 * Suhbat vazifalari holati bilan. state: done | overdue (muddati o'tgan) | soon (bugun/ertaga) | open.
 */
export function listTasks(meeting, analysis, { now = Date.now(), offsetMin = TZ_OFFSET_MIN } = {}) {
  const saved = meeting?.tasks || {};
  const today = localDate(now, offsetMin);
  // Bir xil tur va nomdagi bandlar buildActions'da birlashtiriladi, shuning uchun id takrorlanmaydi.
  return buildActions(analysis || {}).map((item) => {
    const id = taskId(item);
    const st = saved[id] || {};
    const owner = String(item.owner || '').trim() || UNASSIGNED;
    const parsed = parseDeadline(item.deadline, meeting?.createdAt, offsetMin);
    const due = st.due || parsed || null;
    const left = due ? daysBetween(today, due) : null;
    return {
      id,
      kind: item.kind,
      title: item.title,
      owner,
      ownerKey: keyOf(owner),
      to: item.to || '',
      priority: item.priority,
      deadline: item.deadline,
      details: item.details || '',
      time: item.time || '',
      due,
      dueSource: st.due ? 'manual' : parsed ? 'parsed' : null,
      done: Boolean(st.done),
      doneAt: st.doneAt || null,
      doneBy: st.doneBy || null,
      state: st.done
        ? 'done'
        : left === null
          ? 'open'
          : left < 0
            ? 'overdue'
            : left <= 1
              ? 'soon'
              : 'open',
      daysLeft: left,
    };
  });
}

/** Bitta vazifa holatini o'zgartiradi (meeting obyekti ichida). Saqlash — chaqiruvchida. */
export function updateTask(meeting, id, { done, due } = {}, by = null, now = Date.now()) {
  meeting.tasks ||= {};
  const st = { ...(meeting.tasks[id] || {}) };
  if (typeof done === 'boolean' && done !== Boolean(st.done)) {
    st.done = done;
    st.doneAt = done ? new Date(now).toISOString() : null;
    st.doneBy = done ? by : null;
  }
  if (due !== undefined) {
    if (due === null || due === '') delete st.due;
    else if (
      /^20\d\d-\d\d-\d\d$/.test(due) &&
      validDate(+due.slice(0, 4), +due.slice(5, 7) - 1, +due.slice(8))
    )
      st.due = due;
    else throw new Error('Sana noto‘g‘ri (YYYY-MM-DD)');
    delete st.reminded; // yangi muddat — eslatma yana yuboriladi
  }
  meeting.tasks[id] = st;
  return st;
}

/** Eslatma vaqti keldimi: muddatga bir kun qolgan, mahalliy soat 9 dan keyin, shu muddat uchun yuborilmagan. */
export function reminderDue(
  task,
  saved,
  { now = Date.now(), offsetMin = TZ_OFFSET_MIN, hour = 9 } = {},
) {
  if (task.done || !task.due) return false;
  if (saved?.reminded === task.due) return false;
  return task.daysLeft === 1 && localHour(now, offsetMin) >= hour;
}

/** Tahrir uchun qisqa ko'rinish: muddat matni (sana bilan). */
export function dueLabel(task) {
  if (!task.due) return task.deadline && task.deadline !== UNASSIGNED ? task.deadline : '';
  const [, m, d] = task.due.split('-');
  return `${+d}.${m}`;
}

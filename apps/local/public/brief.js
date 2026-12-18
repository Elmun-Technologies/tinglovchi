// Uchrashuv oldidan eslatma: bosh sahifada mijozni tanlash va oldingi suhbatlardan yig'ilgan
// kelishuvlar, va'dalar (kim nima qilishi kerak) va ochiq savollar. Ma'lumot /api/brief'dan.
// Telegram'dagi /eslatma havolasi /?eslatma=<mijoz> bilan ochiladi — shu mijoz darhol tanlanadi.
const $ = (id) => document.getElementById(id);

async function call(path) {
  const res = await fetch(path, { signal: AbortSignal.timeout(30_000) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) location.reload();
  if (!res.ok) throw new Error(data.error || `Xato ${res.status}`);
  return data;
}

const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k !== null && k !== undefined && k !== false && k !== ''));
  return n;
};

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
const dayLabel = (iso) => {
  const [, m, d] = String(iso || '').split('-');
  return m && d ? `${Number(d)}-${MONTHS[Number(m) - 1]}` : '';
};
const ago = (n) => (n === 0 ? 'bugun' : n === 1 ? 'kecha' : `${n} kun oldin`);

function dueText(t) {
  if (!t.due) return t.deadline && t.deadline !== 'Belgilanmagan' ? t.deadline : '';
  const label = dayLabel(t.due);
  if (t.daysLeft < 0) return `${label} · ${-t.daysLeft} kun o‘tdi`;
  if (t.daysLeft === 0) return `${label} · bugun`;
  if (t.daysLeft === 1) return `${label} · ertaga`;
  return label;
}

const meetingHref = (id) => `/m/${encodeURIComponent(id)}/presentation.html`;
const source = (x) =>
  el(
    'a',
    { className: 'brief-src', href: meetingHref(x.meetingId), target: '_blank', rel: 'noopener' },
    x.meetingTitle,
  );

function block(title, items, render, empty) {
  return el(
    'section',
    { className: 'brief-col' },
    el(
      'h3',
      {},
      title,
      items.length ? el('span', { className: 'count' }, String(items.length)) : null,
    ),
    items.length
      ? el('ul', {}, ...items.map((x) => el('li', {}, ...render(x))))
      : el('p', { className: 'brief-empty' }, empty),
  );
}

const KIND = { task: '', send: 'yuboradi: ', review: 'ko‘rib chiqadi: ' };

function render(b) {
  const box = $('brief-body');
  const c = b.counts;
  box.replaceChildren(
    el(
      'div',
      { className: 'brief-last' },
      el(
        'p',
        { className: 'brief-meta' },
        `Oxirgi uchrashuv: ${dayLabel(b.last.date)} (${ago(b.last.daysAgo)}) · jami ${c.meetings} ta suhbat`,
        c.overdue
          ? el('span', { className: 'task-state overdue' }, `${c.overdue} ta kechikkan`)
          : null,
      ),
      b.last.summary ? el('p', { className: 'brief-summary' }, b.last.summary) : null,
    ),
    el(
      'div',
      { className: 'brief-grid' },
      block(
        'Kelishilgan',
        b.agreed,
        (d) => [el('span', {}, d.text), source(d)],
        'Kelishilgan qaror topilmadi.',
      ),
      block(
        'Kim nima va’da qilgan',
        b.promises,
        (t) => [
          el('span', {}, el('b', {}, t.owner), ` ${KIND[t.kind] || ''}${t.title}`),
          dueText(t) ? el('span', { className: `task-state ${t.state}` }, dueText(t)) : null,
          source(t),
        ],
        'Ochiq va’da yo‘q — hammasi bajarilgan.',
      ),
      block(
        'Ochiq qolgan',
        b.open,
        (q) => [
          el('span', {}, q.kind === 'proposal' ? `Taklif: ${q.text}` : q.text),
          q.who ? el('span', { className: 'brief-who' }, q.who) : null,
          source(q),
        ],
        'Ochiq savol qolmagan.',
      ),
    ),
    b.risks.length
      ? el(
          'div',
          { className: 'brief-risks' },
          el('h3', {}, 'E’tibor bering'),
          el('ul', {}, ...b.risks.map((r) => el('li', {}, r.risk))),
        )
      : null,
    el(
      'p',
      { className: 'brief-meetings' },
      'Suhbatlar: ',
      ...b.meetings.flatMap((m, i) => [
        i ? ' · ' : '',
        el(
          'a',
          { href: meetingHref(m.id), target: '_blank', rel: 'noopener' },
          `${dayLabel(m.date)} — ${m.title}`,
        ),
      ]),
    ),
  );
  box.hidden = false;
  $('brief-hint').hidden = true;
}

let current = '';
async function show(key) {
  current = key;
  const box = $('brief-body');
  if (!key) {
    box.hidden = true;
    $('brief-hint').hidden = false;
    return;
  }
  box.replaceChildren(el('p', { className: 'brief-empty' }, 'Yuklanmoqda…'));
  box.hidden = false;
  $('brief-hint').hidden = true;
  try {
    const { brief } = await call(`/api/brief?client=${encodeURIComponent(key)}`);
    if (current === key) render(brief);
  } catch (err) {
    if (current === key) box.replaceChildren(el('p', { className: 'brief-empty' }, err.message));
  }
}

async function load() {
  const section = $('brief-box');
  if (!section) return;
  let clients = [];
  try {
    ({ clients = [] } = await call('/api/clients'));
  } catch {
    section.hidden = true;
    return;
  }
  section.hidden = !clients.length;
  if (!clients.length) return;
  const select = $('brief-client');
  const wanted = new URLSearchParams(location.search).get('eslatma');
  const keep = current || wanted || '';
  select.replaceChildren(
    el('option', { value: '' }, 'Mijozni tanlang'),
    ...clients.map((c) => el('option', { value: c.key }, `${c.name} · ${c.meetings} ta suhbat`)),
  );
  const pick = clients.find((c) => c.key === keep)?.key || '';
  select.value = pick;
  if (pick) {
    const fromLink = !current && pick === wanted;
    await show(pick);
    if (fromLink) section.scrollIntoView({ block: 'start' });
  } else if (current) show('');
}

$('brief-client')?.addEventListener('change', (e) => show(e.target.value));

// Bosh sahifa ko'rsatilganda ro'yxatni yangilaymiz (yangi suhbat tahlil qilingan bo'lishi mumkin).
const home = $('page-home');
if (home)
  new MutationObserver(() => !home.hidden && load()).observe(home, {
    attributes: true,
    attributeFilter: ['hidden'],
  });
load();

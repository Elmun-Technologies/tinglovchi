// Suhbatga savol berish: natija ekranida savol yoziladi, Claude transkriptdan javob beradi.
// Javobdagi [SS:DD:ss] vaqtlar va iqtiboslar bosilsa, yozuv o'sha joydan ochiladi (/m/<id>/play?t=…).
const $ = (id) => document.getElementById(id);
const meetingId = () => ($('btn-open')?.getAttribute('href') || '').match(/^\/m\/([^/]+)\//)?.[1];
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  return n;
};

async function call(path, { method = 'GET', json, timeout = 30_000 } = {}) {
  const res = await fetch(path, {
    method,
    headers: json ? { 'Content-Type': 'application/json' } : undefined,
    body: json ? JSON.stringify(json) : undefined,
    signal: AbortSignal.timeout(timeout),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) location.reload();
  if (!res.ok) throw new Error(data.error || `Xato ${res.status}`);
  return data;
}

const toSec = (h, m, s) => Number(h || 0) * 3600 + Number(m) * 60 + Number(s);
const playHref = (id, sec) => `/m/${encodeURIComponent(id)}/play?t=${sec}`;
const playLink = (id, sec, label) =>
  el(
    'a',
    {
      className: 'ask-time',
      href: playHref(id, sec),
      target: '_blank',
      rel: 'noopener',
      title: 'Yozuvni shu joydan eshitish',
    },
    `▶ ${label}`,
  );

/** Javob matni: [SS:DD:ss] belgilar bosiladigan havolaga aylanadi, qolgani oddiy matn. */
function answerNodes(id, text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(/\[(?:(\d{1,2}):)?(\d{1,3}):(\d{2})\]/g)) {
    out.push(text.slice(last, m.index));
    out.push(playLink(id, toSec(m[1], m[2], m[3]), m[0].slice(1, -1)));
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

function askItem(id, a) {
  const cites = (a.cites || []).map((c) =>
    el(
      'li',
      {},
      playLink(id, c.t, c.label),
      ' ',
      el('b', {}, `${c.speaker}: `),
      el('span', {}, `«${c.text}»`),
    ),
  );
  return el(
    'div',
    { className: 'ask-item' },
    el('p', { className: 'ask-q' }, a.question),
    el('p', { className: 'ask-a' }, ...answerNodes(id, a.answer || '')),
    cites.length ? el('ul', { className: 'ask-cites' }, ...cites) : null,
  );
}

let shownFor = null;
async function load() {
  const box = $('ready-ask');
  if (!box) return;
  const id = meetingId();
  if ($('view-ready')?.hidden || !id) return;
  if (shownFor === id) return;
  shownFor = id;
  $('ask-list').replaceChildren();
  $('ask-error').hidden = true;
  $('ask-input').value = '';
  try {
    const data = await call(`/api/meetings/${id}/ask`);
    if (shownFor !== id) return;
    box.hidden = false;
    // Tarifda yo'q bo'lsa — forma o'rniga izoh (oldingi savollar baribir ko'rinadi).
    $('ask-form').hidden = data.allowed === false;
    $('ask-locked').hidden = data.allowed !== false;
    // Eng yangisi tepada.
    $('ask-list').replaceChildren(
      ...(data.asks || [])
        .slice()
        .reverse()
        .map((a) => askItem(id, a)),
    );
  } catch {
    box.hidden = true; // savolsiz natija ham to'liq ishlaydi
  }
}

$('ask-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = meetingId();
  const input = $('ask-input');
  const question = input.value.trim();
  if (!id || !question) return;
  const btn = $('ask-btn');
  const err = $('ask-error');
  err.hidden = true;
  btn.disabled = true;
  input.disabled = true;
  btn.textContent = 'Javob tayyorlanmoqda…';
  try {
    const { ask } = await call(`/api/meetings/${id}/ask`, {
      method: 'POST',
      json: { question },
      timeout: 200_000,
    });
    if (meetingId() === id) {
      $('ask-list').prepend(askItem(id, ask));
      input.value = '';
    }
  } catch (ex) {
    err.textContent =
      ex.name === 'TimeoutError' ? 'Javob kechikdi. Qayta urinib ko‘ring.' : ex.message;
    err.hidden = false;
  } finally {
    btn.disabled = false;
    input.disabled = false;
    btn.textContent = 'So‘rash';
    input.focus();
  }
});

const watch = (node, attrs) =>
  node &&
  new MutationObserver(() => load()).observe(node, { attributes: true, attributeFilter: attrs });
watch($('view-ready'), ['hidden']);
watch($('btn-open'), ['href']);
// Boshqa suhbatdan qaytilganda qayta yuklash uchun: natija ekrani yashirilsa holatni tozalaymiz.
const ready = $('view-ready');
if (ready)
  new MutationObserver(() => {
    if (ready.hidden) shownFor = null;
  }).observe(ready, { attributes: true, attributeFilter: ['hidden'] });
load();

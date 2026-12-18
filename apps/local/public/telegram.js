// Tahlil tayyor ekrani: «Vazifalarni Telegram'ga yuborish». Har bir ishtirokchiga o'z vazifalari ketadi.
// app.js'dan alohida: suhbat id'si natija ekranidagi #btn-open havolasidan olinadi (/m/<id>/presentation.html).
const $ = (id) => document.getElementById(id);

async function call(path, { method = 'GET', json } = {}) {
  const res = await fetch(path, {
    method,
    headers: json ? { 'Content-Type': 'application/json' } : undefined,
    body: json ? JSON.stringify(json) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) location.reload();
  if (!res.ok) throw new Error(data.error || `Xato ${res.status}`);
  return data;
}

const meetingId = () => ($('btn-open')?.getAttribute('href') || '').match(/^\/m\/([^/]+)\//)?.[1];
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k !== null && k !== undefined));
  return n;
};

const STATUS = {
  sent: 'Yuborildi ✓',
  waiting: 'Odam botni hali ochmagan — havolani unga yuboring, ochishi bilan vazifalar yetadi',
  expired: 'Havola muddati o‘tdi — qayta yuboring',
  error: '',
};

function row(r) {
  const input = el('input', {
    type: 'text',
    name: r.key,
    value: r.username ? `@${r.username}` : '',
    placeholder: '@username (ixtiyoriy)',
    autocomplete: 'off',
    spellcheck: false,
  });
  input.setAttribute('aria-label', `${r.owner} — Telegram username`);
  const status = el('small', { className: 'tg-status' }, STATUS[r.status] || '');
  const share = el('div', { className: 'row-actions' });
  share.hidden = true;
  const showLink = (link) => {
    share.replaceChildren();
    share.hidden = !link;
    if (!link) return;
    const box = el('input', { type: 'text', readOnly: true, value: link });
    box.setAttribute('aria-label', 'Shaxsiy havola');
    const copy = el('button', { type: 'button', className: 'pill outline' }, 'Nusxalash');
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(link);
        copy.textContent = 'Nusxalandi';
        setTimeout(() => (copy.textContent = 'Nusxalash'), 1500);
      } catch {
        box.select();
      }
    };
    share.append(box, copy);
  };
  showLink(r.link);
  const titles = r.titles.slice(0, 3).join('; ') + (r.titles.length > 3 ? '…' : '');
  const label = el(
    'label',
    {},
    el('b', {}, r.owner),
    ` — ${r.count} ta vazifa `,
    el('small', {}, titles),
    input,
  );
  const wrap = el('div', { className: 'tg-row' }, label, status, share);
  wrap.dataset.key = r.key;
  wrap.update = (res) => {
    status.textContent = res.status === 'error' ? res.error : STATUS[res.status] || '';
    showLink(res.status === 'waiting' ? res.link : '');
  };
  return wrap;
}

let current = null;
async function open() {
  const id = meetingId();
  if (!id) return;
  current = id;
  const dlg = $('tg');
  const list = $('tg-list');
  $('tg-err').hidden = true;
  list.replaceChildren(el('p', { className: 'hint left' }, 'Yuklanmoqda…'));
  dlg.showModal();
  try {
    const { recipients, bot } = await call(`/api/meetings/${id}/telegram`);
    $('tg-bot').textContent = bot ? `@${bot}` : 'bot';
    list.replaceChildren(
      ...(recipients.length
        ? recipients.map(row)
        : [el('p', { className: 'hint left' }, 'Bu suhbatda vazifalar topilmadi.')]),
    );
    $('tg-send').disabled = !recipients.length;
  } catch (err) {
    list.replaceChildren();
    showErr(err.message);
  }
}

function showErr(msg) {
  $('tg-err').textContent = msg || '';
  $('tg-err').hidden = !msg;
}

async function sendAll(e) {
  e.preventDefault();
  showErr('');
  const rows = [...$('tg-list').querySelectorAll('.tg-row')];
  // Username yozilgan har bir odamga yuboriladi; bo'sh qoldirilganlarga yuborilmaydi.
  const recipients = rows
    .map((r) => ({ key: r.dataset.key, username: r.querySelector('input').value.trim() }))
    .filter((r) => r.username);
  if (!recipients.length) return showErr('Kamida bitta odamning Telegram username’ini yozing.');
  const btn = $('tg-send');
  btn.disabled = true;
  btn.textContent = 'Yuborilmoqda…';
  try {
    const { results } = await call(`/api/meetings/${current}/telegram`, {
      method: 'POST',
      json: { recipients },
    });
    for (const res of results) rows.find((r) => r.dataset.key === res.key)?.update(res);
  } catch (err) {
    showErr(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Yuborish';
  }
}

async function setup() {
  const btn = $('btn-tg');
  if (!btn || !$('tg')) return;
  try {
    const { enabled } = await call('/api/telegram');
    if (!enabled) return;
  } catch {
    return;
  }
  btn.hidden = false;
  btn.onclick = open;
  $('tg-form').addEventListener('submit', sendAll);
  $('tg-close').onclick = () => $('tg').close();
}
setup();

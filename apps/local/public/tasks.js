// Vazifa holatini kuzatish: natija ekranida suhbat vazifalari (bajarildi belgisi, muddat),
// bosh sahifada esa barcha suhbatlardagi ochiq va muddati o'tgan vazifalar («Vazifalar nazorati»).
// app.js'dan alohida: suhbat id'si natija ekranidagi #btn-open havolasidan olinadi (/m/<id>/presentation.html).
const $ = (id) => document.getElementById(id);

async function call(path, { method = 'GET', json } = {}) {
  const res = await fetch(path, {
    method,
    headers: json ? { 'Content-Type': 'application/json' } : undefined,
    body: json ? JSON.stringify(json) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) location.reload();
  if (!res.ok) throw new Error(data.error || `Xato ${res.status}`);
  return data;
}

const meetingId = () => ($('btn-open')?.getAttribute('href') || '').match(/^\/m\/([^/]+)\//)?.[1];
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  return n;
};

const STATE = {
  overdue: 'Muddati o‘tdi',
  soon: 'Muddat yaqin',
  open: 'Ochiq',
  done: 'Bajarildi',
};
const KIND = { task: '', send: 'Yuborish', review: 'Ko‘rib chiqish' };

function dueText(t) {
  if (!t.due) return t.deadline && t.deadline !== 'Belgilanmagan' ? t.deadline : 'Muddat yo‘q';
  const [y, m, d] = t.due.split('-');
  const label = `${Number(d)}.${m}.${y}`;
  if (t.done) return label;
  if (t.daysLeft < 0) return `${label} · ${-t.daysLeft} kun o‘tdi`;
  if (t.daysLeft === 0) return `${label} · bugun`;
  if (t.daysLeft === 1) return `${label} · ertaga`;
  return label;
}

const parseClock = (t) => {
  const m = String(t || '').match(/^(?:(\d{1,2}):)?(\d{1,3}):(\d{2})$/);
  return m ? Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
};
// Vazifa suhbatning qaysi joyida aytilgan — o'sha joydan yozuvni ochadigan havola.
function playLink(id, time) {
  const sec = parseClock(time);
  if (!id || sec === null) return null;
  return el(
    'a',
    {
      className: 'task-play',
      href: `/m/${encodeURIComponent(id)}/play?t=${sec}`,
      target: '_blank',
      rel: 'noopener',
      title: 'Yozuvni shu joydan eshitish',
    },
    `▶ ${time}`,
  );
}

/** Bitta vazifa qatori. onPatch(body) → yangilangan vazifa yoki xato. */
function taskRow(t, { onPatch, meetingLink, play } = {}) {
  const box = el('input', { type: 'checkbox', checked: t.done, disabled: !t.canEdit });
  box.setAttribute('aria-label', `${t.title} — bajarildi`);
  const badge = el('span', { className: `task-state ${t.state}` }, STATE[t.state] || '');
  const owner = t.owner && t.owner !== 'Belgilanmagan' ? t.owner : 'Mas’ul belgilanmagan';
  const meta = el(
    'small',
    { className: 'task-meta' },
    [
      KIND[t.kind],
      owner,
      t.sentTo ? `@${t.sentTo}` : '',
      t.doneBy?.startsWith('telegram:') && t.done ? 'Telegram orqali' : '',
    ]
      .filter(Boolean)
      .join(' · '),
  );
  const due = el('span', { className: 'task-due' }, dueText(t));
  const body = el(
    'div',
    { className: 'task-body' },
    el('span', { className: 'task-title' }, t.title),
    meta,
    meetingLink || play
      ? el(
          'small',
          { className: 'task-links' },
          meetingLink || null,
          meetingLink && play ? ' · ' : null,
          play || null,
        )
      : null,
  );
  const right = el('div', { className: 'task-right' }, badge, due);
  const row = el('div', { className: `task-row ${t.state}` }, box, body, right);
  if (t.canEdit && onPatch) {
    box.onchange = async () => {
      box.disabled = true;
      try {
        await onPatch({ done: box.checked });
      } catch (err) {
        box.checked = !box.checked;
        alert(err.message);
      } finally {
        box.disabled = false;
      }
    };
    // Muddatni qo'lda o'rnatish (tahlildagi matn tushunarsiz bo'lsa yoki o'zgargan bo'lsa).
    const date = el('input', { type: 'date', value: t.due || '', className: 'task-date' });
    date.setAttribute('aria-label', `${t.title} — muddat`);
    date.onchange = async () => {
      try {
        await onPatch({ due: date.value || null });
      } catch (err) {
        alert(err.message);
      }
    };
    due.onclick = () => {
      due.replaceWith(date);
      date.showPicker?.();
      date.focus();
    };
    due.title = 'Muddatni o‘zgartirish';
    due.classList.add('editable');
  }
  return row;
}

// ------------------------------------------------------------------ Natija ekrani
let shownFor = '';
async function loadMeetingTasks() {
  const id = meetingId();
  const box = $('ready-tasks');
  if (!box || !id || $('view-ready').hidden) return;
  if (shownFor === id && box.dataset.loaded) return;
  shownFor = id;
  const lp = $('lnk-play');
  if (lp) lp.href = `/m/${encodeURIComponent(id)}/play`;
  box.dataset.loaded = '';
  box.hidden = true;
  try {
    const data = await call(`/api/meetings/${id}/tasks`);
    if (meetingId() !== id) return;
    render(id, data);
  } catch {
    /* vazifalarsiz natija ham to'liq ishlaydi */
  }
}

function render(id, data) {
  const box = $('ready-tasks');
  const list = $('ready-tasks-list');
  box.dataset.loaded = '1';
  const tasks = data.tasks || [];
  box.hidden = !tasks.length;
  if (!tasks.length) return;
  const done = tasks.filter((t) => t.done).length;
  $('ready-tasks-sum').textContent = `${done} / ${tasks.length} bajarildi`;
  list.replaceChildren(
    ...tasks.map((t) =>
      taskRow(
        { ...t, canEdit: data.canEdit },
        {
          play: playLink(id, t.time),
          onPatch: async (body) => {
            const next = await call(`/api/meetings/${id}/tasks/${t.id}`, {
              method: 'PATCH',
              json: body,
            });
            render(id, next);
            loadBoard();
          },
        },
      ),
    ),
  );
}

// ------------------------------------------------------------------ Bosh sahifa: nazorat
const BOARD_LIMIT = 8;
let boardAll = false;
async function loadBoard() {
  const box = $('task-board');
  if (!box) return;
  let data;
  try {
    data = await call('/api/tasks');
  } catch {
    box.hidden = true;
    return;
  }
  const tasks = data.tasks || [];
  const c = data.counts || {};
  box.hidden = !tasks.length;
  if (!tasks.length) return;
  $('board-counts').replaceChildren(
    ...[
      ['overdue', c.overdue, 'muddati o‘tgan'],
      ['soon', c.soon, 'muddati yaqin'],
      ['open', c.open, 'ochiq'],
      ['done', c.done, 'bajarilgan'],
    ]
      .filter(([, n]) => n)
      .map(([k, n, label]) => el('span', { className: `task-state ${k}` }, `${n} ${label}`)),
  );
  const shown = boardAll ? tasks : tasks.slice(0, BOARD_LIMIT);
  $('board-list').replaceChildren(
    ...shown.map((t) =>
      taskRow(t, {
        play: playLink(t.meetingId, t.time),
        meetingLink: el(
          'a',
          {
            className: 'task-meeting',
            href: `/m/${encodeURIComponent(t.meetingId)}/presentation.html`,
            target: '_blank',
            rel: 'noopener',
          },
          t.meetingTitle,
        ),
        onPatch: async (body) => {
          await call(`/api/meetings/${t.meetingId}/tasks/${t.id}`, { method: 'PATCH', json: body });
          await loadBoard();
          if (meetingId() === t.meetingId) {
            $('ready-tasks').dataset.loaded = '';
            loadMeetingTasks();
          }
        },
      }),
    ),
  );
  const more = $('board-more');
  more.hidden = tasks.length <= BOARD_LIMIT;
  more.textContent = boardAll ? 'Kamroq ko‘rsatish' : `Hammasi (${tasks.length})`;
}

$('board-more')?.addEventListener('click', () => {
  boardAll = !boardAll;
  loadBoard();
});

// Natija ekrani ochilganda (yoki boshqa suhbatga o'tilganda) vazifalarni yuklaymiz.
const watch = (node, attrs) =>
  node &&
  new MutationObserver(() => loadMeetingTasks()).observe(node, {
    attributes: true,
    attributeFilter: attrs,
  });
watch($('view-ready'), ['hidden']);
watch($('btn-open'), ['href']);
// Bosh sahifa ko'rsatilganda nazoratni yangilaymiz (boshqa sahifadan qaytilganda ham).
const home = $('page-home');
if (home)
  new MutationObserver(() => !home.hidden && loadBoard()).observe(home, {
    attributes: true,
    attributeFilter: ['hidden'],
  });
loadBoard();
loadMeetingTasks();

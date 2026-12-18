// Yozuvni kerakli joydan eshitish: /m/<id>/play?t=<soniya>. Suhbat bir nechta audio qismdan iborat
// bo'lishi mumkin — global vaqtni qism + siljishga aylantiramiz va keyingi qismga o'zi o'tamiz.
const $ = (id) => document.getElementById(id);
const id = location.pathname.match(/^\/m\/([^/]+)\/play$/)?.[1];
const audio = $('pl-audio');
let segments = [];
let current = -1;
let lines = [];

const clock = (sec) => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};
const parseClock = (t) => {
  const m = String(t).match(/^(?:(\d{1,2}):)?(\d{1,3}):(\d{2})$/);
  return m ? Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
};

function locate(sec) {
  const ms = Math.max(0, sec * 1000);
  let i = 0;
  segments.forEach((s, k) => s.startMs <= ms && (i = k));
  const s = segments[i];
  const end = s.durationMs ? s.startMs + s.durationMs : Infinity;
  if (ms >= end && segments[i + 1]) return { i: i + 1, offset: 0 };
  return { i, offset: Math.max(0, (ms - s.startMs) / 1000) };
}

const globalTime = () => (current < 0 ? 0 : segments[current].startMs / 1000 + audio.currentTime);

function seek(sec, play = true) {
  if (!segments.length) return;
  const { i, offset } = locate(sec);
  const go = () => {
    audio.currentTime = offset;
    if (play) audio.play().catch(() => {});
  };
  if (i !== current) {
    current = i;
    audio.src = segments[i].url;
    $('pl-part').textContent = segments.length > 1 ? `${i + 1}/${segments.length}-qism` : '';
    audio.addEventListener('loadedmetadata', go, { once: true });
    audio.load();
  } else go();
  history.replaceState(null, '', `?t=${Math.floor(sec)}`);
}

function highlight() {
  const now = globalTime();
  $('pl-clock').textContent = clock(now);
  let active = null;
  for (const l of lines) if (l.sec <= now + 0.3) active = l;
  for (const l of lines) l.el.classList.toggle('active', l === active);
}

audio.addEventListener('timeupdate', highlight);
audio.addEventListener('ended', () => {
  if (segments[current + 1]) seek(segments[current + 1].startMs / 1000);
});
audio.addEventListener('error', () => {
  const e = $('pl-error');
  e.hidden = false;
  e.textContent = 'Audio ochilmadi. Fayl o‘chirilgan yoki brauzer bu formatni qo‘llamaydi.';
});
$('pl-back').onclick = () => seek(Math.max(0, globalTime() - 10));
$('pl-fwd').onclick = () => seek(globalTime() + 10);

async function main() {
  if (!id) return;
  const res = await fetch(`/api/meetings/${id}/audio`);
  if (res.status === 401) return location.assign('/');
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Suhbat topilmadi');
  segments = data.segments || [];
  $('pl-title').textContent = data.title || 'Suhbat';
  document.title = `${data.title || 'Suhbat'} · yozuv`;
  if (data.createdAt)
    $('pl-meta').textContent = new Date(data.createdAt).toLocaleString('uz-UZ', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  if (!segments.length) throw new Error('Bu suhbatda eshitiladigan audio yo‘q');
  const t = Number(new URLSearchParams(location.search).get('t')) || 0;
  seek(t, false);
  $('pl-clock').textContent = clock(t);

  if (data.hasTranscript) {
    const tr = await fetch(`/m/${id}/transcript.txt`).then((r) => (r.ok ? r.text() : ''));
    const list = $('pl-tr');
    for (const raw of tr.split('\n')) {
      const m = raw.match(/^\[([\d:]+)\]\s*([^:]+):\s*(.*)$/);
      if (!m) continue;
      const sec = parseClock(m[1]);
      if (sec === null) continue;
      const el = document.createElement('li');
      const time = document.createElement('button');
      time.type = 'button';
      time.className = 'tr-time';
      time.textContent = clock(sec);
      const who = document.createElement('b');
      who.textContent = m[2];
      el.append(time, who, document.createTextNode(` ${m[3]}`));
      el.onclick = () => seek(sec);
      list.append(el);
      lines.push({ sec, el });
    }
    $('pl-tr-box').hidden = !lines.length;
    highlight();
    // Kerakli joyga yaqin qatorni ko'rinadigan qilamiz
    lines.findLast?.((l) => l.sec <= t + 0.3)?.el.scrollIntoView({ block: 'center' });
  }
}

main().catch((err) => {
  const e = $('pl-error');
  e.hidden = false;
  e.textContent = err.message;
});

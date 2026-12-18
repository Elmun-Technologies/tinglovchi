// «Profil» → Telegram bot: hisobni botga ulash. Ulangandan keyin botga yuborilgan ovozli xabar yoki
// audio fayl shu hisobda tahlil qilinadi, xulosa va vazifalar Telegram'ga qaytadi.
const $ = (id) => document.getElementById(id);

async function call(path, method = 'GET') {
  const res = await fetch(path, { method, signal: AbortSignal.timeout(20_000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Xato ${res.status}`);
  return data;
}

const box = $('tg-link');
const status = $('tg-link-status');
const open = $('tg-link-open');
const unlink = $('tg-unlink');
const INTRO =
  'Botga ovozli xabar yoki suhbat yozuvini yuborsangiz, tahlil qilib qisqa xulosa va vazifalarni o‘sha yerga qaytaradi.';
let poll = null;

function stopPoll() {
  clearInterval(poll);
  poll = null;
}

function show(state) {
  box.hidden = !state.enabled;
  if (!state.enabled) return;
  if (state.linked) {
    stopPoll();
    status.textContent = `Ulangan${state.linked.name ? `: ${state.linked.name}` : ''}. ${INTRO}`;
    open.hidden = true;
    unlink.hidden = false;
  } else {
    status.textContent = `${INTRO} Havola 30 daqiqa amal qiladi.`;
    unlink.hidden = true;
  }
}

async function refresh() {
  try {
    const state = await call('/api/telegram/link');
    show(state);
    if (state.enabled && !state.linked) {
      const { link } = await call('/api/telegram/link', 'POST');
      open.href = link;
      open.hidden = false;
    }
  } catch (err) {
    box.hidden = true;
    console.warn('Telegram holati olinmadi:', err.message);
  }
}

// Telegram'da Start bosilgach holat o'zi yangilanadi (2 daqiqagacha kutamiz).
open.addEventListener('click', () => {
  stopPoll();
  status.textContent = 'Telegram’da «Start» tugmasini bosing…';
  let left = 40;
  poll = setInterval(async () => {
    if (--left < 0 || !$('profile').open) return stopPoll();
    const state = await call('/api/telegram/link').catch(() => null);
    if (state?.linked) show(state);
  }, 3000);
});

unlink.addEventListener('click', async () => {
  unlink.disabled = true;
  try {
    await call('/api/telegram/link', 'DELETE');
    await refresh();
  } catch (err) {
    status.textContent = err.message;
  } finally {
    unlink.disabled = false;
  }
});

new MutationObserver(() => {
  if ($('profile').open) refresh();
  else stopPoll();
}).observe($('profile'), { attributes: true, attributeFilter: ['open'] });

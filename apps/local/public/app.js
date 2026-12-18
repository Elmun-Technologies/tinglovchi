// tinglovchi — sahifa mantig'i: Start → yozib olish → Stop → tahlil → prezentatsiya.
const $ = (id) => document.getElementById(id);

// Har 20 daqiqada yangi mustaqil audio fayl. (?segmentSeconds=N — faqat sinov uchun qisqartirish.)
const SEGMENT_MS =
  (Number(new URLSearchParams(location.search).get('segmentSeconds')) || 20 * 60) * 1000;
const TIMESLICE_MS = 5000; // har 5 soniyada diskka saqlash
const VIEWS = ['idle', 'rec', 'proc', 'ready', 'fail'];

let settings = null;
let meetings = [];
let currentId = null; // ekranda ko'rsatilayotgan suhbat
let pollTimer = null;

function show(view) {
  for (const v of VIEWS) $(`view-${v}`).hidden = v !== view;
  document.body.classList.toggle('recording', view === 'rec');
}

// Yon menyudagi sahifalar: Suhbatlar, Jamoa va limit, Tarif.
const PAGES = ['home', 'org', 'plan'];
function showPage(page) {
  for (const p of PAGES) $(`page-${p}`).hidden = p !== page;
  for (const b of document.querySelectorAll('.nav-item[data-page]'))
    b.classList.toggle('active', b.dataset.page === page);
  $('limit-card').classList.toggle('active', page === 'plan');
  window.scrollTo(0, 0);
}

function banner(text, { error = false, action = null } = {}) {
  const el = $('banner');
  if (!text) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.className = `banner${error ? ' error' : ''}`;
  el.textContent = text;
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = action.label;
    b.onclick = action.onClick;
    el.append(b);
  }
}

// timeoutMs: osilib qolgan so'rov (masalan, tarmoq «yarim uzilgan») navbatni abadiy to'xtatib qo'ymasin.
async function api(path, { method = 'GET', json, body, headers, timeoutMs = 30000 } = {}) {
  const res = await fetch(path, {
    method,
    headers: json ? { 'Content-Type': 'application/json', ...headers } : headers,
    body: json ? JSON.stringify(json) : body,
    signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  // Server rejimida sessiya tugasa — kirish sahifasiga (yozuv paytida emas: yozuvni uzib qo'ymaslik uchun).
  if (res.status === 401 && !rec.active) {
    location.reload();
    await new Promise(() => {});
  }
  if (!res.ok)
    throw Object.assign(new Error(data.error || `Xato ${res.status}`), { status: res.status });
  return data;
}

const fmtClock = (ms) => {
  const s = Math.floor(ms / 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
};
const fmtCost = (c, a) => {
  const base =
    c && typeof c.usd === 'number'
      ? ` · Claude ≈ $${c.usd.toFixed(2)}${c.runs > 1 ? ` (${c.runs} marta)` : ''}`
      : '';
  return a && typeof a.usd === 'number' && a.count
    ? `${base} · savollar ≈ $${a.usd.toFixed(2)} (${a.count} ta)`
    : base;
};
const fmtDuration = (ms) => {
  if (ms > 0 && ms < 60000) return `${Math.max(1, Math.round(ms / 1000))} soniya`;
  const min = Math.round(ms / 60000);
  const h = Math.floor(min / 60);
  return h ? `${h} soat ${min % 60} daqiqa` : `${min} daqiqa`;
};
const fmtDate = (iso) =>
  new Date(iso).toLocaleString('uz-UZ', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

// ---------------------------------------------------------------- Brauzerdagi zaxira (IndexedDB)
// Har bir audio parcha serverga yuborilishidan OLDIN brauzerga yoziladi va server qabul qilgach o'chiriladi.
// Internet yo'q paytda telefon brauzerni yopib qo'ysa ham, sahifa qayta ochilganda qolgani yuboriladi.
const spool = (() => {
  let dbp = null;
  const db = () =>
    (dbp ||= new Promise((resolve, reject) => {
      const r = indexedDB.open('suhbat', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('chunks', { keyPath: 'key' });
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    }).catch((err) => {
      dbp = null; // keyingi safar yana urinib ko'ramiz
      throw err;
    }));
  const tx = async (mode, fn) => {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction('chunks', mode);
      const req = fn(t.objectStore('chunks'));
      t.oncomplete = () => resolve(req?.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  };
  const safe = (p) => p.catch(() => undefined); // brauzer ruxsat bermasa (masalan, maxfiy rejim) — zaxirasiz ishlaymiz
  const pad = (n) => String(n).padStart(6, '0');
  return {
    key: (meetingId, seg, seq) => `${meetingId}|${pad(seg)}|${seq === 'done' ? 'z' : pad(seq)}`,
    put: (item) => safe(tx('readwrite', (st) => st.put(item))),
    del: (key) => safe(tx('readwrite', (st) => st.delete(key))),
    all: async () => (await safe(tx('readonly', (st) => st.getAll()))) || [],
  };
})();

// Oldingi sessiyadan yuborilmay qolgan parchalarni tartib bilan serverga yetkazadi.
// true — hammasi yuborildi (yoki yuboradigan narsa yo'q).
// Bir nechta tab ochiq bo'lsa — faqat bittasi yuboradi (navigator.locks), qolganlari kutmaydi.
let flushing = null;
function flushLeftovers() {
  if (!navigator.locks) return flushLeftoversNow();
  return navigator.locks.request('suhbat-flush', { ifAvailable: true }, (lock) =>
    lock ? flushLeftoversNow() : false,
  );
}

// Bu parchani shu tab yuborishi kerakmi: hozir yozilayotgan suhbat (shu yoki boshqa tabda) va
// boshqa foydalanuvchining audiosi (umumiy kompyuter) tegilmaydi.
function mineToFlush(it) {
  if (rec.active && it.meetingId === rec.meetingId) return false;
  const me = settings?.me?.username;
  if (it.owner && me && it.owner !== me) return false;
  if (meetings.some((m) => m.id === it.meetingId && m.live)) return false;
  return true;
}

function flushLeftoversNow() {
  return (flushing ||= (async () => {
    try {
      const items = (await spool.all())
        .filter(mineToFlush)
        .sort((a, b) => (a.key < b.key ? -1 : 1));
      if (!items.length) return true;
      banner('Oldingi yozuvdan yuborilmay qolgan audio serverga yuborilmoqda…');
      for (const it of items) {
        try {
          if (it.kind === 'done')
            await api(`/api/meetings/${it.meetingId}/segment-done?seg=${it.seg}`, {
              method: 'POST',
            });
          else
            await api(
              `/api/meetings/${it.meetingId}/chunk?seg=${it.seg}&seq=${it.seq}&startMs=${it.startMs}&t=${it.t}`,
              {
                method: 'POST',
                body: it.blob,
                headers: { 'Content-Type': it.type },
                timeoutMs: 120000,
              },
            );
          await spool.del(it.key);
        } catch (err) {
          const retryable =
            !err.status || err.status >= 500 || err.status === 408 || err.status === 401;
          if (retryable) {
            banner(
              'Oldingi yozuvdan yuborilmay qolgan audio bor — internet qaytishi bilan yuboriladi. Sahifani yopmang.',
              { error: true },
            );
            setTimeout(() => flushLeftovers().then((ok) => ok && refresh()), 10000);
            return false;
          }
          await spool.del(it.key); // server bu parchani qabul qilmaydi (suhbat o'chirilgan va h.k.)
        }
      }
      banner('Oldingi yozuvdan yuborilmay qolgan audio serverga yetkazildi.', {
        action: { label: 'Yopish', onClick: () => banner(null) },
      });
      return true;
    } finally {
      flushing = null;
    }
  })());
}

// ---------------------------------------------------------------- Yozib olish
const rec = {
  active: false,
  paused: false,
  meetingId: null,
  stream: null,
  recorder: null,
  mime: '',
  segIndex: 0,
  segStartMs: 0,
  accumulatedMs: 0, // pauzalarsiz yozilgan vaqt
  resumedAt: 0,
  rotateTimer: null,
  tickTimer: null,
  queue: Promise.resolve(),
  pending: 0,
  uploadFailing: false,
  wakeLock: null,
  audioCtx: null,
  analyser: null,
  silentSince: 0,
  stopping: false,
  reconnecting: false,
  mutedAt: 0, // telefon orqaga o'tib, mikrofon vaqtincha o'chgan payt
  rejected: false, // server parchani butunlay rad etdi — yozuv saqlanmayapti
};

// Telefonlar: sahifa orqada (boshqa ilova, ekran o'chgan) turganda brauzer mikrofonni to'xtatishi mumkin.
// Bunday paytda mikrofonni qayta olish imkonsiz — foydalanuvchi qaytgach yozuvni o'zimiz tiklaymiz.
const IS_IOS =
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IS_MOBILE = IS_IOS || /Android|Mobi/i.test(navigator.userAgent);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function whenVisible() {
  if (document.visibilityState === 'visible') return Promise.resolve();
  return new Promise((resolve) => {
    const on = () => {
      if (document.visibilityState !== 'visible') return;
      document.removeEventListener('visibilitychange', on);
      resolve();
    };
    document.addEventListener('visibilitychange', on);
  });
}

const elapsedMs = () =>
  rec.accumulatedMs + (rec.paused || !rec.resumedAt ? 0 : performance.now() - rec.resumedAt);

function pickMime() {
  const options = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return options.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
}

// Parchalar serverga qat'iy ketma-ket yuboriladi; xato bo'lsa, muvaffaqiyatgacha qayta uriniladi.
function enqueue(task) {
  rec.pending++;
  rec.queue = rec.queue.then(async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        await task();
        if (rec.uploadFailing && !rec.rejected) {
          rec.uploadFailing = false;
          banner(null);
        }
        break;
      } catch (err) {
        const retryable =
          !err.status || err.status >= 500 || err.status === 408 || err.status === 401;
        if (!retryable) {
          console.error('Parcha rad etildi', err);
          // Jimgina tashlab yubormaymiz: foydalanuvchi audio saqlanmayotganini bilishi kerak.
          rec.rejected = true;
          rec.uploadFailing = true;
          banner(
            `Server audioni qabul qilmadi: ${err.message}. Shu paytgacha yozilgan qism saqlangan — STOP bosib tahlil qiling.`,
            { error: true },
          );
          break;
        }
        rec.uploadFailing = true;
        if (err.status === 401) {
          banner(
            'Sessiya tugagan. Yozuv davom etmoqda — boshqa tabda saytga qayta kiring, audio o‘zi yuboriladi.',
            { error: true },
          );
          await new Promise((r) => setTimeout(r, 5000));
          continue;
        }
        banner(
          settings?.serverMode
            ? 'Internet uzildi. Yozuv davom etmoqda, audio shu kompyuter xotirasida turibdi — internet qaytishi bilan yuboriladi. Sahifani YOPMANG.'
            : 'Audio diskka saqlanmayapti — dastur oynasi (qora oyna) yopilgan bo‘lishi mumkin. Qayta urinilmoqda…',
          { error: true },
        );
        await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** attempt, 10000)));
      }
    }
    rec.pending--;
  });
  return rec.queue;
}

function startSegment() {
  rec.segIndex++;
  let seq = 0; // shu bo'lak ichidagi parcha tartib raqami
  rec.segStartMs = Math.round(elapsedMs());
  const seg = rec.segIndex;
  const startMs = rec.segStartMs;
  const meetingId = rec.meetingId;
  const owner = settings?.me?.username || '';
  const recorder = new MediaRecorder(
    rec.stream,
    rec.mime ? { mimeType: rec.mime, audioBitsPerSecond: 48000 } : {},
  );
  recorder.ondataavailable = (e) => {
    if (!e.data || !e.data.size) return;
    const n = seq++;
    const t = Math.round(elapsedMs());
    const type = (e.data.type || rec.mime || 'audio/webm').split(';')[0];
    const key = spool.key(meetingId, seg, n);
    const saved = spool.put({
      key,
      kind: 'chunk',
      meetingId,
      owner,
      seg,
      seq: n,
      startMs,
      t,
      type,
      blob: e.data,
    });
    enqueue(async () => {
      await saved;
      await api(`/api/meetings/${meetingId}/chunk?seg=${seg}&seq=${n}&startMs=${startMs}&t=${t}`, {
        method: 'POST',
        body: e.data,
        headers: { 'Content-Type': type },
        timeoutMs: 120000,
      });
      await spool.del(key);
    });
  };
  recorder.onstop = () => {
    const key = spool.key(meetingId, seg, 'done');
    const saved = spool.put({ key, kind: 'done', meetingId, owner, seg });
    enqueue(async () => {
      await saved;
      await api(`/api/meetings/${meetingId}/segment-done?seg=${seg}`, { method: 'POST' });
      await spool.del(key);
    });
  };
  recorder.onerror = (e) => console.error('MediaRecorder xatosi', e.error || e);
  recorder.start(TIMESLICE_MS);
  rec.recorder = recorder;
  clearTimeout(rec.rotateTimer);
  rec.rotateTimer = setTimeout(rotateSegment, SEGMENT_MS);
}

// Eski bo'lakni yopib, shu zahoti yangisini boshlaydi (oradagi uzilish — millisoniyalar).
function rotateSegment() {
  if (!rec.active || rec.stopping) return;
  if (rec.paused) {
    rec.rotateTimer = setTimeout(rotateSegment, 30000);
    return;
  }
  const old = rec.recorder;
  startSegment();
  if (old.state !== 'inactive') old.stop();
}

async function acquireWakeLock() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible') {
      if (rec.wakeLock && !rec.wakeLock.released) return; // allaqachon olingan
      rec.wakeLock = await navigator.wakeLock.request('screen');
    }
  } catch {
    // ixtiyoriy imkoniyat
  }
}

function startMeter() {
  try {
    rec.audioCtx = new AudioContext();
    const src = rec.audioCtx.createMediaStreamSource(rec.stream);
    rec.analyser = rec.audioCtx.createAnalyser();
    rec.analyser.fftSize = 1024;
    src.connect(rec.analyser);
    // iOS Safari AudioContext'ni «to'xtatilgan» holda yaratadi — daraja ko'rsatkichi jim qolmasin.
    if (rec.audioCtx.state === 'suspended') rec.audioCtx.resume().catch(() => {});
  } catch {
    rec.analyser = null;
  }
}

function tick() {
  if (!rec.active) return;
  $('timer').textContent = fmtClock(elapsedMs());
  const maxMs = (settings?.me?.maxMinutes || 0) * 60000;
  if (maxMs && !rec.stopping) {
    const left = maxMs - elapsedMs();
    if (left <= 0) {
      stopRecording({ auto: true });
      return;
    }
    if (left < 120000 && !rec.limitWarned) {
      rec.limitWarned = true;
      banner(
        `Hisobingizda ${settings.me.maxMinutes} daqiqa bor — 2 daqiqadan so‘ng yozuv o‘zi to‘xtab, tahlil boshlanadi.`,
        { error: true },
      );
    }
  }
  if (rec.analyser && !rec.paused) {
    const buf = new Float32Array(rec.analyser.fftSize);
    rec.analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    const level = Math.min(1, Math.sqrt(sum / buf.length) * 6);
    $('meter-bar').style.width = `${Math.round(level * 100)}%`;
    $('btn-stop').style.setProperty('--level', level.toFixed(2));
    const now = performance.now();
    if (level > 0.01) {
      if (rec.silentSince && !rec.uploadFailing) banner(null);
      rec.silentSince = 0;
    } else if (!rec.silentSince) rec.silentSince = now;
    else if (now - rec.silentSince > 45000 && !rec.uploadFailing) {
      banner('Mikrofondan ovoz kelmayapti. Mikrofon o‘chirilmaganini tekshiring.', { error: true });
    }
  }
}

async function getStream() {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: true,
    },
  });
}

function watchTrack() {
  const track = rec.stream.getAudioTracks()[0];
  if (!track) return;
  track.onended = () => {
    if (rec.active && !rec.stopping) reconnectMic();
  };
  // Telefon orqaga o'tganda mikrofon «o'chadi» (muted), qaytganda yana yoqiladi — uzilishni aytib qo'yamiz.
  track.onmute = () => {
    if (rec.active && !rec.paused) rec.mutedAt = performance.now();
  };
  track.onunmute = () => {
    if (!rec.mutedAt) return;
    const gap = performance.now() - rec.mutedAt;
    rec.mutedAt = 0;
    if (rec.active && gap > 3000) reportGap(gap);
  };
}

function reportGap(gapMs) {
  if (rec.uploadFailing) return;
  banner(
    `Telefon boshqa ilovaga o‘tgan yoki ekran o‘chgan paytda yozuv taxminan ${fmtDuration(gapMs)} to‘xtab qoldi. Hozir yozuv davom etmoqda.`,
    { error: true, action: { label: 'Tushunarli', onClick: () => banner(null) } },
  );
}

// Mikrofon uzildi (quloqchin chiqarildi, telefon orqaga o'tdi...) — yangi mikrofon bilan davom etamiz.
// Sahifa orqada bo'lsa, foydalanuvchi qaytishini kutamiz; topilmasa — har 5 soniyada qayta urinamiz.
async function reconnectMic() {
  if (rec.reconnecting) return;
  rec.reconnecting = true;
  const old = rec.recorder;
  const lostAt = performance.now();
  const meetingId = rec.meetingId; // STOP bosilib yangi yozuv boshlansa — eski sikl to'xtaydi
  const alive = () => rec.active && !rec.stopping && rec.meetingId === meetingId;
  banner('Mikrofon uzildi — qayta ulanilmoqda…', { error: true });
  let wake = null;
  for (let attempt = 0; alive(); attempt++) {
    await whenVisible();
    if (!alive()) break;
    try {
      const stream = await getStream();
      rec.stream?.getTracks().forEach((t) => t.stop());
      rec.stream = stream;
      watchTrack();
      rec.audioCtx?.close().catch(() => {});
      startMeter();
      if (rec.micLost) {
        rec.micLost = false;
        rec.paused = false;
        rec.resumedAt = performance.now();
        setPausedUi(false);
        $('btn-pause').hidden = false;
      }
      startSegment();
      // Foydalanuvchi pauza qilgan bo'lsa — yangi mikrofon bilan ham yozmaymiz.
      if (rec.paused && rec.recorder.state === 'recording') rec.recorder.pause();
      if (old.state !== 'inactive') old.stop();
      else
        enqueue(() =>
          api(`/api/meetings/${meetingId}/segment-done?seg=${rec.segIndex - 1}`, {
            method: 'POST',
          }),
        );
      acquireWakeLock();
      const gap = performance.now() - lostAt;
      if (gap > 10000) reportGap(gap);
      else banner(null);
      break;
    } catch (err) {
      if (attempt === 0) {
        // Yozuv to'xtadi: soatni ham to'xtatamiz, shunda davomiylik haqiqiy yozilgan vaqtga teng bo'ladi.
        rec.accumulatedMs = elapsedMs();
        rec.paused = true;
        rec.micLost = true;
        setPausedUi(true);
        $('rec-label').textContent = 'Mikrofon uzildi — yozilmayapti';
        $('btn-pause').hidden = true;
      }
      const denied = err?.name === 'NotAllowedError';
      banner(
        denied
          ? 'Mikrofonga ruxsat yo‘q. Shu paytgacha yozilgan qism saqlangan. Ruxsat bering va «Qayta ulash»ni bosing — yoki STOP bosib tahlil qiling.'
          : 'Mikrofon topilmadi. Shu paytgacha yozilgan qism saqlangan. Qayta ulanishga urinyapmiz — yoki STOP bosib tahlil qiling.',
        { error: true, action: { label: 'Qayta ulash', onClick: () => wake?.() } },
      );
      // Ruxsat berilmagan bo'lsa — tugma bosilishini kutamiz; aks holda 5 soniyadan keyin o'zimiz urinamiz.
      await new Promise((resolve) => {
        wake = resolve;
        if (!denied) sleep(5000).then(resolve);
      });
    }
  }
  rec.reconnecting = false;
}

async function startRecording() {
  if (rec.active) return;
  const btn = $('btn-start');
  btn.disabled = true;
  try {
    if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        'Bu brauzer ovoz yozishni qo‘llab-quvvatlamaydi. Google Chrome yoki Microsoft Edge’dan foydalaning.',
      );
    }
    try {
      rec.stream = await getStream();
    } catch (err) {
      if (err.name === 'NotAllowedError')
        throw new Error(
          'Mikrofonga ruxsat berilmadi. Manzil satridagi qulf belgisini bosib, mikrofonga ruxsat bering.',
        );
      if (err.name === 'NotFoundError')
        throw new Error('Mikrofon topilmadi. Mikrofon ulanganini tekshiring.');
      throw err;
    }
    const { meeting } = await api('/api/meetings', { method: 'POST', json: {} });
    Object.assign(rec, {
      active: true,
      paused: false,
      stopping: false,
      meetingId: meeting.id,
      mime: pickMime(),
      segIndex: 0,
      accumulatedMs: 0,
      resumedAt: performance.now(),
      queue: Promise.resolve(),
      pending: 0,
      uploadFailing: false,
      silentSince: 0,
      micLost: false,
      reconnecting: false,
      mutedAt: 0,
      rejected: false,
      limitWarned: false,
    });
    $('btn-pause').hidden = false;
    if (IS_MOBILE)
      $('rec-note').textContent = IS_IOS
        ? 'iPhone: ekran yoniq tursin va boshqa ilovaga o‘tmang — Safari orqada turganda mikrofonni to‘xtatadi. Qaytsangiz, yozuv o‘zi davom etadi.'
        : 'Telefon: shu sahifa ochiq tursin. Boshqa ilovaga o‘tsangiz, yozuv to‘xtashi mumkin — qaytganingizda o‘zi davom etadi.';
    currentId = meeting.id;
    watchTrack();
    startMeter();
    startSegment();
    acquireWakeLock();
    rec.tickTimer = setInterval(tick, 100);
    setPausedUi(false);
    $('timer').textContent = '00:00:00';
    banner(null);
    show('rec');
  } catch (err) {
    // Yarim boshlangan yozuvni to'liq bekor qilamiz — aks holda ilova «yozilmoqda» holatida qotib qoladi.
    const startedId = rec.active ? rec.meetingId : null;
    rec.active = false;
    clearTimeout(rec.rotateTimer);
    clearInterval(rec.tickTimer);
    if (rec.recorder?.state && rec.recorder.state !== 'inactive') rec.recorder.stop();
    rec.stream?.getTracks().forEach((t) => t.stop());
    rec.audioCtx?.close().catch(() => {});
    rec.wakeLock?.release().catch(() => {});
    if (startedId) api(`/api/meetings/${startedId}`, { method: 'DELETE' }).catch(() => {});
    show('idle');
    banner(err.message || String(err), { error: true });
    refresh();
  } finally {
    btn.disabled = false;
  }
}

function setPausedUi(paused) {
  document.querySelector('.rec-status').classList.toggle('paused', paused);
  $('rec-label').textContent = paused ? 'Pauza — yozilmayapti' : 'Yozib olinmoqda';
  $('btn-pause').textContent = paused ? '▶ Davom ettirish' : '⏸ Pauza';
}

function togglePause() {
  if (!rec.active || rec.stopping || rec.micLost) return;
  if (!rec.paused) {
    rec.accumulatedMs = elapsedMs();
    rec.paused = true;
    if (rec.recorder.state === 'recording') rec.recorder.pause();
    $('meter-bar').style.width = '0%';
  } else {
    rec.paused = false;
    rec.resumedAt = performance.now();
    if (rec.recorder.state === 'paused') rec.recorder.resume();
    rec.silentSince = 0;
  }
  setPausedUi(rec.paused);
}

async function stopRecording({ auto = false } = {}) {
  if (!rec.active || rec.stopping) return;
  if (!auto && !window.confirm('Suhbatni tugatib, tahlilni boshlaymizmi?')) return;
  rec.stopping = true;
  const durationMs = Math.round(elapsedMs());
  rec.accumulatedMs = durationMs;
  rec.paused = true;
  clearTimeout(rec.rotateTimer);
  clearInterval(rec.tickTimer);
  $('proc-stage').textContent = 'Audio saqlanmoqda…';
  show('proc');

  const recorder = rec.recorder;
  if (recorder.state !== 'inactive') {
    const stopped = new Promise((resolve) =>
      recorder.addEventListener('stop', resolve, { once: true }),
    );
    recorder.stop();
    // Sekin telefonlarda oxirgi parcha bir necha soniya kechikadi — uni yo'qotmaslik uchun kutamiz.
    await Promise.race([stopped, new Promise((r) => setTimeout(r, 15000))]);
  }
  rec.stream.getTracks().forEach((t) => t.stop());
  rec.audioCtx?.close().catch(() => {});
  rec.wakeLock?.release().catch(() => {});
  rec.wakeLock = null;
  const meetingId = rec.meetingId;
  let leftForLater = false;
  const drained = (async () => {
    while (rec.pending > 0) await rec.queue; // hamma parchalar serverga yetishini kutamiz
  })();
  // Internet yo'q bo'lsa — kutib qotib qolmaymiz: audio brauzerda saqlangan, keyin yuboriladi.
  const slow = setTimeout(() => {
    banner(
      'Audio hali serverga yetib bormadi (internet sust yoki yo‘q). Internet qaytishi bilan o‘zi yuboriladi va tahlil boshlanadi.',
      {
        error: true,
        action: {
          label: 'Keyinroq yuborish',
          onClick: () => {
            leftForLater = true;
            rec.active = false;
            banner(
              'Audio shu brauzerda saqlandi. Internet bor paytda saytni qayta oching — u o‘zi yuboriladi, so‘ng «Saqlangan qismni tahlil qilish»ni bosing.',
              { error: true, action: { label: 'Tushunarli', onClick: () => banner(null) } },
            );
            goHome();
          },
        },
      },
    );
  }, 30000);
  await drained;
  clearTimeout(slow);
  rec.active = false;
  if (!leftForLater) banner(rec.rejected ? $('banner').textContent : null, { error: true });
  try {
    await api(`/api/meetings/${meetingId}/finish`, { method: 'POST', json: { durationMs } });
  } catch (err) {
    banner(err.message, { error: true });
  }
  if (!leftForLater || currentId === null) watch(meetingId);
}

document.addEventListener('visibilitychange', () => {
  if (!rec.active || rec.stopping || document.visibilityState !== 'visible') return;
  acquireWakeLock();
  // Orqada turganda brauzer mikrofonni yoki yozuvchini to'xtatgan bo'lsa — darhol tiklaymiz.
  const track = rec.stream?.getAudioTracks()[0];
  const dead = !track || track.readyState === 'ended' || rec.recorder?.state === 'inactive';
  if (dead && !rec.paused && !rec.reconnecting) reconnectMic();
});
window.addEventListener('beforeunload', (e) => {
  if (rec.active) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// ---------------------------------------------------------------- Holatni kuzatish
function renderMeeting(m) {
  if (rec.active) return;
  currentId = m.id;
  if (m.status === 'processing') {
    $('proc-stage').textContent = m.stage || 'Navbatda…';
    show('proc');
  } else if (m.status === 'ready') {
    $('ready-title').textContent = m.title || 'Tahlil tayyor';
    const c = m.counts;
    $('ready-meta').textContent = [
      fmtDuration(m.durationMs),
      c ? `${c.tasks} ta vazifa` : '',
      c && c.p1 ? `${c.p1} tasi shoshilinch` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    $('btn-open').href = `/m/${m.id}/presentation.html`;
    $('lnk-full').href = `/m/${m.id}/presentation.html?full=1`;
    $('btn-kp').onclick = () => openKp(m);
    $('lnk-md').href = `/m/${m.id}/xulosa.md`;
    $('lnk-tr').href = `/m/${m.id}/transcript.txt`;
    show('ready');
  } else if (m.status === 'recording' && m.live) {
    // Yozuv boshqa oyna yoki qurilmada davom etmoqda — «tugatish» taklif qilinmaydi.
    $('fail-title').textContent = 'Bu suhbat hozir yozilmoqda';
    $('fail-text').textContent =
      `Yozuv boshqa oyna yoki qurilmada davom etmoqda (${fmtDuration(m.durationMs)}). U yerda STOP bosilgach, tahlil shu yerda ham ko‘rinadi.`;
    $('btn-retry').hidden = true;
    show('fail');
  } else if (m.status === 'failed' || m.status === 'interrupted' || m.status === 'recording') {
    const interrupted = m.status !== 'failed';
    // Boshqa xodimning uzilgan yozuvini administrator yakunlamaydi — bu egasining qarori.
    const mine = !settings?.serverMode || m.owner === settings?.me?.username;
    $('btn-retry').hidden = interrupted && !mine;
    $('fail-title').textContent = interrupted ? 'Yozuv uzilib qolgan' : 'Tahlil tugallanmadi';
    $('fail-text').textContent = interrupted
      ? `Saqlangan qism: ${fmtDuration(m.durationMs)}. Shu qismni tahlil qilish mumkin.`
      : m.error || 'Noma’lum xato';
    $('btn-retry').textContent = interrupted ? 'Saqlangan qismni tahlil qilish' : 'Qayta urinish';
    $('btn-retry').dataset.mode = interrupted ? 'finish' : 'retry';
    show('fail');
  }
}

function watch(id) {
  clearInterval(pollTimer);
  currentId = id;
  const poll = async () => {
    try {
      const { meeting } = await api(`/api/meetings/${id}`);
      if (currentId !== id) return;
      renderMeeting(meeting);
      if (meeting.status !== 'processing') {
        clearInterval(pollTimer);
        refresh();
      }
    } catch (err) {
      if (err.status === 404) clearInterval(pollTimer);
    }
  };
  poll();
  pollTimer = setInterval(poll, 2000);
}

function goHome() {
  clearInterval(pollTimer);
  currentId = null;
  show('idle');
  refresh();
}

async function refresh() {
  try {
    const state = await api('/api/state');
    settings = state.settings;
    meetings = state.meetings;
  } catch {
    banner('Dastur bilan aloqa yo‘q. Dastur oynasini (qora oyna) qayta ishga tushiring.', {
      error: true,
    });
    return;
  }
  $('btn-logout').hidden = !settings.serverMode;
  const me = settings.me;
  // API kalitlar va server sozlamalari mijozga umuman ko'rinmaydi: ularni biz sozlaymiz.
  $('btn-settings').hidden = !me?.admin;
  $('btn-org').hidden = !me;
  renderQuota();
  renderMe();
  if (settings.serverMode)
    $('rec-note').textContent =
      'Audio har 5 soniyada serverga yuborilmoqda. Bu sahifani yopmang va kompyuterni uxlatmang.';
  $('history-count').textContent = meetings.length ? String(meetings.length) : '';
  renderHistory();
  if (!rec.active && !rec.uploadFailing) {
    if (me && !me.admin && settings.serverMode) {
      // Kalitlar administratorniki — xodimga ular haqida banner ko'rsatilmaydi.
    } else if (settings.demo)
      banner('Sinov rejimi: haqiqiy tahlil o‘rniga namuna ma’lumot ko‘rsatiladi.');
    else if (!settings.hasAnthropic || !settings.hasStt) {
      banner('Tahlil ishlashi uchun API kalitlarini bir marta kiriting.', {
        action: { label: 'Kiritish', onClick: openSettings },
      });
    } else if ($('banner').className === 'banner') banner(null);
  }
}

const STATUS_LABEL = {
  ready: 'Tayyor',
  processing: 'Tahlil qilinmoqda',
  failed: 'Xato',
  interrupted: 'Uzilgan',
  recording: 'Uzilgan',
};

function renderHistory() {
  const list = $('history-list');
  list.textContent = '';
  if (!meetings.length) {
    const d = document.createElement('div');
    d.className = 'empty';
    d.textContent = 'Hali suhbat yozilmagan.';
    list.append(d);
    return;
  }
  for (const m of meetings) {
    if (rec.active && m.id === rec.meetingId) continue;
    const item = document.createElement('div');
    item.className = 'item';
    const title = document.createElement('div');
    title.className = 'item-title';
    title.textContent =
      m.title ||
      (m.source === 'upload' || m.source === 'telegram' ? m.note || 'Yuklangan fayl' : 'Suhbat');
    const tag = document.createElement('span');
    tag.className = `tag ${m.status}`;
    tag.textContent = m.live ? 'Yozilmoqda' : STATUS_LABEL[m.status] || m.status;
    title.append(tag);
    const meta = document.createElement('div');
    meta.className = 'item-meta';
    const who =
      settings?.serverMode && m.owner !== settings.me?.username
        ? ` · ${m.ownerName || m.owner}`
        : '';
    const via = m.source === 'telegram' ? ' · Telegram’dan' : '';
    meta.textContent = `${fmtDate(m.createdAt)}${m.durationMs ? ' · ' + fmtDuration(m.durationMs) : ''}${via}${fmtCost(m.cost, m.askCost)}${who}`;
    const actions = document.createElement('div');
    actions.className = 'item-actions';
    const link = (label, href) => {
      const a = document.createElement('a');
      a.className = 'ghost';
      a.textContent = label;
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener';
      return a;
    };
    const button = (label, onClick) => {
      const b = document.createElement('button');
      b.className = 'ghost';
      b.type = 'button';
      b.textContent = label;
      b.onclick = onClick;
      return b;
    };
    if (m.status === 'ready') {
      actions.append(
        link('Prezentatsiya', `/m/${m.id}/presentation.html`),
        button('KP', () => openKp(m)),
        link('Xulosa', `/m/${m.id}/xulosa.md`),
        link('Transkript', `/m/${m.id}/transcript.txt`),
      );
    } else {
      actions.append(
        button('Ochish', () => {
          showPage('home');
          window.scrollTo({ top: 0, behavior: 'smooth' });
          if (m.status === 'processing') watch(m.id);
          else renderMeeting(m);
        }),
      );
    }
    const manage = m.canManage !== false;
    if (m.status === 'ready' && manage) {
      actions.append(
        button('Qayta tahlil', async () => {
          if (
            !window.confirm(
              'Suhbat Claude orqali qaytadan tahlil qilinadi. Hozirgi prezentatsiya va xulosa yangisi bilan almashadi ' +
                '(eski tahlil nusxasi serverda saqlanadi). Har safar taxminan $0.4 sarflanadi. Davom etilsinmi?',
            )
          )
            return;
          try {
            await api(`/api/meetings/${m.id}/retry`, { method: 'POST' });
            window.scrollTo({ top: 0, behavior: 'smooth' });
            watch(m.id);
          } catch (e) {
            banner(e.message, { error: true });
          }
        }),
      );
    }
    (m.audio || []).forEach((a, i, all) =>
      actions.append(
        link(all.length > 1 ? `Audio ${i + 1}` : 'Audio', `/m/${m.id}/audio/${a.file}`),
      ),
    );
    if (m.status !== 'processing' && !m.live && manage) {
      actions.append(
        button('O‘chirish', async () => {
          if (!window.confirm('Bu suhbat (audio va tahlil) butunlay o‘chirilsinmi?')) return;
          await api(`/api/meetings/${m.id}`, { method: 'DELETE' }).catch((e) =>
            banner(e.message, { error: true }),
          );
          if (currentId === m.id) goHome();
          else refresh();
        }),
      );
    }
    item.append(title, meta, actions);
    list.append(item);
  }
}

const fmtSum = (n) => `${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} so‘m`;
const fmtHours = (min) => {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h} soat${m ? ` ${m} daqiqa` : ''}` : `${m} daqiqa`;
};
const fmtDay = (iso) =>
  new Date(iso).toLocaleDateString('uz-UZ', { day: 'numeric', month: 'long', year: 'numeric' });
const canBuy = () => Boolean(settings?.billing && !settings.me?.admin);

// Limit: nechta suhbat yoki soat qolgani. Bosh sahifada bir qator, yon menyuda karta.
function limitInfo() {
  const me = settings?.me;
  if (!me || me.admin || !me.allowance || me.allowance === 'unlimited') return null;
  const plan = me.plan && settings.billing?.plans.find((p) => p.id === me.plan);
  if (plan) {
    const left = me.minutesLeft || 0;
    return {
      label: `${plan.name} tarifi`,
      value: `${fmtHours(left)} qoldi`,
      share: plan.minutes ? left / plan.minutes : 0,
      sub: `${fmtDay(me.planUntil)} gacha`,
      text: `${plan.name}: ${fmtHours(left)} qoldi, ${fmtDay(me.planUntil)} gacha.`,
      empty: left <= 0,
    };
  }
  if (me.allowance === 'free') {
    const left = Math.max(0, me.quota - (me.used || 0));
    const minutes = me.maxMinutes ? ` Har bir suhbat ${me.maxMinutes} daqiqagacha.` : '';
    return {
      label: 'Sinov',
      value: `${left} / ${me.quota} suhbat qoldi`,
      share: me.quota ? left / me.quota : 0,
      sub: 'Tariflarni ko‘rish',
      text: `Sinov uchun ${left} / ${me.quota} suhbat qoldi.${minutes}`,
      empty: left <= 0,
    };
  }
  if (me.allowance === 'extra') {
    const left = me.minutesLeft || 0;
    return {
      label: 'Qo‘shimcha vaqt',
      value: `${fmtHours(left)} qoldi`,
      share: Math.min(1, left / 60),
      sub: 'Muddatsiz',
      text: `Qo‘shimcha vaqt: ${fmtHours(left)} qoldi.`,
      empty: left <= 0,
    };
  }
  const expired =
    me.planUntil && Date.parse(me.planUntil) < Date.now()
      ? 'Tarif muddati tugadi.'
      : 'Sinov suhbatlari tugadi.';
  let text = expired;
  if (!canBuy() && settings.contact) text += ` Davom ettirish uchun: ${settings.contact}`;
  return { label: 'Limit', value: expired, share: 0, sub: 'Tarif tanlash', text, empty: true };
}

function renderQuota() {
  const info = limitInfo();
  const note = $('quota-note');
  const card = $('limit-card');
  note.replaceChildren();
  if (!info) {
    note.hidden = true;
    card.hidden = true;
    return;
  }
  // Yon menyudagi karta: bosilsa tariflar sahifasi ochiladi.
  card.hidden = false;
  card.classList.toggle('empty', info.empty);
  $('limit-label').textContent = info.label;
  $('limit-value').textContent = info.value;
  $('limit-bar').style.width = `${Math.round(Math.max(0, Math.min(1, info.share)) * 100)}%`;
  $('limit-sub').textContent = canBuy() ? info.sub : '';
  // Bosh sahifada faqat limit oz qolganda yoki tugaganda eslatamiz.
  if (!info.empty && info.share > 0.2) {
    note.hidden = true;
    return;
  }
  note.append(info.text);
  if (canBuy()) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'link';
    btn.textContent = info.empty ? 'Tarif tanlash' : 'Tariflar';
    btn.onclick = openPlans;
    note.append(' ', btn);
  }
  note.hidden = false;
}

// Yon menyu pastidagi foydalanuvchi kartasi.
function renderMe() {
  const me = settings?.me || {};
  const name = me.name || (me.admin ? settings.companyName || 'Administrator' : me.username) || '';
  $('me-name').textContent = name;
  $('me-sub').textContent = me.admin
    ? 'administrator'
    : [me.company, me.role === 'member' ? 'jamoa a’zosi' : ''].filter(Boolean).join(' · ');
  $('me-avatar').textContent = (name.trim()[0] || 't').toUpperCase();
}

// ---------------------------------------------------------------- Tarif va to'lov
const PLAN_POINTS = (p, days) => {
  const f = p.features || {};
  const out = [
    `${fmtHours(p.minutes)} suhbat, ${days} kun`,
    p.seats > 1 ? `${p.seats} kishilik jamoa, umumiy limit` : '1 kishi',
    'Qisqa xulosa (5 slayd) va mijozga KP',
  ];
  if (f.ask) out.push('Suhbatga savol berish: javob yozuvdagi vaqti bilan');
  if (f.analytics) out.push('Jamoa analitikasi: kim qancha, ochiq ishlar');
  if (f.kpBranding) out.push('KP’da «tinglovchi» yozuvi chiqmaydi');
  return out;
};
const payButtons = (providers, title, item, qty, cls) =>
  providers.map((provider) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = cls;
    btn.textContent = provider === 'payme' ? 'Payme' : 'Click';
    btn.setAttribute('aria-label', `${title}: ${btn.textContent} orqali to‘lash`);
    btn.onclick = () => checkout(item, provider, btn, qty);
    return btn;
  });

function renderPlans() {
  const b = settings?.billing;
  const me = settings?.me || {};
  $('plan-err').hidden = true;
  const list = $('plan-list');
  list.replaceChildren();
  if (!b || me.admin) {
    $('plan-status').textContent = 'Tariflar';
    $('plan-usage').hidden = true;
    $('plan-extra-box').hidden = true;
    $('plan-note').textContent = 'Administrator hisobi uchun tarif kerak emas.';
    $('plan-note').hidden = false;
    return;
  }
  const member = me.role === 'member';
  const active = me.plan && b.plans.find((p) => p.id === me.plan);
  const providers = member
    ? []
    : Object.entries(b.providers)
        .filter(([, on]) => on)
        .map(([id]) => id);

  $('plan-status').textContent = active
    ? `${active.name} tarifi`
    : me.allowance === 'free'
      ? 'Sinov davri'
      : 'Tarif tanlang';
  const usage = $('plan-usage');
  if (active) {
    const used = Math.max(0, active.minutes - (me.minutesLeft || 0));
    $('plan-used').textContent =
      `${fmtHours(used)} / ${fmtHours(active.minutes)} · ${fmtDay(me.planUntil)} gacha`;
    $('plan-bar').style.width = `${Math.min(100, Math.round((used / active.minutes) * 100))}%`;
    usage.hidden = false;
  } else if (me.allowance === 'free') {
    const used = Math.min(me.quota, me.used || 0);
    $('plan-used').textContent = `${used} / ${me.quota} suhbat`;
    $('plan-bar').style.width = `${me.quota ? Math.round((used / me.quota) * 100) : 0}%`;
    usage.hidden = false;
  } else usage.hidden = true;

  // Tavsiya: Pro (yoki o'rtadagi tarif), agar hozirgi tarif bo'lmasa.
  const pick = b.plans.find((p) => p.id === 'pro') || b.plans[Math.floor(b.plans.length / 2)];
  list.classList.toggle('four', b.plans.length > 3);
  for (const p of b.plans) {
    const isActive = active?.id === p.id;
    const card = el('article', undefined, `plan${p === pick && !active ? ' pick' : ''}`);
    const head = el('div', undefined, 'plan-head');
    head.append(el('h3', p.name));
    if (isActive) head.append(el('span', 'Hozirgi', 'badge'));
    else if (p === pick && !active) head.append(el('span', 'Tavsiya', 'badge gold'));
    const price = el('p', undefined, 'plan-price');
    price.append(el('b', fmtSum(p.price).replace(' so‘m', '')), el('span', ' so‘m / oy'));
    const ul = el('ul', undefined, 'plan-points');
    for (const t of PLAN_POINTS(p, b.planDays)) ul.append(el('li', t));
    const actions = el('div', undefined, 'plan-pay');
    actions.append(
      ...payButtons(
        providers,
        `${p.name} tarifi`,
        p.id,
        1,
        p === pick && !active ? 'pill primary-light' : 'pill dark',
      ),
    );
    card.append(head, price, ul, actions);
    list.append(card);
  }

  const extra = $('plan-extra-box');
  extra.hidden = false;
  $('plan-extra').textContent =
    `1 soat ${fmtSum(b.extraHourPrice)}. Bir martalik, muddati tugamaydi. Limit tugaganda suhbat to‘xtab qolmasin.`;
  const actions = $('plan-extra-actions');
  actions.replaceChildren();
  for (const qty of [1, 5]) {
    for (const btn of payButtons(providers, `${qty} soat`, 'hour', qty, 'pill outline'))
      actions.append(Object.assign(btn, { textContent: `+${qty} soat · ${btn.textContent}` }));
  }
  const note = $('plan-note');
  if (member) {
    note.textContent = 'Tarifni kompaniya hisobi egasi tanlaydi va to‘laydi.';
    note.hidden = false;
  } else if (!providers.length) {
    note.textContent = `Onlayn to‘lov tez orada yoqiladi.${settings.contact ? ` Tarif ulash uchun: ${settings.contact}` : ''}`;
    note.hidden = false;
  } else note.hidden = true;
}

function openPlans() {
  if (rec.active) return;
  renderPlans();
  showPage('plan');
}

async function checkout(item, provider, btn, qty = 1) {
  btn.disabled = true;
  $('plan-err').hidden = true;
  try {
    const { url } = await api('/api/billing/checkout', {
      method: 'POST',
      json: { item, provider, qty },
    });
    window.location.assign(url);
  } catch (err) {
    $('plan-err').textContent = err.message;
    $('plan-err').hidden = false;
    btn.disabled = false;
  }
}

// To'lov sahifasidan qaytganda: tarif to'lov tizimi tasdiqlagach yoqiladi.
if (new URLSearchParams(window.location.search).has('tolov')) {
  history.replaceState(null, '', window.location.pathname);
  setTimeout(
    () =>
      banner(
        'To‘lov uchun rahmat. To‘lov tizimi tasdiqlashi bilan tarif yoqiladi — bir necha daqiqa ichida.',
      ),
    0,
  );
  setTimeout(() => refresh(), 15000);
}

// ---------------------------------------------------------------- Profil (xodim/mijoz)
function openProfile() {
  const f = $('profile-form');
  const me = settings?.me || {};
  f.name.value = me.name || '';
  f.company.value = me.company || '';
  f.team.value = me.team || '';
  $('profile-err').hidden = true;
  $('profile').showModal();
}

$('profile-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const save = $('profile-save');
  save.disabled = true;
  $('profile-err').hidden = true;
  try {
    await api('/api/me', {
      method: 'POST',
      json: { name: f.name.value, company: f.company.value, team: f.team.value },
    });
    $('profile').close();
    refresh();
  } catch (err) {
    $('profile-err').textContent = err.message;
    $('profile-err').hidden = false;
  } finally {
    save.disabled = false;
  }
});
$('profile-cancel').onclick = () => $('profile').close();

// ---------------------------------------------------------------- Mijozga KP
let kpMeeting = null;
const lines = (v) =>
  String(v || '')
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean);
const pairLines = (v, a, b) =>
  lines(v).map((l) => {
    const [x, ...rest] = l.split(/\s+[—–-]\s+/);
    return { [a]: x.trim(), [b]: rest.join(' — ').trim() };
  });
const kpError = (msg) => {
  $('kp-err').textContent = msg || '';
  $('kp-err').hidden = !msg;
};

function fillKp(kp) {
  const f = $('kp-form');
  for (const k of ['title', 'client', 'company', 'intro', 'terms', 'contact'])
    f[k].value = kp[k] || '';
  for (const k of ['needs', 'offer', 'nextSteps']) f[k].value = (kp[k] || []).join('\n');
  f.timeline.value = (kp.timeline || [])
    .map((t) => [t.phase, t.timeframe].filter(Boolean).join(' — '))
    .join('\n');
  renderPriceRows(kp.price || []);
  // Narx suhbatda aytilgan bo'lsa tahlildan olinadi; aytilmagan bo'lsa kompaniya o'zi yozadi.
  $('kp-price-note').textContent = (kp.price || []).length
    ? 'Suhbatdan olindi, kerak bo‘lsa o‘zgartiring'
    : 'Suhbatda narx aytilmagan. Shu yerga o‘zingiz yozing, KP va PDF shu narx bilan chiqadi.';
  $('kp-price-note').classList.toggle('empty', !(kp.price || []).length);
}

// Narx qatorlari: «Xizmat» va «Summa». Kamida bitta bo'sh qator turadi.
function priceRow(label = '', value = '') {
  const row = el('div', undefined, 'price-row');
  const name = el('input');
  name.type = 'text';
  name.maxLength = 120;
  name.placeholder = 'Xizmat yoki bosqich';
  name.value = label;
  name.setAttribute('aria-label', 'Narx: nomi');
  const sum = el('input');
  sum.type = 'text';
  sum.maxLength = 80;
  sum.placeholder = 'Summa, masalan 12 000 000 so‘m';
  sum.value = value;
  sum.setAttribute('aria-label', 'Narx: summa');
  const del = el('button', '×', 'price-del');
  del.type = 'button';
  del.setAttribute('aria-label', 'Qatorni o‘chirish');
  del.onclick = () => {
    row.remove();
    if (!$('kp-price-rows').children.length) $('kp-price-rows').append(priceRow());
  };
  row.append(name, sum, del);
  return row;
}
function renderPriceRows(items) {
  const box = $('kp-price-rows');
  box.replaceChildren(...items.map((p) => priceRow(p.label, p.value)));
  if (!items.length) box.append(priceRow());
}
function readPriceRows() {
  return [...$('kp-price-rows').querySelectorAll('.price-row')]
    .map((r) => {
      const [label, value] = r.querySelectorAll('input');
      return { label: label.value.trim(), value: value.value.trim() };
    })
    .filter((p) => p.label || p.value);
}
$('kp-price-add').onclick = () => {
  const row = priceRow();
  $('kp-price-rows').append(row);
  row.querySelector('input').focus();
};
// KP narxsiz ketmasin: ko'rish yoki havola yaratishdan oldin bir marta so'raymiz.
const priceMissingOk = () =>
  readPriceRows().some((p) => p.value) ||
  window.confirm('KP’da narx yozilmagan. Narxsiz davom etilsinmi?');

function readKp() {
  const f = $('kp-form');
  return {
    title: f.title.value,
    client: f.client.value,
    company: f.company.value,
    intro: f.intro.value,
    needs: lines(f.needs.value),
    offer: lines(f.offer.value),
    timeline: pairLines(f.timeline.value, 'phase', 'timeframe'),
    price: readPriceRows(),
    terms: f.terms.value,
    nextSteps: lines(f.nextSteps.value),
    contact: f.contact.value,
  };
}

function showShare(path) {
  $('kp-share').hidden = !path;
  $('kp-link').value = path ? `${location.origin}${path}` : '';
  $('kp-share-btn').textContent = path ? 'Havola tayyor' : 'Havola yaratish';
}

async function openKp(m) {
  kpMeeting = m;
  kpError('');
  showShare(null);
  const manage = m.canManage !== false;
  for (const id of ['kp-save', 'kp-reset', 'kp-share-btn']) $(id).hidden = !manage;
  try {
    const { kp, shared } = await api(`/api/meetings/${m.id}/kp`);
    fillKp(kp);
    // Havola bor bo'lsa — uni qayta yaratish (manzilini olish) xavfsiz: token o'zgarmaydi.
    if (shared && manage) {
      const r = await api(`/api/meetings/${m.id}/share`, { method: 'POST' });
      showShare(r.path);
    }
    $('kp').showModal();
  } catch (e) {
    banner(e.message, { error: true });
  }
}

async function saveKp() {
  await api(`/api/meetings/${kpMeeting.id}/kp`, { method: 'PUT', json: readKp() });
}

$('kp-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  kpError('');
  $('kp-save').disabled = true;
  try {
    await saveKp();
    banner('KP saqlandi.');
  } catch (err) {
    kpError(err.message);
  } finally {
    $('kp-save').disabled = false;
  }
});
$('kp-close').onclick = () => $('kp').close();
$('kp-preview').onclick = async () => {
  if (kpMeeting.canManage !== false && !priceMissingOk()) return;
  // Avval saqlab olinadi — ko'rish oynasi oxirgi tahrirni ko'rsatsin.
  const w = window.open('', '_blank');
  try {
    if (kpMeeting.canManage !== false) await saveKp();
    if (w) w.location = `/m/${kpMeeting.id}/kp.html`;
  } catch (err) {
    w?.close();
    kpError(err.message);
  }
};
$('kp-reset').onclick = async () => {
  if (!window.confirm('Tahrirlar o‘chib, KP suhbat tahlilidan qaytadan tayyorlansinmi?')) return;
  try {
    const { kp } = await api(`/api/meetings/${kpMeeting.id}/kp`, { method: 'DELETE' });
    fillKp(kp);
  } catch (err) {
    kpError(err.message);
  }
};
$('kp-share-btn').onclick = async () => {
  kpError('');
  if (!priceMissingOk()) return;
  try {
    await saveKp();
    const { path } = await api(`/api/meetings/${kpMeeting.id}/share`, { method: 'POST' });
    showShare(path);
  } catch (err) {
    kpError(err.message);
  }
};
$('kp-copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('kp-link').value);
    $('kp-copy').textContent = 'Nusxalandi';
    setTimeout(() => ($('kp-copy').textContent = 'Nusxalash'), 1500);
  } catch {
    $('kp-link').select();
  }
};
$('kp-unshare').onclick = async () => {
  if (!window.confirm('Havola o‘chirilsinmi? Mijoz uni endi ocha olmaydi.')) return;
  try {
    await api(`/api/meetings/${kpMeeting.id}/share`, { method: 'DELETE' });
    showShare(null);
  } catch (err) {
    kpError(err.message);
  }
};

// ---------------------------------------------------------------- Kompaniya
const orgError = (msg) => {
  $('org-err').textContent = msg || '';
  $('org-err').hidden = !msg;
};
const el = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

async function openOrg() {
  orgError('');
  const me = settings?.me || {};
  const owner = me.admin || me.role !== 'member';
  try {
    const data = await api('/api/org');
    $('org-title').textContent =
      data.org?.name || me.company || settings?.companyName || 'Kompaniya';
    const seats = me.features?.seats;
    const plan = me.plan && settings?.billing?.plans.find((p) => p.id === me.plan);
    $('org-plan').textContent = plan ? `${plan.name} tarifi` : 'Sinov';
    $('org-plan').hidden = me.admin;
    $('org-seats').textContent = data.org ? `${data.org.members} / ${seats} o‘rin` : '';
    renderOrgLimit(plan, data.members || []);
    // Bo'limlar
    const chosen = new Set(data.settings.sections || data.defaultSections);
    const box = $('org-sections');
    box.replaceChildren();
    for (const s of data.sections) {
      const label = el('label');
      const input = el('input');
      input.type = 'checkbox';
      input.value = s.key;
      input.checked = chosen.has(s.key);
      input.disabled = !owner;
      label.append(input, document.createTextNode(s.label));
      box.append(label);
    }
    $('org-contact').value = data.settings.kpContact || '';
    $('org-contact').disabled = !owner;
    $('org-share').checked = Boolean(data.settings.shareMeetings);
    $('org-share').disabled = !owner;
    $('org-share-row').hidden = !data.org;
    $('org-save').hidden = !owner;
    $('org-settings').hidden = !owner;
    $('org-members-box').hidden = !(data.org && owner);
    if (data.org && owner) renderMembers(data.members);
    loadAnalytics();
    showPage('org');
  } catch (e) {
    banner(e.message, { error: true });
  }
}

// Katta limit kartasi: qancha qoldi va kim qancha ishlatdi (umumiy limit).
const MEMBER_TONES = ['#FF7A8C', '#D9B47C', '#F7F2EA', '#C8203C', '#9B1B30'];
function renderOrgLimit(plan, members) {
  const me = settings?.me || {};
  const info = limitInfo();
  const left = $('org-left');
  const stack = $('org-stack');
  const legend = $('org-legend');
  stack.replaceChildren();
  legend.replaceChildren();
  $('org-buy').hidden = !canBuy();
  if (!info) {
    left.textContent = 'Cheklovsiz';
    $('org-left-sub').textContent = me.admin ? 'Administrator hisobi' : '';
    stack.hidden = true;
    return;
  }
  left.textContent = info.value.replace(' qoldi', '');
  $('org-left-sub').textContent =
    `qoldi · ${info.label}${plan ? `, ${fmtDay(me.planUntil)} gacha` : ''}`;
  const total = plan?.minutes || 0;
  const used = members.filter((u) => u.minutesUsed > 0);
  stack.hidden = !(total && used.length);
  used.forEach((u, i) => {
    const tone = MEMBER_TONES[i % MEMBER_TONES.length];
    const part = el('i');
    part.style.width = `${Math.min(100, (u.minutesUsed / total) * 100)}%`;
    part.style.background = tone;
    stack.append(part);
    const li = el('li');
    const dot = el('span', undefined, 'dot');
    dot.style.background = tone;
    li.append(dot, document.createTextNode(`${u.name || u.username}: ${fmtHours(u.minutesUsed)}`));
    legend.append(li);
  });
}

function renderMembers(members) {
  const list = $('org-members');
  list.replaceChildren();
  for (const u of members) {
    const row = el('div', undefined, 'user-row');
    const mins = u.minutesUsed ? ` · ${fmtHours(u.minutesUsed)}` : '';
    row.append(
      el(
        'span',
        `${u.name || u.username} (${u.username})${u.role === 'owner' ? ' · egasi' : ''}${mins}`,
      ),
    );
    if (u.role === 'member') {
      const del = el('button', 'O‘chirish', 'ghost');
      del.type = 'button';
      del.onclick = async () => {
        if (!window.confirm(`${u.username} o‘chirilsinmi? Uning suhbatlari kompaniyada qoladi.`))
          return;
        orgError('');
        try {
          await api(`/api/org/members/${encodeURIComponent(u.username)}`, { method: 'DELETE' });
          const { members: next } = await api('/api/org/members');
          renderMembers(next);
          refresh();
        } catch (e) {
          orgError(e.message);
        }
      };
      row.append(del);
    }
    list.append(row);
  }
}

$('member-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  orgError('');
  try {
    await api('/api/org/members', {
      method: 'POST',
      json: { username: f.username.value, name: f.name.value, password: f.password.value },
    });
    f.reset();
    const { members } = await api('/api/org/members');
    renderMembers(members);
    refresh();
  } catch (err) {
    orgError(err.message);
  }
});

$('org-save').onclick = async () => {
  orgError('');
  const sections = [...$('org-sections').querySelectorAll('input:checked')].map((i) => i.value);
  try {
    await api('/api/org', {
      method: 'POST',
      json: {
        sections,
        kpContact: $('org-contact').value,
        ...($('org-share-row').hidden ? {} : { shareMeetings: $('org-share').checked }),
      },
    });
    banner('Kompaniya sozlamalari saqlandi.');
    refresh();
  } catch (e) {
    orgError(e.message);
  }
};
$('btn-org').onclick = openOrg;

async function loadAnalytics() {
  const box = $('org-analytics');
  box.replaceChildren(el('p', 'Yuklanmoqda…', 'muted'));
  let a;
  try {
    ({ analytics: a } = await api('/api/org/analytics'));
  } catch (e) {
    box.replaceChildren(
      el(
        'p',
        e.status === 402 ? 'Kompaniya analitikasi Pro va Jamoa tariflarida bor.' : e.message,
        'muted',
      ),
    );
    return;
  }
  const kpi = (value, label) => {
    const d = el('div', undefined, 'kpi');
    d.append(el('b', String(value)), el('span', label));
    return d;
  };
  const kpis = el('div', undefined, 'kpis');
  kpis.append(
    kpi(a.totals.meetings, 'suhbat jami'),
    kpi(fmtHours(a.totals.minutes), 'jami vaqt'),
    kpi(a.totals.monthMeetings, 'shu oy suhbat'),
    kpi(a.totals.clients, 'mijoz'),
  );
  const parts = [kpis];
  const max = Math.max(1, ...a.byMonth.map((x) => x.minutes));
  const bars = el('div', undefined, 'bars');
  for (const x of a.byMonth) {
    const row = el('div', undefined, 'bar');
    const i = el('i');
    i.style.width = `${Math.round((x.minutes / max) * 100)}%`;
    const wrap = el('div');
    wrap.append(i);
    row.append(el('span', x.month), wrap, el('span', `${x.meetings} · ${fmtHours(x.minutes)}`));
    bars.append(row);
  }
  parts.push(el('h5', 'Oylar bo‘yicha'), bars);
  const list = (title, items, fmt) => {
    if (!items.length) return;
    const ul = el('ul');
    for (const it of items) ul.append(el('li', fmt(it)));
    parts.push(el('h5', title), ul);
  };
  list(
    'Kim qancha suhbat qildi',
    a.byMember,
    (x) => `${x.name}: ${x.meetings} ta, ${fmtHours(x.minutes)}`,
  );
  list('Ko‘p uchrashilgan mijozlar', a.topClients, (x) => `${x.client}: ${x.meetings} ta`);
  list(
    'Muhim ochiq ishlar',
    a.openTasks,
    (x) =>
      `${x.priority} · ${x.title} — ${x.owner || 'belgilanmagan'}${x.deadline ? `, ${x.deadline}` : ''} (${x.meeting})`,
  );
  list('Kelishilgan narsalar', a.decisions, (x) => `${x.decision} (${x.meeting})`);
  list('Jiddiy risklar', a.risks, (x) => `${x.risk} (${x.meeting})`);
  if (!a.totals.meetings) parts.push(el('p', 'Hali tayyor suhbat yo‘q.', 'muted'));
  box.replaceChildren(...parts);
}

// ---------------------------------------------------------------- Sozlamalar
function openSettings() {
  if (settings?.serverMode && settings?.me && !settings.me.admin) return openProfile();
  const f = $('settings-form');
  f.elevenlabsApiKey.value = '';
  f.voicelabApiKey.value = '';
  f.anthropicApiKey.value = '';
  f.sttProvider.value = settings?.sttProvider || '';
  f.voicelabApiKey.placeholder = settings?.hasVoicelab
    ? 'Saqlangan ✓ (o‘zgartirish uchun yangisini kiriting)'
    : 'vlk_…';
  f.elevenlabsApiKey.placeholder = settings?.hasElevenlabs
    ? 'Saqlangan ✓ (o‘zgartirish uchun yangisini kiriting)'
    : 'sk_…';
  f.anthropicApiKey.placeholder = settings?.hasAnthropic
    ? 'Saqlangan ✓ (o‘zgartirish uchun yangisini kiriting)'
    : 'sk-ant-…';
  f.companyName.value = settings?.companyName || '';
  f.teamMembers.value = settings?.teamMembers || '';
  f.language.value = settings?.language || 'uzb';
  $('check-result').hidden = true;
  if (settings?.serverMode)
    $('keys-hint').textContent =
      'Kalitlar serverda saqlanadi va brauzerga hech qachon qaytarilmaydi. Bir marta kiritiladi.';
  $('settings-save').textContent = 'Saqlash va tekshirish';
  $('data-dir').textContent = settings
    ? `Yozuvlar va tahlillar shu papkada saqlanadi: ${settings.dataDir}`
    : '';
  $('users-box').hidden = !(settings?.serverMode && settings?.me?.admin);
  if (!$('users-box').hidden) loadUsers();
  $('settings').showModal();
}

// ---------------------------------------------------------------- Xodimlar (administrator)
function usersError(msg) {
  $('users-err').textContent = msg || '';
  $('users-err').hidden = !msg;
}

async function loadUsers() {
  try {
    const { users } = await api('/api/users');
    const list = $('users-list');
    list.replaceChildren();
    if (!users.length) {
      const empty = document.createElement('p');
      empty.className = 'hint left';
      empty.textContent = 'Hozircha xodim yo‘q.';
      list.append(empty);
    }
    for (const u of users) {
      const row = document.createElement('div');
      row.className = 'user-row';
      const label = document.createElement('span');
      const who = u.name ? `${u.name} (${u.username})` : u.username;
      const org = u.company ? ` · ${u.company}` : '';
      const usage = Number.isInteger(u.quota) ? ` · ${u.used || 0}/${u.quota} suhbat` : '';
      const planOn = u.plan && u.planUntil && Date.parse(u.planUntil) > Date.now();
      const plan = planOn ? ` · ${u.plan} ${fmtDay(u.planUntil)} gacha` : '';
      label.textContent = `${who}${org}${usage}${plan}`;
      const grant = document.createElement('button');
      grant.type = 'button';
      grant.className = 'ghost';
      grant.textContent = 'Tarif';
      grant.hidden = !settings?.billing;
      grant.onclick = async () => {
        const ids = (settings.billing?.plans || []).map((p) => p.id).join(', ');
        const answer = window.prompt(
          `${u.username} uchun qaysi tarif yoqilsin (${ids}) yoki «hour 3» — 3 soat qo‘shimcha? To‘lovni o‘zingiz qabul qilgan bo‘lsangiz ishlating.`,
        );
        if (!answer) return;
        const [item, qty] = answer.trim().toLowerCase().split(/\s+/);
        usersError('');
        try {
          await api(`/api/users/${encodeURIComponent(u.username)}/plan`, {
            method: 'POST',
            json: { item, qty: Number(qty) || 1 },
          });
          loadUsers();
        } catch (e) {
          usersError(e.message);
        }
      };
      const limit = document.createElement('button');
      limit.type = 'button';
      limit.className = 'ghost';
      limit.textContent = 'Limit';
      limit.onclick = async () => {
        const answer = window.prompt(
          `${u.username} nechta suhbat yozishi mumkin? (Hozir ishlatgan: ${u.used || 0}.) Cheklovsiz qilish uchun bo‘sh qoldiring.`,
          Number.isInteger(u.quota) ? String(u.quota) : '',
        );
        if (answer === null) return;
        usersError('');
        try {
          await api(`/api/users/${encodeURIComponent(u.username)}/quota`, {
            method: 'POST',
            json: { quota: answer.trim() === '' ? null : Number(answer) },
          });
          loadUsers();
        } catch (e) {
          usersError(e.message);
        }
      };
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'ghost';
      reset.textContent = 'Yangi parol';
      reset.onclick = async () => {
        const password = window.prompt(`${u.username} uchun yangi parol (kamida 8 belgi):`);
        if (!password) return;
        usersError('');
        try {
          await api(`/api/users/${encodeURIComponent(u.username)}/password`, {
            method: 'POST',
            json: { password },
          });
          banner(`${u.username} paroli almashtirildi. U qayta kirishi kerak.`);
        } catch (e) {
          usersError(e.message);
        }
      };
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ghost';
      remove.textContent = 'O‘chirish';
      remove.onclick = async () => {
        if (
          !window.confirm(
            `${u.username} o‘chirilsinmi? U tizimga kira olmaydi. Uning suhbatlari saqlanib qoladi va faqat sizga ko‘rinadi.`,
          )
        )
          return;
        usersError('');
        try {
          await api(`/api/users/${encodeURIComponent(u.username)}`, { method: 'DELETE' });
          loadUsers();
        } catch (e) {
          usersError(e.message);
        }
      };
      row.append(label, limit, grant, reset, remove);
      list.append(row);
    }
  } catch (e) {
    usersError(e.message);
  }
}

$('user-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  usersError('');
  try {
    await api('/api/users', {
      method: 'POST',
      json: { username: f.username.value, name: f.name.value, password: f.password.value },
    });
    f.reset();
    loadUsers();
  } catch (err) {
    usersError(err.message);
  }
});

function setCheck(id, label, result) {
  const el = $(id);
  el.className = result ? (result.ok ? 'ok' : 'bad') : 'wait';
  el.textContent = result
    ? `${result.ok ? '✓' : '✕'} ${label}: ${result.message}`
    : `… ${label}: tekshirilmoqda`;
}

$('settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const save = $('settings-save');
  save.disabled = true;
  try {
    await api('/api/settings', {
      method: 'POST',
      json: {
        elevenlabsApiKey: f.elevenlabsApiKey.value,
        voicelabApiKey: f.voicelabApiKey.value,
        sttProvider: f.sttProvider.value,
        anthropicApiKey: f.anthropicApiKey.value,
        companyName: f.companyName.value,
        teamMembers: f.teamMembers.value,
        language: f.language.value,
      },
    });
    f.elevenlabsApiKey.value = '';
    f.voicelabApiKey.value = '';
    f.anthropicApiKey.value = '';
    await refresh();
    // Kalitlar haqiqatan ishlashini shu yerning o'zida ko'rsatamiz.
    $('check-result').hidden = false;
    setCheck('check-eleven', 'Transkripsiya', null);
    setCheck('check-claude', 'Claude (tahlil)', null);
    const result = await api('/api/check', { method: 'POST' });
    setCheck(
      'check-eleven',
      `${result.stt.provider || 'Transkripsiya'} (transkripsiya)`,
      result.stt,
    );
    setCheck('check-claude', 'Claude (tahlil)', result.anthropic);
    if (result.stt.ok && result.anthropic.ok) {
      save.textContent = 'Hammasi tayyor ✓';
      setTimeout(() => $('settings').close(), 1500);
    }
  } catch (err) {
    $('check-result').hidden = false;
    setCheck('check-eleven', 'Xato', { ok: false, message: err.message });
    $('check-claude').textContent = '';
  } finally {
    save.disabled = false;
  }
});
$('settings-cancel').onclick = () => $('settings').close();

// ---------------------------------------------------------------- Fayl yuklash
function audioDurationMs(file) {
  return new Promise((resolve) => {
    const a = new Audio();
    const done = (ms) => {
      URL.revokeObjectURL(a.src);
      resolve(ms);
    };
    a.preload = 'metadata';
    a.onloadedmetadata = () =>
      done(Number.isFinite(a.duration) ? Math.round(a.duration * 1000) : 0);
    a.onerror = () => done(0);
    setTimeout(() => done(0), 5000);
    a.src = URL.createObjectURL(file);
  });
}

$('file-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file || rec.active) return;
  $('proc-stage').textContent = 'Fayl yuklanmoqda…';
  show('proc');
  try {
    const durationMs = await audioDurationMs(file);
    const { meeting } = await api(
      `/api/upload?name=${encodeURIComponent(file.name)}&durationMs=${durationMs}`,
      {
        method: 'POST',
        body: file,
        headers: { 'Content-Type': 'application/octet-stream' },
      },
    );
    watch(meeting.id);
  } catch (err) {
    show('idle');
    banner(err.message, { error: true });
  }
});

// ---------------------------------------------------------------- Tugmalar
$('btn-start').onclick = startRecording;
$('btn-stop').onclick = stopRecording;
$('btn-pause').onclick = togglePause;
$('btn-new').onclick = goHome;
$('btn-new2').onclick = goHome;
$('btn-settings').onclick = openSettings;
$('btn-logout').onclick = async () => {
  if (rec.active) return;
  await fetch('/api/logout', { method: 'POST' }).catch(() => {});
  location.reload();
};
$('nav-home').onclick = () => {
  showPage('home');
  refresh();
};
$('limit-card').onclick = openPlans;
$('org-buy').onclick = openPlans;
$('btn-profile').onclick = openProfile;
$('btn-retry').onclick = async () => {
  const id = currentId;
  if (!id) return;
  const mode = $('btn-retry').dataset.mode === 'finish' ? 'finish' : 'retry';
  if (mode === 'finish' && !(await flushLeftovers())) return; // audio hali to'liq yetib kelmagan
  try {
    await api(`/api/meetings/${id}/${mode}`, { method: 'POST', json: {} });
    watch(id);
  } catch (err) {
    banner(err.message, { error: true });
  }
};

// Sahifa ochilganda: avval oldingi yozuvdan qolgan audio yuboriladi, keyin holat ko'rsatiladi.
// Avval holat (kim kirgan, qaysi yozuv hozir jonli), keyin qolgan audio, keyin yangilangan holat.
await refresh();
if (await flushLeftovers()) await refresh();
const own = (m) => !settings?.serverMode || m.owner === settings?.me?.username;
const inFlight = meetings.find((m) => m.status === 'processing' && own(m));
const cutOff = meetings.find(
  (m) => (m.status === 'recording' || m.status === 'interrupted') && !m.live && own(m),
);
if (inFlight) watch(inFlight.id);
else if (cutOff) renderMeeting(cutOff);
else show('idle');

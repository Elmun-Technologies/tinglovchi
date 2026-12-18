// Vaqt belgisi va audio: tahlildagi «06:12» kabi belgini yozuvning aniq joyiga bog'lash.
// Suhbat bir nechta audio qismdan iborat bo'lishi mumkin (har biri o'z boshlanish vaqti bilan):
// global soniyani shu qism va undagi siljishga aylantiramiz.

/** "06:12", "1:06:12", "00:06:12" → soniya; tushunarsiz bo'lsa null. */
export function parseClock(text) {
  const m = String(text ?? '')
    .trim()
    .match(/^(?:(\d{1,2}):)?(\d{1,3}):(\d{2})$/);
  if (!m) return null;
  const [h, mm, ss] = [Number(m[1] || 0), Number(m[2]), Number(m[3])];
  if (ss > 59 || (m[1] !== undefined && mm > 59)) return null;
  return h * 3600 + mm * 60 + ss;
}

/** Soniya → "6:12" yoki "1:06:12" (o'qish uchun qisqa). */
export function clockLabel(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Eshitish mumkin bo'lgan qismlar, vaqt bo'yicha tartibda. */
export function playableSegments(meeting) {
  return [...(meeting?.segments || [])]
    .filter((s) => s.file && s.bytes !== 0)
    .sort((a, b) => (a.startMs || 0) - (b.startMs || 0) || a.index - b.index)
    .map((s) => ({
      index: s.index,
      file: s.file,
      startMs: s.startMs || 0,
      durationMs: s.durationMs || null,
    }));
}

/**
 * Global soniya qaysi qismga to'g'ri keladi. Qism davomiyligi noma'lum bo'lsa — keyingisi
 * boshlanguncha shu qism deb olinadi. Ikki qism orasidagi bo'shliqqa tushsa — keyingi qism boshi.
 */
export function locate(segments, sec) {
  if (!segments.length || !Number.isFinite(sec)) return null;
  const ms = Math.max(0, sec * 1000);
  let pick = segments[0];
  for (const s of segments) if (s.startMs <= ms) pick = s;
  const end = pick.durationMs ? pick.startMs + pick.durationMs : Infinity;
  if (ms >= end) {
    const next = segments.find((s) => s.startMs >= end);
    if (next) return { segment: next, offset: 0 };
    return { segment: pick, offset: Math.max(0, (pick.durationMs || 0) / 1000 - 1) };
  }
  return { segment: pick, offset: Math.max(0, (ms - pick.startMs) / 1000) };
}

/** HTTP Range sarlavhasi → {start, end} (bitta oraliq) yoki null; noto'g'ri bo'lsa 'invalid'. */
export function parseRange(header, size) {
  if (!header) return null;
  const m = String(header).match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return 'invalid';
  let start;
  let end;
  if (!m[1]) {
    const n = Number(m[2]);
    if (!n) return 'invalid';
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  if (start >= size || start > end) return 'invalid';
  return { start, end };
}

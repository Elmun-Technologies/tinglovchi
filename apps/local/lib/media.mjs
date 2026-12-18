// Audio faylning haqiqiy davomiyligi (ffprobe orqali). Mijoz aytgan davomiylikka ishonib bo'lmaydi:
// bepul limit va daqiqa hisobi shu o'lchovga tayanadi. ffprobe topilmasa — null (chaqiruvchi hal qiladi).
import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';

const FFPROBE = process.env.SUHBAT_FFPROBE || 'ffprobe';
const FFMPEG = process.env.SUHBAT_FFMPEG || 'ffmpeg';

function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') }),
    );
  });
}

/** Davomiylik, millisekundda, yoki null (ffprobe yo'q yoki fayl o'qilmadi). */
export async function probeDurationMs(file, { timeoutMs = 60_000 } = {}) {
  const probe = await run(
    FFPROBE,
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file],
    timeoutMs,
  );
  if (probe.err?.code === 'ENOENT') return null;
  const sec = Number.parseFloat(probe.stdout.trim());
  if (Number.isFinite(sec) && sec > 0) return Math.round(sec * 1000);
  // Brauzer yozgan webm faylda sarlavhada davomiylik bo'lmaydi — faylni oxirigacha o'qib aniqlaymiz.
  const full = await run(
    FFMPEG,
    ['-v', 'info', '-nostdin', '-i', file, '-f', 'null', '-'],
    timeoutMs * 5,
  );
  if (full.err?.code === 'ENOENT') return null;
  const times = [...full.stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
  if (!times.length) return null;
  const [, h, m, s] = times.at(-1);
  const ms = Math.round((Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000);
  return ms > 0 ? ms : null;
}

/**
 * Brauzer yozgan webm/ogg faylda «cues» (izlash jadvali) va davomiylik bo'lmaydi — pleyer uni
 * o'rtasidan ocha olmaydi. Qayta kodlamasdan (-c copy) konteynerni qayta yozamiz: tez va sifat
 * yo'qolmaydi. Muvaffaqiyatli bo'lsa true; ffmpeg yo'q yoki xato bo'lsa false (asl fayl beriladi).
 */
export async function remuxSeekable(src, dst, { timeoutMs = 120_000 } = {}) {
  const tmp = `${dst}.${process.pid}.tmp`;
  const fmt = /\.ogg$/i.test(dst) ? 'ogg' : 'webm';
  const r = await run(
    FFMPEG,
    ['-v', 'error', '-nostdin', '-y', '-i', src, '-map', '0:a', '-c', 'copy', '-f', fmt, tmp],
    timeoutMs,
  );
  if (r.err) {
    await fsp.rm(tmp, { force: true });
    return false;
  }
  await fsp.rename(tmp, dst);
  return true;
}

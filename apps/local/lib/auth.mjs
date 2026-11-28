// Server rejimi (masalan, Hetzner) uchun parol bilan kirish.
// Lokal rejimda (shu kompyuterda) parol kerak emas — server faqat 127.0.0.1 da tinglaydi.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const COOKIE = 'suhbat_session';
const SESSION_DAYS = 30;
const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60 * 1000;

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest();

/** Sessiya imzosi uchun maxfiy kalit: muhitdan yoki ma'lumotlar papkasida bir marta yaratiladi. */
function loadSecret(dataDir) {
  if (process.env.SUHBAT_SESSION_SECRET) return process.env.SUHBAT_SESSION_SECRET;
  const file = path.join(dataDir, '.session-secret');
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    const secret = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(file, secret, { mode: 0o600 });
    return secret;
  }
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export function createAuth({ password, adminUser = 'admin', users, dataDir, secure, trustProxy }) {
  // Parol o'zgarsa, eski sessiyalar avtomatik bekor bo'ladi.
  const key = crypto.createHmac('sha256', loadSecret(dataDir)).update(sha256(password)).digest();
  const sign = (payload) => crypto.createHmac('sha256', key).update(payload).digest('base64url');
  const attempts = new Map(); // ip -> { count, since }

  const clientIp = (req) => {
    if (trustProxy) {
      const fwd = String(req.headers['x-forwarded-for'] || '')
        .split(',')[0]
        .trim();
      if (fwd) return fwd;
    }
    return req.socket.remoteAddress || 'unknown';
  };

  const ADMIN = { username: adminUser, name: '', admin: true };
  const cookieFor = (value) =>
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`;
  const safeEqual = (a, b) => {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };

  return {
    /** Sessiya cookie'sidan foydalanuvchini aniqlaydi: {username, name, admin} yoki null. */
    identify(req) {
      const raw = parseCookies(req.headers.cookie)[COOKIE];
      if (!raw) return null;
      const dot = raw.lastIndexOf('.');
      if (dot < 0) return null;
      const head = raw.slice(0, dot);
      const sig = raw.slice(dot + 1);
      const colon = head.indexOf(':');
      // Eski ko'rinish (faqat muddat) — umumiy parol bilan kirgan administrator
      const username = colon < 0 ? adminUser : head.slice(0, colon);
      const expires = colon < 0 ? head : head.slice(colon + 1);
      if (!expires || !sig || Number(expires) < Date.now()) return null;
      if (username === adminUser) {
        const payload = colon < 0 ? expires : `${username}:${expires}:admin`;
        return safeEqual(sign(payload), sig) ? ADMIN : null;
      }
      const fp = users.fingerprint(username);
      if (!fp || !safeEqual(sign(`${username}:${expires}:${fp}`), sig)) return null;
      const u = users.get(username);
      return u ? { username: u.username, name: u.name, admin: false } : null;
    },

    isAuthenticated(req) {
      return Boolean(this.identify(req));
    },

    /** Login va parolni tekshiradi (login bo'sh bo'lsa — administrator). Ko'p noto'g'ri urinishda bloklaydi. */
    async login(req, username, given) {
      const ip = clientIp(req);
      const now = Date.now();
      const rec = attempts.get(ip);
      if (rec && now - rec.since < WINDOW_MS && rec.count >= MAX_ATTEMPTS) {
        return {
          ok: false,
          status: 429,
          error: 'Juda ko‘p urinish. 15 daqiqadan so‘ng qayta urining.',
        };
      }
      const login = String(username || '')
        .trim()
        .toLowerCase();
      let user = null;
      if (!login || login === adminUser) {
        if (crypto.timingSafeEqual(sha256(given), sha256(password))) user = ADMIN;
      } else {
        const found = await users.verify(login, given);
        if (found) user = { username: found.username, name: found.name, admin: false };
      }
      if (!user) {
        const fresh = !rec || now - rec.since >= WINDOW_MS;
        attempts.set(ip, { count: fresh ? 1 : rec.count + 1, since: fresh ? now : rec.since });
        return { ok: false, status: 401, error: 'Login yoki parol noto‘g‘ri' };
      }
      attempts.delete(ip);
      const expires = String(now + SESSION_DAYS * 86400_000);
      const fp = user.admin ? 'admin' : users.fingerprint(user.username);
      const cookie = cookieFor(
        `${user.username}:${expires}.${sign(`${user.username}:${expires}:${fp}`)}`,
      );
      return { ok: true, cookie, user };
    },

    logoutCookie() {
      return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
    },
  };
}

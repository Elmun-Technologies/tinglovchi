// Xodimlar hisoblari (server rejimi). Parollar scrypt bilan xeshlanadi; fayl 0600.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;
export const MIN_PASSWORD = 8;

export class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const hashPassword = async (password, salt) => (await scrypt(password, salt, 64)).toString('hex');

export function createUsers({ dataDir, reserved = [] }) {
  const file = path.join(dataDir, 'foydalanuvchilar.json');
  let users = [];
  try {
    users = JSON.parse(fs.readFileSync(file, 'utf8')).users || [];
  } catch {
    users = [];
  }
  const taken = new Set(reserved.map((r) => r.toLowerCase()));
  const claiming = new Set(); // ro'yxatdan o'tayotgan (xeshi hali hisoblanayotgan) loginlar
  let chain = Promise.resolve();

  const save = () => {
    // Yozuvlar ketma-ket bajariladi: ikkita so'rov bir-birini o'chirib yubormasin.
    chain = chain
      .catch(() => {})
      .then(async () => {
        const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
        await fsp.writeFile(tmp, JSON.stringify({ users }, null, 2), { mode: 0o600 });
        await fsp.rename(tmp, file);
      });
    return chain;
  };
  const find = (username) => users.find((u) => u.username === String(username || '').toLowerCase());
  const publicUser = (u) => ({
    username: u.username,
    name: u.name,
    createdAt: u.createdAt,
    company: u.company || '',
    team: u.team || '',
    // quota: null — cheklovsiz (administrator qo'shgan xodim); son — bepul/tarif bo'yicha suhbatlar soni
    quota: Number.isInteger(u.quota) ? u.quota : null,
    used: u.used || 0,
    // Hisob-kitob uchun: tahlilga yuborilgan audio, daqiqada (suhbat qanchalik uzun bo'lsa — shuncha).
    minutesUsed: u.minutesUsed || 0,
    signup: Boolean(u.signup),
  });
  const clean = (v, max) =>
    String(v ?? '')
      .trim()
      .slice(0, max);
  const checkQuota = (quota) => {
    if (quota === null || quota === undefined || quota === '') return null;
    const n = Number(quota);
    if (!Number.isInteger(n) || n < 0 || n > 100000)
      throw new UserError('Limit 0 dan katta butun son bo‘lsin (bo‘sh — cheklovsiz)');
    return n;
  };

  const checkPassword = (password) => {
    if (typeof password !== 'string' || password.length < MIN_PASSWORD)
      throw new UserError(`Parol kamida ${MIN_PASSWORD} belgidan iborat bo‘lsin`);
    if (password.length > 200) throw new UserError('Parol juda uzun');
  };

  return {
    list: () => users.map(publicUser),
    get: (username) => {
      const u = find(username);
      return u ? publicUser(u) : null;
    },

    async add({ username, name, password, company, team, quota, signup = false }) {
      const login = String(username || '')
        .trim()
        .toLowerCase();
      if (!USERNAME_RE.test(login))
        throw new UserError(
          'Login 3–32 belgi bo‘lsin: kichik lotin harflari, raqamlar, nuqta, tire yoki pastki chiziq',
        );
      if (taken.has(login) || claiming.has(login) || find(login))
        throw new UserError('Bu login band', 409);
      checkPassword(password);
      // Parol xeshi hisoblanayotganda bir xil login bilan ikkinchi so'rov o'tib ketmasin.
      claiming.add(login);
      try {
        const salt = crypto.randomBytes(16).toString('hex');
        const user = {
          username: login,
          name: String(name || '')
            .trim()
            .slice(0, 80),
          salt,
          hash: await hashPassword(password, salt),
          createdAt: new Date().toISOString(),
          company: clean(company, 120),
          team: clean(team, 500),
          quota: checkQuota(quota),
          used: 0,
          signup: Boolean(signup),
        };
        users.push(user);
        await save();
        return publicUser(user);
      } finally {
        claiming.delete(login);
      }
    },

    async setPassword(username, password) {
      const u = find(username);
      if (!u) throw new UserError('Xodim topilmadi', 404);
      checkPassword(password);
      u.salt = crypto.randomBytes(16).toString('hex');
      u.hash = await hashPassword(password, u.salt);
      await save();
    },

    /** Xodim o'z profilini (kompaniya, jamoa, ism) yangilaydi — tahlilda «biz» tomoni shundan olinadi. */
    async updateProfile(username, { name, company, team }) {
      const u = find(username);
      if (!u) throw new UserError('Xodim topilmadi', 404);
      if (name !== undefined) u.name = clean(name, 80);
      if (company !== undefined) u.company = clean(company, 120);
      if (team !== undefined) u.team = clean(team, 500);
      await save();
      return publicUser(u);
    },

    /** Administrator: suhbatlar limitini o'zgartiradi (null — cheklovsiz). */
    async setQuota(username, quota) {
      const u = find(username);
      if (!u) throw new UserError('Xodim topilmadi', 404);
      u.quota = checkQuota(quota);
      await save();
      return publicUser(u);
    },

    /** Limit bo'yicha yana bitta suhbat qila oladimi (reserved — hali hisoblanmagan ochiq suhbatlar). */
    canStart(username, reserved = 0) {
      const u = find(username);
      if (!u || !Number.isInteger(u.quota)) return true;
      return (u.used || 0) + reserved < u.quota;
    },

    /** Suhbat tahlilga yuborilganda limitdan bitta ayiriladi va daqiqalari hisobga qo'shiladi. */
    async consume(username, durationMs = 0) {
      const u = find(username);
      if (!u) return;
      u.used = (u.used || 0) + 1;
      u.minutesUsed =
        (u.minutesUsed || 0) + Math.ceil(Math.max(0, Number(durationMs) || 0) / 60000);
      await save();
    },

    async remove(username) {
      const u = find(username);
      if (!u) throw new UserError('Xodim topilmadi', 404);
      users = users.filter((x) => x !== u);
      await save();
    },

    /** Login va parol to'g'ri bo'lsa — xodim, aks holda null. Mavjud bo'lmagan login uchun ham xesh hisoblanadi. */
    async verify(username, password) {
      const u = find(username);
      const salt = u ? u.salt : 'a'.repeat(32);
      const given = Buffer.from(await hashPassword(String(password ?? ''), salt), 'hex');
      const want = Buffer.from(u ? u.hash : '0'.repeat(128), 'hex');
      return u && crypto.timingSafeEqual(given, want) ? publicUser(u) : null;
    },

    /** Parol o'zgarsa yoki xodim o'chirilsa, eski sessiyalar ishlamay qoladi. */
    fingerprint: (username) => {
      const u = find(username);
      return u ? u.hash.slice(0, 16) : null;
    },
  };
}

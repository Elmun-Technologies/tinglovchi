// Kompaniyalar (tenantlar) va ularning foydalanuvchilari (server rejimi). Parollar scrypt bilan xeshlanadi;
// fayl 0600. Tarif, bepul limit va daqiqalar kompaniyaga tegishli: Jamoa tarifida 5 kishi bitta umumiy
// hisobdan foydalanadi. Har bir foydalanuvchi bitta kompaniyada: role = owner (egasi) yoki member (a'zo).
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { PLAN_FEATURES, UNLIMITED_FEATURES } from './plans.mjs';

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

const DAY_MS = 86400_000;

export function createUsers({
  dataDir,
  reserved = [],
  plans = {},
  planDays = 30,
  freeMaxMinutes = 0,
}) {
  const file = path.join(dataDir, 'foydalanuvchilar.json');
  let users = [];
  let orgs = [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    users = raw.users || [];
    orgs = raw.orgs || [];
  } catch {
    users = [];
    orgs = [];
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
        await fsp.writeFile(tmp, JSON.stringify({ users, orgs }, null, 2), { mode: 0o600 });
        await fsp.rename(tmp, file);
      });
    return chain;
  };
  const clean = (v, max) =>
    String(v ?? '')
      .trim()
      .slice(0, max);
  const newOrgId = () => `o_${crypto.randomBytes(6).toString('hex')}`;
  const BILLING_FIELDS = [
    'quota',
    'used',
    'minutesUsed',
    'plan',
    'planUntil',
    'periodMinutes',
    'extraMinutes',
  ];
  const makeOrg = ({ name = '', team = '', quota = null, signup = false } = {}) => ({
    id: newOrgId(),
    name: clean(name, 120),
    team: clean(team, 500),
    createdAt: new Date().toISOString(),
    signup: Boolean(signup),
    quota,
    used: 0,
    minutesUsed: 0,
    plan: null,
    planUntil: null,
    periodMinutes: 0,
    extraMinutes: 0,
    settings: { shareMeetings: false, sections: null, kpContact: '' },
  });

  // Eski fayl (kompaniyalarsiz): har bir foydalanuvchi o'z kompaniyasining egasiga aylanadi, tarif va limit
  // ma'lumotlari kompaniyaga ko'chadi. Bir marta, ishga tushganda.
  let migrated = false;
  for (const u of users) {
    if (u.orgId && orgs.some((o) => o.id === u.orgId)) continue;
    const org = makeOrg({
      name: u.company || '',
      team: u.team || '',
      quota: Number.isInteger(u.quota) ? u.quota : null,
      signup: u.signup,
    });
    for (const k of BILLING_FIELDS) if (u[k] !== undefined && k !== 'minutesUsed') org[k] = u[k];
    org.minutesUsed = u.minutesUsed || 0;
    org.createdAt = u.createdAt || org.createdAt;
    for (const k of BILLING_FIELDS) if (k !== 'minutesUsed') delete u[k];
    delete u.company;
    delete u.team;
    delete u.signup;
    u.orgId = org.id;
    u.role = 'owner';
    orgs.push(org);
    migrated = true;
  }
  if (migrated)
    save().catch((err) => console.error('  Foydalanuvchilar faylini yozib bo‘lmadi:', err));

  const find = (username) => users.find((u) => u.username === String(username || '').toLowerCase());
  const orgById = (id) => orgs.find((o) => o.id === id) || null;
  const orgOfUser = (u) => (u ? orgById(u.orgId) : null);
  const membersOf = (orgId) => users.filter((u) => u.orgId === orgId);

  const planActive = (o, now = Date.now()) =>
    Boolean(o && o.plan && plans[o.plan] && o.planUntil && Date.parse(o.planUntil) > now);

  /** Kompaniya nimalarga ega (tarif bo'yicha). Administrator qo'shgan cheklovsiz hisob — hammasi ochiq. */
  const featuresOf = (o) => {
    if (!o) return UNLIMITED_FEATURES;
    if (planActive(o)) return plans[o.plan].features || PLAN_FEATURES[o.plan] || PLAN_FEATURES.free;
    if (!Number.isInteger(o.quota) && !o.plan) return UNLIMITED_FEATURES;
    return PLAN_FEATURES.free;
  };

  const publicOrg = (o) =>
    o && {
      id: o.id,
      name: o.name,
      team: o.team,
      createdAt: o.createdAt,
      signup: Boolean(o.signup),
      quota: Number.isInteger(o.quota) ? o.quota : null,
      used: o.used || 0,
      minutesUsed: o.minutesUsed || 0,
      plan: o.plan || null,
      planUntil: o.planUntil || null,
      periodMinutes: o.periodMinutes || 0,
      extraMinutes: o.extraMinutes || 0,
      settings: { shareMeetings: false, sections: null, kpContact: '', ...(o.settings || {}) },
      features: featuresOf(o),
      members: membersOf(o.id).length,
    };

  const publicUser = (u) => {
    const o = orgOfUser(u) || {};
    return {
      username: u.username,
      name: u.name,
      createdAt: u.createdAt,
      orgId: u.orgId || null,
      role: u.role || 'owner',
      company: o.name || '',
      team: o.team || '',
      // quota: null — cheklovsiz (administrator qo'shgan hisob); son — kompaniyaning bepul suhbatlari soni
      quota: Number.isInteger(o.quota) ? o.quota : null,
      used: o.used || 0,
      // Hisob-kitob uchun: shu foydalanuvchi tahlilga yuborgan audio, daqiqada.
      minutesUsed: u.minutesUsed || 0,
      orgMinutesUsed: o.minutesUsed || 0,
      plan: o.plan || null,
      planUntil: o.planUntil || null,
      periodMinutes: o.periodMinutes || 0,
      extraMinutes: o.extraMinutes || 0,
      signup: Boolean(o.signup),
    };
  };

  /**
   * Kompaniya hozir nima qila oladi:
   *  unlimited — administrator qo'shgan hisob (limit yo'q);
   *  plan — faol tarif (oylik daqiqalar + sotib olingan qo'shimcha soatlar, butun kompaniya uchun umumiy);
   *  free — bepul suhbatlar qolgan; extra — tarif yo'q, lekin qo'shimcha soat bor; none — hech narsa qolmagan;
   *  seats — tarif tugab, kompaniyada o'rindan ko'p a'zo qolgan: faqat egasi yozishi mumkin.
   */
  // reserved — hali hisoblanmagan ochiq suhbatlar soni; reservedMinutes — ularning daqiqalari
  // (tarif/qo'shimcha soat daqiqalari ular uchun band, yangi suhbatga berilmaydi).
  const allowanceOf = (u, reserved = 0, reservedMinutes = 0) => {
    if (!u) return { kind: 'unlimited', maxMinutes: null };
    const o = orgOfUser(u);
    if (!o) return { kind: 'unlimited', maxMinutes: null };
    const seats = featuresOf(o).seats;
    if (u.role === 'member' && membersOf(o.id).length > seats)
      return { kind: 'seats', maxMinutes: 0, seats };
    const extra = o.extraMinutes || 0;
    if (planActive(o)) {
      const minutesLeft = Math.max(
        0,
        Math.max(0, plans[o.plan].minutes - (o.periodMinutes || 0)) + extra - reservedMinutes,
      );
      return {
        kind: minutesLeft > 0 ? 'plan' : 'none',
        minutesLeft,
        maxMinutes: minutesLeft > 0 ? minutesLeft : 0,
      };
    }
    if (!Number.isInteger(o.quota) && !o.plan) return { kind: 'unlimited', maxMinutes: null };
    const freeLeft = Number.isInteger(o.quota)
      ? Math.max(0, o.quota - (o.used || 0) - reserved)
      : 0;
    if (freeLeft > 0) return { kind: 'free', freeLeft, maxMinutes: freeMaxMinutes || null };
    const extraLeft = Math.max(0, extra - reservedMinutes);
    if (extraLeft > 0) return { kind: 'extra', minutesLeft: extraLeft, maxMinutes: extraLeft };
    return { kind: 'none', maxMinutes: 0 };
  };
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
  const checkLogin = (username) => {
    const login = String(username || '')
      .trim()
      .toLowerCase();
    if (!USERNAME_RE.test(login))
      throw new UserError(
        'Login 3–32 belgi bo‘lsin: kichik lotin harflari, raqamlar, nuqta, tire yoki pastki chiziq',
      );
    if (taken.has(login) || claiming.has(login) || find(login))
      throw new UserError('Bu login band', 409);
    return login;
  };

  /** Yangi foydalanuvchini yaratadi. org — mavjud kompaniya (a'zo sifatida) yoki null (yangi kompaniya). */
  async function createUser({ login, name, password, org, role, orgFields }) {
    checkPassword(password);
    // Parol xeshi hisoblanayotganda bir xil login bilan ikkinchi so'rov o'tib ketmasin.
    claiming.add(login);
    try {
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = await hashPassword(password, salt);
      // Xesh hisoblanayotganda kompaniyaga boshqa a'zo qo'shilgan bo'lishi mumkin — o'rinni qayta tekshiramiz.
      if (org && orgFields?.checkSeats) orgFields.checkSeats();
      const target = org || makeOrg(orgFields);
      if (!org) orgs.push(target);
      const user = {
        username: login,
        name: clean(name, 80),
        salt,
        hash,
        createdAt: new Date().toISOString(),
        orgId: target.id,
        role,
        minutesUsed: 0,
      };
      users.push(user);
      await save();
      return publicUser(user);
    } finally {
      claiming.delete(login);
    }
  }

  const requireOwner = (username) => {
    const u = find(username);
    if (!u) throw new UserError('Foydalanuvchi topilmadi', 404);
    if (u.role === 'member')
      throw new UserError('Bu amalni faqat kompaniya hisobi egasi bajaradi', 403);
    const o = orgOfUser(u);
    if (!o) throw new UserError('Kompaniya topilmadi', 404);
    return { u, o };
  };

  return {
    list: () => users.map(publicUser),
    get: (username) => {
      const u = find(username);
      return u ? publicUser(u) : null;
    },
    /** Kompaniyalar ro'yxati (administrator uchun). */
    listOrgs: () => orgs.map(publicOrg),
    org: (orgId) => publicOrg(orgById(orgId)),
    orgOf: (username) => publicOrg(orgOfUser(find(username))),
    /** Kompaniya a'zolari (parolsiz). */
    members: (orgId) => membersOf(orgId).map(publicUser),
    /** Foydalanuvchining kompaniyasi tarif bo'yicha nimalarga ega. */
    features: (username) => featuresOf(orgOfUser(find(username))),

    /**
     * Yangi hisob. orgId berilsa — mavjud kompaniyaga a'zo (administrator), aks holda yangi kompaniya
     * va foydalanuvchi uning egasi bo'ladi (ro'yxatdan o'tish yoki administrator qo'shgan xodim).
     */
    async add({ username, name, password, company, team, quota, signup = false, orgId }) {
      const login = checkLogin(username);
      if (orgId) {
        const org = orgById(orgId);
        if (!org) throw new UserError('Kompaniya topilmadi', 404);
        return createUser({ login, name, password, org, role: 'member' });
      }
      return createUser({
        login,
        name,
        password,
        org: null,
        role: 'owner',
        orgFields: { name: company, team, quota: checkQuota(quota), signup },
      });
    },

    /** Kompaniya egasi o'z jamoasiga a'zo qo'shadi (tarifdagi o'rinlar soni doirasida). */
    async addMember(ownerUsername, { username, name, password }) {
      const { o } = requireOwner(ownerUsername);
      const checkSeats = () => {
        const seats = featuresOf(o).seats;
        if (membersOf(o.id).length >= seats)
          throw new UserError(
            seats <= 1
              ? 'Tarifingizda faqat bitta foydalanuvchi bor. Jamoa a’zolarini qo‘shish uchun Pro yoki Jamoa tarifini tanlang.'
              : `Tarifingizda ${seats} ta o‘rin bor, hammasi band.`,
            402,
          );
      };
      checkSeats();
      const login = checkLogin(username);
      return createUser({
        login,
        name,
        password,
        org: o,
        role: 'member',
        orgFields: { checkSeats },
      });
    },

    /** Kompaniya egasi a'zoni o'chiradi (uning suhbatlari kompaniyada qoladi). */
    async removeMember(ownerUsername, username) {
      const { u: owner, o } = requireOwner(ownerUsername);
      const u = find(username);
      if (!u || u.orgId !== o.id) throw new UserError('A’zo topilmadi', 404);
      if (u === owner) throw new UserError('O‘zingizni o‘chira olmaysiz');
      users = users.filter((x) => x !== u);
      await save();
    },

    /** Kompaniya sozlamalari (faqat egasi): suhbatlarni jamoa bilan ulashish, prezentatsiya bo'limlari, KP. */
    async updateOrgSettings(ownerUsername, patch = {}) {
      const { o } = requireOwner(ownerUsername);
      const next = { shareMeetings: false, sections: null, kpContact: '', ...(o.settings || {}) };
      if (typeof patch.shareMeetings === 'boolean') next.shareMeetings = patch.shareMeetings;
      if (patch.sections === null) next.sections = null;
      else if (Array.isArray(patch.sections))
        next.sections = [
          ...new Set(
            patch.sections.filter((x) => typeof x === 'string').map((x) => x.slice(0, 20)),
          ),
        ].slice(0, 20);
      if (typeof patch.kpContact === 'string') next.kpContact = clean(patch.kpContact, 300);
      o.settings = next;
      await save();
      return publicOrg(o);
    },

    async setPassword(username, password) {
      const u = find(username);
      if (!u) throw new UserError('Xodim topilmadi', 404);
      checkPassword(password);
      u.salt = crypto.randomBytes(16).toString('hex');
      u.hash = await hashPassword(password, u.salt);
      await save();
    },

    /** Profil: ism — har kim o'zinikini; kompaniya nomi va jamoa — faqat kompaniya egasi. */
    async updateProfile(username, { name, company, team }) {
      const u = find(username);
      if (!u) throw new UserError('Xodim topilmadi', 404);
      if (name !== undefined) u.name = clean(name, 80);
      const o = orgOfUser(u);
      if (o && u.role !== 'member') {
        if (company !== undefined) o.name = clean(company, 120);
        if (team !== undefined) o.team = clean(team, 500);
      }
      await save();
      return publicUser(u);
    },

    /** Administrator: kompaniyaning bepul suhbatlar limitini o'zgartiradi (null — cheklovsiz). */
    async setQuota(username, quota) {
      const u = find(username);
      if (!u) throw new UserError('Xodim topilmadi', 404);
      const o = orgOfUser(u);
      o.quota = checkQuota(quota);
      await save();
      return publicUser(u);
    },

    /** Limit bo'yicha yana bitta suhbat qila oladimi (reserved — hali hisoblanmagan ochiq suhbatlar). */
    canStart(username, reserved = 0, reservedMinutes = 0) {
      const kind = allowanceOf(find(username), reserved, reservedMinutes).kind;
      return kind !== 'none' && kind !== 'seats';
    },

    /** Limit holati (UI va server tekshiruvi uchun). reserved — hali hisoblanmagan ochiq suhbatlar. */
    allowance(username, reserved = 0, reservedMinutes = 0) {
      return allowanceOf(find(username), reserved, reservedMinutes);
    },

    /** To'lov tasdiqlangach: kompaniya tarifi 30 kunga yoqiladi (yoki uzaytiriladi) yoki soat qo'shiladi. */
    async applyPurchase(username, { item, qty = 1 }) {
      const u = find(username);
      if (!u) throw new UserError('Foydalanuvchi topilmadi', 404);
      const o = orgOfUser(u);
      const now = Date.now();
      if (item === 'hour') {
        o.extraMinutes = (o.extraMinutes || 0) + 60 * qty;
      } else if (plans[item]) {
        if (planActive(o, now) && o.plan === item) {
          // O'sha tarifni yangilash: muddat uzayadi, yangi davr limiti boshlanadi.
          o.planUntil = new Date(Date.parse(o.planUntil) + planDays * DAY_MS).toISOString();
        } else {
          o.planUntil = new Date(now + planDays * DAY_MS).toISOString();
        }
        o.plan = item;
        o.periodMinutes = 0;
      } else throw new UserError('Noma’lum xarid');
      await save();
      return publicUser(u);
    },

    /** Suhbat tahlilga yuborilganda kompaniya limitidan ayiriladi va daqiqalari hisobga qo'shiladi. */
    async consume(username, durationMs = 0, { orgId } = {}) {
      const u = find(username);
      // Muallif kompaniyadan o'chirilgan bo'lsa ham suhbat kompaniyada qoladi — hisob kompaniyadan yechiladi.
      const o = u ? orgOfUser(u) : orgId ? orgById(orgId) : null;
      if (!o) return null;
      const minutes = Math.ceil(Math.max(0, Number(durationMs) || 0) / 60000);
      if (u) u.minutesUsed = (u.minutesUsed || 0) + minutes;
      o.minutesUsed = (o.minutesUsed || 0) + minutes;
      let source;
      if (planActive(o)) {
        // Avval oylik tarif daqiqalari, yetmagani qo'shimcha soatlardan.
        const planLeft = Math.max(0, plans[o.plan].minutes - (o.periodMinutes || 0));
        const fromPlan = Math.min(planLeft, minutes);
        o.periodMinutes = (o.periodMinutes || 0) + fromPlan;
        if (minutes > fromPlan)
          o.extraMinutes = Math.max(0, (o.extraMinutes || 0) - (minutes - fromPlan));
        source = 'plan';
      } else if (Number.isInteger(o.quota) && (o.used || 0) < o.quota) {
        o.used = (o.used || 0) + 1;
        source = 'free';
      } else if (Number.isInteger(o.quota) || o.plan) {
        o.extraMinutes = Math.max(0, (o.extraMinutes || 0) - minutes);
        source = 'extra';
      } else source = 'unlimited';
      await save();
      return { source, minutes };
    },

    /** Administrator foydalanuvchini o'chiradi. Egasi o'chirilsa, eng eski a'zo ega bo'ladi; a'zo qolmasa,
     *  kompaniya ham o'chadi. */
    async remove(username) {
      const u = find(username);
      if (!u) throw new UserError('Xodim topilmadi', 404);
      users = users.filter((x) => x !== u);
      const rest = membersOf(u.orgId);
      if (!rest.length) orgs = orgs.filter((o) => o.id !== u.orgId);
      else if (u.role !== 'member' && !rest.some((x) => x.role !== 'member'))
        rest[0].role = 'owner';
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

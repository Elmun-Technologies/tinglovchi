// Tariflar (narxlar so'mda). Manba: «Tinglovchi: narx va obuna variantlari», A variant (17-dekabr 2026);
// Mini — «Tinglovchi: narxni qayta hisoblash», 1-taklif (18-dekabr 2026).
// O'zgartirish uchun SUHBAT_PLANS_JSON (masalan: {"start":{"price":99000,"minutes":360}}) — faqat berilgan
// maydonlar almashtiriladi.

const DEFAULT_PLANS = {
  mini: { name: 'Mini', price: 39_000, minutes: 2 * 60, seats: 1 },
  start: { name: 'Start', price: 99_000, minutes: 6 * 60, seats: 1 },
  pro: { name: 'Pro', price: 249_000, minutes: 16 * 60, seats: 3 },
  team: { name: 'Jamoa', price: 690_000, minutes: 45 * 60, seats: 5 },
};

// Har bir tarif nimani ochadi. Server shu jadval bo'yicha tekshiradi (UI faqat ko'rsatadi).
//  seats — kompaniya hisobida nechta foydalanuvchi bo'lishi mumkin;
//  analytics — kompaniya bo'yicha suhbatlar tahlili (kim qancha, ochiq vazifalar, qarorlar, mijozlar);
//  kpBranding — mijozga yuboriladigan taklifda (KP) «tinglovchi orqali tayyorlandi» yozuvi chiqmaydi;
//  share — natijani havola orqali ulashish; sections — prezentatsiya bo'limlarini sozlash;
//  ask — suhbatga savol berish (har savol Claude chaqiradi, shuning uchun Pro va Jamoada).
// free — ro'yxatdan o'tgan, hali tarif olmagan kompaniya.
export const PLAN_FEATURES = {
  free: { seats: 1, analytics: false, kpBranding: false, share: true, sections: true, ask: false },
  mini: { seats: 1, analytics: false, kpBranding: false, share: true, sections: true, ask: false },
  start: { seats: 1, analytics: false, kpBranding: false, share: true, sections: true, ask: false },
  pro: { seats: 3, analytics: true, kpBranding: true, share: true, sections: true, ask: true },
  team: { seats: 5, analytics: true, kpBranding: true, share: true, sections: true, ask: true },
};
// Administrator qo'shgan cheklovsiz hisoblar (operatorning o'z xodimlari) — hamma narsa ochiq.
export const UNLIMITED_FEATURES = {
  seats: 50,
  analytics: true,
  kpBranding: true,
  share: true,
  sections: true,
  ask: true,
};
const DEFAULT_EXTRA_HOUR = 15_000;
export const PLAN_DAYS = 30;

function positiveInt(v, fallback) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function loadPlans(env = process.env) {
  let override = {};
  if (env.SUHBAT_PLANS_JSON) {
    try {
      override = JSON.parse(env.SUHBAT_PLANS_JSON) || {};
    } catch {
      throw new Error('SUHBAT_PLANS_JSON noto‘g‘ri JSON');
    }
  }
  const plans = {};
  for (const [id, base] of Object.entries(DEFAULT_PLANS)) {
    const o = override[id] || {};
    plans[id] = {
      id,
      name: typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 40) : base.name,
      price: positiveInt(o.price, base.price),
      minutes: positiveInt(o.minutes, base.minutes),
      seats: positiveInt(o.seats, base.seats),
      features: { ...PLAN_FEATURES[id], seats: positiveInt(o.seats, base.seats) },
    };
  }
  return { plans, extraHourPrice: positiveInt(env.SUHBAT_EXTRA_HOUR_PRICE, DEFAULT_EXTRA_HOUR) };
}

/** Sotiladigan narsa: tarif (30 kun) yoki qo'shimcha soatlar. */
export function priceOf({ plans, extraHourPrice }, item, qty = 1) {
  if (item === 'hour') {
    const n = Number(qty);
    if (!Number.isInteger(n) || n < 1 || n > 50) return null;
    return { item, qty: n, amount: extraHourPrice * n, title: `${n} soat qo‘shimcha` };
  }
  const plan = plans[item];
  if (!plan) return null;
  return { item, qty: 1, amount: plan.price, title: `${plan.name} tarifi (${PLAN_DAYS} kun)` };
}

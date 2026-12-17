// Tariflar (narxlar so'mda). Manba: «Tinglovchi: narx va obuna variantlari», A variant (17-dekabr 2026).
// O'zgartirish uchun SUHBAT_PLANS_JSON (masalan: {"start":{"price":99000,"minutes":360}}) — faqat berilgan
// maydonlar almashtiriladi.

const DEFAULT_PLANS = {
  start: { name: 'Start', price: 99_000, minutes: 6 * 60 },
  pro: { name: 'Pro', price: 249_000, minutes: 16 * 60 },
  team: { name: 'Jamoa', price: 690_000, minutes: 45 * 60 },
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

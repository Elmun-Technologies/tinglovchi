// Claude tahlilining narxi (USD). Narxlar — million token uchun; ro'yxatda bo'lmagan model uchun null.
const PRICES = [
  // [model prefiksi, kirish, chiqish, kesh o'qish, kesh yozish (5 daq)]
  ['claude-opus-5-5', 4, 20, 0.2, 5],
  ['claude-sonnet-5-5', 2, 10, 0.2, 2.5],
  ['claude-haiku-5-5', 0.1, 0.5, 0.01, 0.125],
];

/** @returns {number|null} USD yoki narx noma'lum bo'lsa null */
export function claudeCostUsd(usage, model) {
  if (!usage) return null;
  const row = PRICES.find(([p]) => String(model || '').startsWith(p));
  if (!row) return null;
  const [, pin, pout, pread, pwrite] = row;
  const n = (v) => Number(v) || 0;
  return (
    (n(usage.input_tokens) * pin +
      n(usage.output_tokens) * pout +
      n(usage.cache_read_input_tokens) * pread +
      n(usage.cache_creation_input_tokens) * pwrite) /
    1e6
  );
}

/** Suhbat kartasi uchun jamlama. Narx noma'lum bo'lsa usd: null. */
export function costFromAnalysis(analysis) {
  const u = analysis?._usage;
  if (!u) return null;
  return {
    usd: claudeCostUsd(u, analysis._model),
    inputTokens: Number(u.input_tokens) || 0,
    outputTokens: Number(u.output_tokens) || 0,
    runs: 1,
  };
}

/** Qayta tahlil qilinganda oldingi sarf ustiga qo'shiladi. */
export function addCost(prev, next) {
  if (!next) return prev || null;
  if (!prev) return next;
  return {
    usd: prev.usd == null || next.usd == null ? null : prev.usd + next.usd,
    inputTokens: prev.inputTokens + next.inputTokens,
    outputTokens: prev.outputTokens + next.outputTokens,
    runs: (prev.runs || 1) + 1,
  };
}

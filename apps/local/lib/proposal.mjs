// Mijozga yuboriladigan tijorat taklifi (KP): suhbat tahlilidan avtomatik qoralama, foydalanuvchi
// tahrirlaydi, so'ng bitta sahifali hujjat sifatida (havola yoki PDF) yuboradi.
// Ichki ma'lumotlar (risklar, ichki vazifalar, xarajatlar, transkript) bu yerga tushmaydi.
import { FONT_FACES, formatDate } from './presentation.mjs';

const esc = (v) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v, max) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
const text = (v, max) =>
  String(v ?? '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .slice(0, max);
const filled = (v) =>
  typeof v === 'string' && v.trim() && !/^(yo['‘’]?q|belgilanmagan|-)$/i.test(v.trim());

// Pul, narx, muddatga oid raqamlar — mijozga ko'rsatsa bo'ladiganlari.
const MONEY_RE =
  /(so['‘’]?m|sum|\$|usd|eur|€|narx|byudjet|to['‘’]?lov|mln|ming|qiymat|tarif|chegirma)/i;

const LIMITS = { list: 10, item: 300, title: 160, para: 2000 };

/** Tahlildan KP qoralamasi. company — bizning kompaniya, contact — KP oxiridagi aloqa satri. */
export function draftProposal(analysis = {}, meeting = {}, { company = '', contact = '' } = {}) {
  const a = analysis || {};
  const client = filled(a.client) ? a.client : '';
  const clientReqs = arr(a.requirements).filter((r) => r && r.side === 'mijoz');
  // Faqat mijoz tomonidagi talablar: bizning ichki talablarimiz va noma'lumlari mijozga ketmasin.
  const needs = clientReqs
    .slice(0, 6)
    .map((r) => (filled(r.details) ? `${r.requirement} — ${r.details}` : r.requirement))
    .filter(filled);
  const agreed = arr(a.decisions)
    .filter((d) => d && (d.status === 'kelishildi' || d.status === 'taklif'))
    .map((d) => d.decision)
    .filter(filled);
  const roadmapItems = arr(a.roadmap).flatMap((p) => arr(p?.items));
  const offer = (agreed.length ? agreed : roadmapItems).slice(0, 6).filter(filled);
  const timeline = arr(a.roadmap)
    .slice(0, 5)
    .map((p) => ({ phase: str(p?.phase, 120), timeframe: str(p?.timeframe, 80) }))
    .filter((p) => p.phase);
  const price = arr(a.key_numbers)
    .filter((n) => n && MONEY_RE.test(`${n.label} ${n.value}`))
    .slice(0, 4)
    .map((n) => ({ label: str(n.label, 120), value: str(n.value, 80) }));
  const date = meeting.createdAt ? formatDate(meeting.createdAt) : '';
  return sanitizeProposal({
    title: client ? `${client} uchun tijorat taklifi` : 'Tijorat taklifi',
    client,
    company,
    intro: `${client ? `Hurmatli ${client} jamoasi! ` : ''}${date ? `${date} kungi ` : ''}uchrashuvimiz uchun rahmat. Suhbatda kelishilgan narsalar asosida taklifimizni qisqacha jamladik.`,
    needs,
    offer,
    timeline,
    price,
    terms: '',
    nextSteps: arr(a.next_steps).slice(0, 5),
    contact,
  });
}

/** Tahrirlangan KP'ni tekshiradi: faqat ma'lum maydonlar, uzunliklar cheklangan. */
export function sanitizeProposal(input = {}) {
  const k = input && typeof input === 'object' ? input : {};
  const list = (v) =>
    arr(v)
      .map((x) => str(x, LIMITS.item))
      .filter(Boolean)
      .slice(0, LIMITS.list);
  const pairs = (v, a, b) =>
    arr(v)
      .map((x) => ({ [a]: str(x?.[a], 120), [b]: str(x?.[b], 80) }))
      .filter((x) => x[a] || x[b])
      .slice(0, LIMITS.list);
  return {
    title: str(k.title, LIMITS.title) || 'Tijorat taklifi',
    client: str(k.client, 120),
    company: str(k.company, 120),
    intro: text(k.intro, LIMITS.para),
    needs: list(k.needs),
    offer: list(k.offer),
    timeline: pairs(k.timeline, 'phase', 'timeframe'),
    price: pairs(k.price, 'label', 'value'),
    terms: text(k.terms, LIMITS.para),
    nextSteps: list(k.nextSteps),
    contact: str(k.contact, 300),
  };
}

const CSS = `
${FONT_FACES}
*{box-sizing:border-box;margin:0;padding:0}
html{background:#EFE6D8}
body{font-family:"Manrope",system-ui,sans-serif;color:#1A0408;-webkit-font-smoothing:antialiased}
.page{width:210mm;min-height:297mm;margin:24px auto;background:#FFFDF9;padding:18mm 17mm 14mm;display:flex;flex-direction:column;gap:9mm;box-shadow:0 10px 40px rgba(26,4,8,.10)}
.top{display:flex;justify-content:space-between;align-items:flex-start;gap:12mm;border-bottom:2px solid #9B1B30;padding-bottom:6mm}
.from b{display:block;font-size:20px;font-weight:700;letter-spacing:-.02em}
.from span,.date{color:#8A7A72;font-size:13px}
h1{font-size:36px;line-height:1.06;font-weight:400;letter-spacing:-.045em;max-width:150mm}
.intro{font-size:15px;line-height:1.55;color:#5A4A44;white-space:pre-line}
section h2{font-size:11px;text-transform:uppercase;letter-spacing:.14em;color:#9B1B30;margin-bottom:3mm;font-weight:700}
ul{list-style:none;display:grid;gap:2.2mm}
li{font-size:15px;line-height:1.45;padding-left:7mm;position:relative}
li:before{content:"";position:absolute;left:0;top:.5em;width:2.4mm;height:2.4mm;border-radius:50%;background:#FF7A8C}
.two{display:grid;grid-template-columns:1fr 1fr;gap:9mm}
table{width:100%;border-collapse:collapse;font-size:15px}
td{padding:2.6mm 0;border-bottom:1px solid #EFE6D8;vertical-align:top}
td:last-child{text-align:right;font-weight:700;white-space:nowrap;padding-left:6mm}
.price{background:#1A0408;color:#F7F2EA;border-radius:6mm;padding:5mm 6mm}
.price h2{color:#D9B47C}
.price td{border-bottom-color:rgba(247,242,234,.14)}
.price td:last-child{color:#fff}
.terms{font-size:14px;line-height:1.55;color:#5A4A44;white-space:pre-line}
ol{list-style:none;counter-reset:s;display:grid;gap:2.2mm}
ol li{counter-increment:s;padding-left:9mm}
ol li:before{content:counter(s,decimal-leading-zero);background:none;width:auto;height:auto;border-radius:0;top:0;font-size:12px;color:#9B1B30;font-weight:700}
.foot{margin-top:auto;display:flex;justify-content:space-between;gap:8mm;border-top:1px solid #EFE6D8;padding-top:4mm;font-size:13px;color:#5A4A44}
.foot b{color:#1A0408}
.made{color:#B5A7A1}
.bar{position:fixed;right:16px;bottom:14px;display:flex;gap:6px}
.bar button{background:#1A0408;color:#F7F2EA;border:0;border-radius:999px;padding:10px 20px;font:inherit;font-size:14px;font-weight:600;cursor:pointer}
@page{size:A4;margin:0}
@media print{html{background:#fff}.page{margin:0;box-shadow:none}.bar{display:none}.price{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
@media (max-width:820px){.page{width:auto;min-height:0;margin:0;padding:22px 18px}.two{grid-template-columns:1fr}h1{font-size:28px}}
`;

/** Bitta sahifali KP (A4). branding — «tinglovchi orqali tayyorlandi» yozuvi (Pro/Jamoa'da o'chiriladi). */
export function renderProposal(kp, meeting = {}, { branding = true } = {}) {
  const k = sanitizeProposal(kp);
  const list = (items) => `<ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
  const block = (title, body) => `<section><h2>${esc(title)}</h2>${body}</section>`;
  const parts = [];
  if (k.needs.length) parts.push(block('Sizning vazifangiz', list(k.needs)));
  if (k.offer.length) parts.push(block('Biz taklif qilamiz', list(k.offer)));
  const twoCol = [];
  if (k.timeline.length)
    twoCol.push(
      block(
        'Muddatlar',
        `<table>${k.timeline.map((t) => `<tr><td>${esc(t.phase)}</td><td>${esc(t.timeframe)}</td></tr>`).join('')}</table>`,
      ),
    );
  if (k.price.length)
    twoCol.push(
      block(
        'Narx',
        `<table>${k.price.map((p) => `<tr><td>${esc(p.label)}</td><td>${esc(p.value)}</td></tr>`).join('')}</table>`,
      ).replace('<section>', '<section class="price">'),
    );
  if (twoCol.length)
    parts.push(`<div class="${twoCol.length > 1 ? 'two' : ''}">${twoCol.join('')}</div>`);
  if (k.terms) parts.push(block('Shartlar', `<p class="terms">${esc(k.terms)}</p>`));
  if (k.nextSteps.length)
    parts.push(
      block(
        'Keyingi qadamlar',
        `<ol>${k.nextSteps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>`,
      ),
    );
  const date = meeting.createdAt ? formatDate(meeting.createdAt) : '';
  return `<!doctype html>
<html lang="uz">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(k.title)}</title>
<style>${CSS}</style>
</head>
<body>
<main class="page">
  <header class="top">
    <div class="from"><b>${esc(k.company || 'Tijorat taklifi')}</b>${k.client ? `<span>${esc(k.client)} uchun</span>` : ''}</div>
    <span class="date">${esc(date)}</span>
  </header>
  <h1>${esc(k.title)}</h1>
  ${k.intro ? `<p class="intro">${esc(k.intro)}</p>` : ''}
  ${parts.join('\n  ')}
  <footer class="foot">
    <span>${k.contact ? `<b>Aloqa:</b> ${esc(k.contact)}` : ''}</span>
    ${branding ? '<span class="made">tinglovchi orqali tayyorlandi</span>' : ''}
  </footer>
</main>
<div class="bar"><button id="print" type="button">PDF</button></div>
<script>document.getElementById('print').addEventListener('click',function(){window.print()});</script>
</body>
</html>`;
}

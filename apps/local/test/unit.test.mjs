import test from 'node:test';
import assert from 'node:assert/strict';
import { wordsToUtterances } from '../lib/stt.mjs';
import { normalizeAnalysis, ANALYSIS_SCHEMA } from '../lib/analyze.mjs';
import {
  renderPresentation,
  renderMarkdown,
  buildSlides,
  formatDuration,
  mindMapSvg,
  isSimilar,
  dedupe,
  buildActions,
  DEFAULT_SECTIONS,
  cleanSections,
} from '../lib/presentation.mjs';
import { draftProposal, renderProposal, sanitizeProposal } from '../lib/proposal.mjs';
import { DEMO_ANALYSIS, demoWords } from '../lib/demo.mjs';

const meeting = { createdAt: '2026-11-24T10:00:00.000Z', durationMs: 4 * 3600_000 + 12 * 60_000 };

test('so‘zlar spiker bo‘yicha replikalarga yig‘iladi va vaqt bo‘lak boshlanishiga suriladi', () => {
  const words = [
    { text: 'Salom', start: 0.5, end: 0.9, speaker: 'speaker_0' },
    { text: ',', start: 0.9, end: 0.9, speaker: 'speaker_0' },
    { text: 'yaxshimisiz', start: 1.0, end: 1.6, speaker: 'speaker_0' },
    { text: 'Rahmat', start: 2.0, end: 2.4, speaker: 'speaker_1' },
    { text: 'Davom', start: 9.0, end: 9.4, speaker: 'speaker_1' },
  ];
  const u = wordsToUtterances(words, { offsetSec: 1200, segmentNo: 2 });
  assert.equal(u.length, 3);
  assert.deepEqual(u[0], {
    start: 1200.5,
    end: 1201.6,
    speaker: 'Q2/S1',
    text: 'Salom, yaxshimisiz',
  });
  assert.equal(u[1].speaker, 'Q2/S2');
  assert.equal(u[2].text, 'Davom'); // uzoq pauzadan keyin yangi replika
});

test('tahlil sxemasi: barcha obyektlar qat’iy (additionalProperties=false, hammasi required)', () => {
  const walk = (node) => {
    if (node.type === 'object') {
      assert.equal(node.additionalProperties, false);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort());
      Object.values(node.properties).forEach(walk);
    } else if (node.type === 'array') walk(node.items);
  };
  walk(ANALYSIS_SCHEMA);
});

test('namuna tahlil sxemaga mos va normalizatsiyadan o‘zgarmay o‘tadi', () => {
  assert.deepEqual(normalizeAnalysis(DEMO_ANALYSIS), DEMO_ANALYSIS);
  assert.deepEqual(
    Object.keys(DEMO_ANALYSIS).sort(),
    Object.keys(ANALYSIS_SCHEMA.properties).sort(),
  );
});

test('normalizatsiya buzuq yoki chala javobni xavfsiz shaklga keltiradi', () => {
  const a = normalizeAnalysis({
    title: null,
    tasks: [{ title: 'X', priority: 'URGENT', side: 'client' }, null, 'matn'],
    risks: 'yo‘q',
  });
  assert.equal(a.title, 'Suhbat tahlili');
  assert.equal(a.tasks.length, 1);
  assert.equal(a.tasks[0].priority, 'P2');
  assert.equal(a.tasks[0].side, 'nomalum');
  assert.equal(a.tasks[0].owner, 'Belgilanmagan');
  assert.deepEqual(a.risks, []);
  assert.doesNotThrow(() => renderPresentation(a, meeting));
  assert.doesNotThrow(() => renderPresentation(normalizeAnalysis(null), meeting));
});

test('prezentatsiya: HTML maxsus belgilar ekranlanadi (transkriptdagi matn kod sifatida ishlamaydi)', () => {
  const evil = structuredClone(DEMO_ANALYSIS);
  evil.title = '<script>alert(1)</script>';
  evil.tasks[0].title = '"><img src=x onerror=alert(1)>';
  evil.topics[0].points[0] = '</text><script>x</script>';
  const html = renderPresentation(evil, meeting);
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(!html.includes('</text><script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('prezentatsiya: asosiy bo‘limlar bor, uzun ro‘yxatlar sahifalarga bo‘linadi', () => {
  const big = structuredClone(DEMO_ANALYSIS);
  big.tasks = Array.from({ length: 23 }, (_, i) => ({
    ...DEMO_ANALYSIS.tasks[i % 6],
    title: `Vazifa ${i + 1}`,
  }));
  const slides = buildSlides(big, meeting);
  const html = slides.join('\n');
  for (const heading of [
    'Suhbatdan nima<br>anglashildi',
    'Suhbat xaritasi',
    'Kim tarafdan qanday talablar',
    'Mijoz talablari',
    'Kim nima qiladi — 1/4',
    'Nimaga kelishildi, nima ochiq qoldi',
    'class="road-card"',
    'ENDI<br>NIMA',
  ]) {
    assert.ok(html.includes(heading), heading);
  }
  assert.ok(html.includes('Vazifa 23'));
  // P1 vazifalar birinchi turadi
  assert.ok(html.indexOf('pri-P1') < html.indexOf('pri-P3'));
  assert.ok(mindMapSvg(big).startsWith('<svg'));
  // Bir xil ish bir marta: «Mahsulotlar bazasi» vazifa va yuborish sifatida ikki marta yozilgan
  const once = buildSlides(DEMO_ANALYSIS, meeting).join('\n');
  assert.equal(once.split('<b>Mahsulotlar bazasi').length - 1, 1);
  // Mind map bilan bir xil «Nimalar muhokama qilindi» slaydi yo'q
  assert.ok(!html.includes('Nimalar muhokama qilindi'));
});

test('takrorlar: ma’nosi bir xil bandlar birlashadi, boshqa ishlar qoladi', () => {
  assert.ok(
    isSimilar(
      'Mahsulotlar bazasini Excel ko‘rinishida yuborish',
      'Mahsulotlar bazasi (Excel eksport)',
    ),
  );
  assert.ok(isSimilar('Tijorat taklifini tayyorlash', 'Tijorat taklifi tayyorlash'));
  assert.ok(!isSimilar('Tijorat taklifini yuborish', 'Tijorat taklifini ko‘rib chiqish'));
  assert.ok(!isSimilar('Vazifa 1', 'Vazifa 2'));
  const actions = buildActions(DEMO_ANALYSIS);
  const send = actions.find((x) => x.title.startsWith('Mahsulotlar bazasi'));
  assert.equal(send.to, 'Sardor'); // birlashganda «kimga» yo'qolmaydi
  assert.ok(actions.some((x) => x.kind === 'review' && x.owner === 'Jasur aka'));
  assert.equal(
    dedupe(['Narx taklifi tayyorlash', 'narx taklifini tayyorlash.', 'Shartnoma imzolash'], String)
      .length,
    2,
  );
});

test('matnli xulosa va davomiylik formati', () => {
  const md = renderMarkdown(DEMO_ANALYSIS, meeting);
  assert.ok(md.includes('## Vazifalar'));
  assert.ok(md.includes('## Kim nimani yuboradi'));
  assert.equal(formatDuration(meeting.durationMs), '4 soat 12 daqiqa');
  assert.equal(formatDuration(12_000), '12 soniya');
  assert.equal(formatDuration(45 * 60_000), '45 daqiqa');
  assert.ok(demoWords(1).length > 50);
});

import { claudeCostUsd, costFromAnalysis, addCost } from '../lib/cost.mjs';

test('claudeCostUsd: Opus 5.5 narxi haqiqiy suhbat sarfi bilan mos', () => {
  const usd = claudeCostUsd({ input_tokens: 23228, output_tokens: 13356 }, 'claude-opus-5-5');
  assert.ok(Math.abs(usd - 0.36) < 0.01, String(usd));
  assert.equal(claudeCostUsd({ input_tokens: 1 }, 'noma-lum-model'), null);
  assert.equal(claudeCostUsd(null, 'claude-opus-5-5'), null);
});

test('costFromAnalysis va addCost: qayta tahlilda sarf qo‘shiladi', () => {
  const a = { _model: 'claude-opus-5-5', _usage: { input_tokens: 1e6, output_tokens: 0 } };
  const c = costFromAnalysis(a);
  assert.equal(c.usd, 4);
  const twice = addCost(c, costFromAnalysis(a));
  assert.equal(twice.usd, 8);
  assert.equal(twice.runs, 2);
  assert.equal(costFromAnalysis({}), null);
  assert.equal(addCost(null, null), null);
});

import { applySpeakerNames } from '../lib/speakers.mjs';

test('applySpeakerNames: ism faqat aniq bir odamga tegishli belgiga qo‘yiladi', () => {
  const t =
    '[00:00:01] Q1/S1: Salom\n[00:00:05] Q1/S2: Xayr\n[00:00:09] Q1/S3: Yana\n[00:00:12] Q2/S1: Boshqa';
  const out = applySpeakerNames(t, [
    { name: 'Aziz', speaker_labels: ['Q1/S1'] },
    { name: 'Dilnoza', speaker_labels: ['Q1/S2', 'Q1/S3'] },
    { name: 'Botir', speaker_labels: ['Q1/S3'] }, // Q1/S3 ikki kishiga berilgan — tegilmaydi
  ]);
  assert.equal(
    out,
    '[00:00:01] Aziz (Q1/S1): Salom\n[00:00:05] Dilnoza (Q1/S2): Xayr\n[00:00:09] Q1/S3: Yana\n[00:00:12] Q2/S1: Boshqa',
  );
  assert.equal(applySpeakerNames(out, [{ name: 'Aziz', speaker_labels: ['Q1/S1'] }]), out); // qayta qo‘llash zarar qilmaydi
  assert.equal(applySpeakerNames(t, []), t);
});

test('qisqa prezentatsiya: uzun tahlil ham 5–6 slaydga sig‘adi, yashirilganlar soni yoziladi', () => {
  const big = structuredClone(DEMO_ANALYSIS);
  big.tasks = Array.from({ length: 23 }, (_, i) => ({
    ...DEMO_ANALYSIS.tasks[i % 6],
    title: `Vazifa ${i + 1}`,
  }));
  const short = buildSlides(big, meeting, { short: true, sections: DEFAULT_SECTIONS });
  assert.ok(short.length <= 6, `${short.length} slayd`);
  const html = short.join('\n');
  assert.match(html, /\+\d+ ta ish — to‘liq versiyada/);
  assert.ok(!html.includes('Kim nima qiladi — 1/'));
  assert.ok(buildSlides(big, meeting).length > short.length);
  assert.deepEqual(cleanSections(['risks', 'x', 'summary']), ['summary', 'risks']);
});

test('KP qoralamasi: mijoz talablari, kelishuvlar, narx; risklar va ichki ma’lumot yo‘q', () => {
  const kp = draftProposal(DEMO_ANALYSIS, meeting, {
    company: 'Biz MChJ',
    contact: '+998 90 000 00 00',
  });
  assert.equal(kp.company, 'Biz MChJ');
  assert.ok(kp.needs.length > 0 && kp.needs.length <= 6);
  assert.ok(kp.offer.length > 0);
  const html = renderProposal(kp, meeting, { branding: false });
  assert.ok(!html.includes('tinglovchi orqali tayyorlandi'));
  assert.ok(!html.includes(DEMO_ANALYSIS.risks[0].risk));
  assert.ok(renderProposal(kp, meeting).includes('tinglovchi orqali tayyorlandi'));
  // Mijoz tomonidan talab bo'lmasa, ichki talablar KP'ga tushmaydi.
  const internalOnly = draftProposal(
    {
      ...DEMO_ANALYSIS,
      requirements: [
        { requirement: 'Ichki talab', side: 'biz' },
        { requirement: 'Sir', side: 'nomalum' },
      ],
    },
    meeting,
  );
  assert.deepEqual(internalOnly.needs, []);
  const evil = sanitizeProposal({ title: '<script>x</script>', needs: ['a'.repeat(999), 5, null] });
  assert.equal(evil.needs[0].length, 300);
  assert.ok(!renderProposal(evil, meeting).includes('<script>x'));
});

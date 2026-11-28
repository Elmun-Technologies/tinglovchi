// Transkriptdagi "Q1/S1" kabi belgilarni, Claude aniqlagan ism bilan almashtiradi: "Aziz (Q1/S1)".
// Faqat belgi bitta ishtirokchiga tegishli bo'lsa almashtiriladi (ikki xil odamga berilgan belgi tegilmaydi).
export function speakerNameMap(participants) {
  const owners = new Map(); // belgi -> ismlar to'plami
  for (const p of participants || []) {
    const name = String(p?.name || '').trim();
    if (!name) continue;
    for (const label of p.speaker_labels || []) {
      const key = String(label).trim();
      if (!/^Q\d+\/S\d+$/.test(key)) continue;
      if (!owners.has(key)) owners.set(key, new Set());
      owners.get(key).add(name);
    }
  }
  const map = new Map();
  for (const [label, names] of owners) if (names.size === 1) map.set(label, [...names][0]);
  return map;
}

export function applySpeakerNames(transcript, participants) {
  const map = speakerNameMap(participants);
  if (!map.size) return transcript;
  return transcript.replace(/^(\[[\d:]+\] )(Q\d+\/S\d+): /gm, (all, time, label) =>
    map.has(label) ? `${time}${map.get(label)} (${label}): ` : all,
  );
}

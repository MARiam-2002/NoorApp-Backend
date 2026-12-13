/**
 * Offline checks for the reviewed adhkar catalog (no DB).
 * Run: npx tsx scripts/test-adhkar-catalog.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ADHKAR_CATALOG_ITEMS,
  ADHKAR_CATALOG_TOTAL_ITEMS,
  AYAT_AL_KURSI,
  MUAWIDHAT,
  type AdhkarCategoryKey,
} from '../src/shared/data/adhkar-catalog';
import { ADHKAR_STATIC_CATALOG_VERSION } from '../src/shared/constants/static-catalog';
import { ADHKAR_CORRECTIONS_2026, textMatchesPrefix } from './lib/adhkar-corrections-2026';
import { findSahihPhrase } from './lib/sahihayn-lookup';

const DAILY_WIRD_ITEM_GOAL = 8;

const EXPECTED_COUNTS: Record<AdhkarCategoryKey, number> = {
  MORNING: 18,
  EVENING: 18,
  BEFORE_SLEEP: 11,
  ENTERING_MOSQUE: 10,
  AFTER_PRAYER: 12,
  GENERAL_WIRD: 8,
  TRAVEL: 8,
  SICK: 9,
  FOOD: 7,
  ISTIKHARA: 1,
  WUDU: 5,
  ISTIGHFAR: 7,
  QAYN: 5,
  MASJID_AFTER_SALAM: 4,
  WAKING_UP: 3,
  ADHAN: 3,
  HOME: 4,
  TOILET: 3,
  DISTRESS: 6,
  FASTING: 5,
  WEATHER: 4,
  DAILY_SITUATIONS: 9,
  COMPREHENSIVE_DUA: 8,
};

const keys = Object.keys(ADHKAR_CATALOG_ITEMS) as AdhkarCategoryKey[];
assert.equal(keys.length, 23);
assert.deepEqual([...keys].sort(), Object.keys(EXPECTED_COUNTS).sort());

let total = 0;
for (const key of keys) {
  const items = ADHKAR_CATALOG_ITEMS[key];
  assert.equal(items.length, EXPECTED_COUNTS[key], `${key} item count`);
  items.forEach((item, idx) => {
    assert.equal(item.orderInCategory, idx + 1, `${key} order is contiguous`);
    assert.ok(item.textAr.trim().length > 0, `${key} #${idx + 1} text`);
    assert.ok(Number.isInteger(item.repeatCount) && item.repeatCount >= 1, `${key} #${idx + 1} repeatCount`);
    assert.ok(typeof item.referenceAr === 'string' && item.referenceAr.trim().length > 0, `${key} #${idx + 1} reference`);
    assert.ok(item.benefitAr === null || item.benefitAr.trim().length > 0, `${key} #${idx + 1} benefit`);
  });
  const texts = items.map((i) => i.textAr);
  assert.equal(new Set(texts).size, texts.length, `${key} has no duplicate texts`);
  total += items.length;
}
assert.equal(total, 168);
assert.equal(ADHKAR_CATALOG_TOTAL_ITEMS, total);
assert.ok(ADHKAR_CATALOG_ITEMS.GENERAL_WIRD.length >= DAILY_WIRD_ITEM_GOAL, 'daily wird goal is reachable');
assert.ok(ADHKAR_STATIC_CATALOG_VERSION >= 2, 'catalog version bumped after the 2026 review');

// Compare the letters of the complete verse to the checked-in Quran source.
// Normalize only orthographic marks/alef forms; never remove actual base letters.
const normalizeVerse = (value: string) => value
  .replace(/ى\u0670/g, 'ى').replace(/\u0670/g, 'ا').replace(/ئ|\u0654/g, 'ء').replace(/ى/g, 'ي')
  .normalize('NFD')
  .replace(/[\u064b-\u065f\u0670\u06d6-\u06ed\u0640\u200c-\u200f\ufeff]/g, '')
  .replace(/\u0671/g, 'ا').replace(/\s+/g, ' ').replace(/[^\u0621-\u064a ]/g, '').replace(/\s+/g, ' ').trim()
  .replace(/(^| )هاذا(?= |$)/g, '$1هذا');
const source = JSON.parse(readFileSync('prisma/data/quran-uthmani.json', 'utf8'));
const canonical = source.surahs.find((s: any) => s.number === 2).ayahs.find((a: any) => a.numberInSurah === 255).text;
const withoutIntroduction = AYAT_AL_KURSI.slice(AYAT_AL_KURSI.indexOf('. ') + 2);
assert.equal(normalizeVerse(withoutIntroduction), normalizeVerse(canonical), 'Ayat al-Kursi letters must match Quran 2:255');
assert.ok(AYAT_AL_KURSI.includes('يَعْلَمُ مَا بَيْنَ أَيْدِيهِمْ'));
assert.ok(ADHKAR_STATIC_CATALOG_VERSION >= 4, 'corrected text must invalidate the older offline pack');
const kursiCopies = Object.values(ADHKAR_CATALOG_ITEMS).flat().filter(i => i.textAr.includes('كُرْسِيُّهُ'));
assert.equal(kursiCopies.length, 6);
assert.ok(kursiCopies.every(i => i.textAr === AYAT_AL_KURSI));

const verseText = (surah: number, ayah: number): string => source.surahs.find((s: any) => s.number === surah)
  .ayahs.find((a: any) => a.numberInSurah === ayah).text;
const surahText = (number: number): string => {
  const text = source.surahs.find((s: any) => s.number === number).ayahs.map((a: any) => a.text).join(' ');
  return normalizeVerse(text).replace(/^بسم الله الرحمان الرحيم /, '').replace(/^بسم الله الرحمن الرحيم /, '');
};
assert.equal(normalizeVerse(MUAWIDHAT), [112, 113, 114].map(surahText).join(' '),
  'The three protection surahs must match their complete Quran source');
const excerpts: Array<[string, number, number[]]> = [
  ['سورة طه', 20, [114]], ['سورة المؤمنون', 23, [29]], ['سورة الزخرف', 43, [13, 14]],
];
for (const [reference, surah, ayahs] of excerpts) {
  const items = Object.values(ADHKAR_CATALOG_ITEMS).flat().filter(i => i.referenceAr.startsWith(reference));
  assert.equal(items.length, 1, `${reference}: exactly one expected excerpt`);
  const full = normalizeVerse(ayahs.map(ayah => verseText(surah, ayah)).join(' '));
  assert.ok(` ${full} `.includes(` ${normalizeVerse(items[0].textAr)} `), `${reference}: ${normalizeVerse(items[0].textAr)} must occur in ${full}`);
}
const referenceQuote = Object.values(ADHKAR_CATALOG_ITEMS).flat()
  .find(i => i.referenceAr.includes('سورة محمد 19'))?.referenceAr.match(/﴿([^﴾]+)﴾/u)?.[1];
assert.ok(referenceQuote, 'Quran quotation in the reference must remain explicitly identified');
assert.ok(` ${normalizeVerse(verseText(47, 19))} `.includes(` ${normalizeVerse(referenceQuote)} `),
  'Quran quotation in the reference matches Muhammad 47:19');

const removals = ADHKAR_CORRECTIONS_2026.filter((rule) => rule.remove).length;
assert.equal(removals, 22);
const ADDED_2026_11 = 16; // morning and evening additions, migration 20261112090000
const EXPANSION_2026_11 = 62; // new categories and appended items, migration 20261112100100
const DEDUPED_2026_12 = 3; // repeated morning/evening items merged or removed, migration 20261213090000
assert.equal(total - ADDED_2026_11 - EXPANSION_2026_11 + DEDUPED_2026_12 + removals, 115, 'legacy catalog minus reviewed removals plus the 2026-11 additions');

// 2026-11 additions: wording copied from the narration. Bukhari/Muslim items are re-checked here against the pinned
// editions; the Sunan items were checked against pinned fawazahmed0 editions when added (hashes in the review doc).
const all = Object.values(ADHKAR_CATALOG_ITEMS).flat();
for (const [needle, collection, number] of [['البخاري (6306)', 'bukhari', 6306], ['مسلم (2726)', 'muslim', 2726], ['البخاري (3293)', 'bukhari', 3293]] as const) {
  const items = all.filter(i => i.referenceAr.includes(needle));
  assert.ok(items.length >= 1, needle);
  for (const item of items) assert.ok(findSahihPhrase(collection, item.textAr).some(m => m.number === number), `${needle}: text must be verbatim`);
}
// Expansion (catalog version 6): every item citing a numbered al-Bukhari or Muslim narration is re-checked verbatim.
const sahihRef = /(البخاري|مسلم) \((\d+)\)/gu;
let sahihChecked = 0;
for (const key of ['WAKING_UP', 'ADHAN', 'HOME', 'TOILET', 'DISTRESS', 'FASTING', 'WEATHER', 'DAILY_SITUATIONS', 'COMPREHENSIVE_DUA'] as const) {
  for (const item of ADHKAR_CATALOG_ITEMS[key]) {
    const refs = [...item.referenceAr.matchAll(sahihRef)];
    if (refs.length === 0) continue;
    // The dhikr itself, or the narration quoted in the benefit when the dhikr is the act the narration describes.
    const candidates = [item.textAr, ...[...(item.benefitAr ?? '').matchAll(/«([^»]+)»/gu)].map(m => m[1]!)];
    const ok = refs.some(([, book, num]) => candidates.some(text => findSahihPhrase(book === 'البخاري' ? 'bukhari' : 'muslim', text).some(m => m.number === Number(num))));
    assert.ok(ok, `${key}: ${item.referenceAr} must contain the text verbatim`);
    sahihChecked += 1;
  }
}
const appended: Array<[AdhkarCategoryKey, number]> = [['BEFORE_SLEEP', 7], ['AFTER_PRAYER', 9], ['ENTERING_MOSQUE', 9], ['FOOD', 3], ['TRAVEL', 5], ['SICK', 7]];
for (const [key, from] of appended) {
  for (const item of ADHKAR_CATALOG_ITEMS[key].slice(from)) {
    const refs = [...item.referenceAr.matchAll(sahihRef)];
    if (refs.length === 0) continue;
    // The dhikr itself, or the narration quoted in the benefit when the dhikr is the act the narration describes.
    const candidates = [item.textAr, ...[...(item.benefitAr ?? '').matchAll(/«([^»]+)»/gu)].map(m => m[1]!)];
    const ok = refs.some(([, book, num]) => candidates.some(text => findSahihPhrase(book === 'البخاري' ? 'bukhari' : 'muslim', text).some(m => m.number === Number(num))));
    assert.ok(ok, `${key}: ${item.referenceAr} must contain the text verbatim`);
    sahihChecked += 1;
  }
}
assert.ok(sahihChecked >= 35, `expected the expansion's Sahihayn items to be checked, got ${sahihChecked}`);
const kahf = all.filter(i => i.referenceAr === 'سورة الكهف 39');
assert.equal(kahf.length, 1);
assert.ok(` ${normalizeVerse(verseText(18, 39))} `.includes(` ${normalizeVerse(kahf[0]!.textAr)} `), 'al-Kahf 39 excerpt');
const nur = all.find(i => i.referenceAr.includes('سورة النور 61'))?.benefitAr?.match(/﴿([^﴾]+)﴾/u)?.[1];
assert.ok(nur && ` ${normalizeVerse(verseText(24, 61))} `.includes(` ${normalizeVerse(nur)} `), 'an-Nur 61 quotation');
assert.ok(ADHKAR_STATIC_CATALOG_VERSION >= 6, 'expansion must invalidate the older offline pack');

const baqarahEnd = all.filter(i => i.referenceAr.startsWith('آخر آيتين من سورة البقرة'));
assert.equal(baqarahEnd.length, 1);
assert.equal(normalizeVerse(baqarahEnd[0]!.textAr), normalizeVerse(`${verseText(2, 285)} ${verseText(2, 286)}`), 'al-Baqarah 285-286 verbatim');
assert.ok(ADHKAR_STATIC_CATALOG_VERSION >= 5, 'added items must invalidate the older offline pack');
assert.ok(ADHKAR_STATIC_CATALOG_VERSION >= 8, 'the 2026-12 dedupe must invalidate the older offline pack');

// 2026-12 dedupe: no item repeats another inside the morning or evening list, including a short form that is the
// start of a longer item ("سبحان الله وبحمده" next to "سبحان الله وبحمده، سبحان الله العظيم"), and the
// 10-times and 100-times "لا إله إلا الله وحده" are one 100-times item carrying both virtues.
for (const key of ['MORNING', 'EVENING'] as const) {
  const list = ADHKAR_CATALOG_ITEMS[key];
  for (const a of list) for (const b of list) {
    if (a !== b) assert.ok(!textMatchesPrefix(b.textAr, a.textAr), `${key}: #${a.orderInCategory} repeats the start of #${b.orderInCategory}`);
  }
}
const morningTahlil = ADHKAR_CATALOG_ITEMS.MORNING.filter(i => textMatchesPrefix(i.textAr, 'لا إله إلا الله وحده لا شريك له'));
assert.equal(morningTahlil.length, 1, 'MORNING: one tahlil item');
assert.equal(morningTahlil[0]!.repeatCount, 100);
assert.ok(morningTahlil[0]!.benefitAr!.includes('عشر مرات') && normalizeVerse(morningTahlil[0]!.benefitAr!).includes('عشر رقاب'), 'MORNING tahlil keeps both virtues');
for (const key of ['MORNING', 'EVENING'] as const) {
  assert.ok(ADHKAR_CATALOG_ITEMS[key].some(i => i.referenceAr.startsWith('سيد الاستغفار')), `${key}: sayyid al-istighfar`);
  assert.ok(ADHKAR_CATALOG_ITEMS[key].filter(i => i.referenceAr.includes('ضعّف الألباني')).length === 2, `${key}: graded references stated`);
}

assert.ok(textMatchesPrefix('لَا إِلَٰهَ إِلَّا اللَّهُ', 'لا إله إلا الله'), 'dagger alef spelling matches');
assert.ok(!textMatchesPrefix('سُبْحَانَ اللَّهِ', 'الحمد لله'));

console.log(`adhkar catalog tests: ALL PASSED (${keys.length} categories, ${total} items)`);

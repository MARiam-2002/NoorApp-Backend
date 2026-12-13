/**
 * Morning and evening adhkar as catalog version 7 held them (20 and 19 items), rebuilt from today's catalog by
 * putting back the items that migration 20261213090000 merged or removed. Used by the migration tests that end at
 * version 7 or start from it.
 */
import { ADHKAR_CATALOG_ITEMS } from '../../src/shared/data/adhkar-catalog';

export type Version7Item = { textAr: string; repeatCount: number; referenceAr: string; benefitAr: string | null; orderInCategory: number; newOrder: number | null };

/** Version 7 rows the dedupe removes, with the version 8 position of the item that replaces them. */
export const REMOVED_IN_VERSION_8 = {
  MORNING: [
    { order: 15, text: 'لَا إِلَهَ إِلَّا اللَّهُ وَحْدَهُ لَا شَرِيكَ لَهُ، لَهُ الْمُلْكُ وَلَهُ الْحَمْدُ وَهُوَ عَلَى كُلِّ شَيْءٍ قَدِيرٌ', repeat: 10, into: 15 },
    { order: 17, text: 'سُبْحَانَ اللَّهِ وَبِحَمْدِهِ', repeat: 100, into: 16 },
  ],
  EVENING: [{ order: 16, text: 'سُبْحَانَ اللَّهِ وَبِحَمْدِهِ', repeat: 100, into: 16 }],
} as const;
export const VERSION_7_TAHLIL_BENEFIT = 'من قالها «فِي يَوْمٍ مِائَةَ مَرَّةٍ، كَانَتْ لَهُ عَدْلَ عَشْرِ رِقَابٍ، وَكُتِبَتْ لَهُ مِائَةُ حَسَنَةٍ، وَمُحِيَتْ عَنْهُ مِائَةُ سَيِّئَةٍ، وَكَانَتْ لَهُ حِرْزًا مِنَ الشَّيْطَانِ يَوْمَهُ ذَلِكَ حَتَّى يُمْسِيَ، وَلَمْ يَأْتِ أَحَدٌ بِأَفْضَلَ مِمَّا جَاءَ بِهِ، إِلاَّ أَحَدٌ عَمِلَ أَكْثَرَ مِنْ ذَلِكَ»';

const REMOVED_BENEFIT = {
  'MORNING-15': 'من قالها عشر مرات كان كمن أعتق أربعة أنفس من ولد إسماعيل (رواه البخاري ومسلم)',
  'MORNING-17': 'من قالها مئة مرة حُطَّتْ خَطَايَاهُ وَإِنْ كَانَتْ مِثْلَ زَبَدِ الْبَحْرِ',
  'EVENING-16': 'من قالها مائة مرة حُطَّت خطاياه وإن كانت مثل زبد البحر (رواه البخاري ومسلم)',
} as Record<string, string>;

/** Version 7 list of a category, in order. */
export function adhkarVersion7(key: 'MORNING' | 'EVENING'): Version7Item[] {
  const rows: Version7Item[] = ADHKAR_CATALOG_ITEMS[key].map(i => ({ textAr: i.textAr, repeatCount: i.repeatCount, referenceAr: i.referenceAr, benefitAr: i.benefitAr, orderInCategory: 0, newOrder: i.orderInCategory }));
  if (key === 'MORNING') rows[14] = { ...rows[14]!, benefitAr: VERSION_7_TAHLIL_BENEFIT };
  for (const r of REMOVED_IN_VERSION_8[key]) {
    rows.splice(r.order - 1, 0, { textAr: r.text, repeatCount: r.repeat, referenceAr: 'رواه البخاري ومسلم', benefitAr: REMOVED_BENEFIT[`${key}-${r.order}`]!, orderInCategory: 0, newOrder: null });
  }
  return rows.map((r, i) => ({ ...r, orderInCategory: i + 1 }));
}



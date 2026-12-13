-- Morning and evening adhkar: remove repeated items (catalog version 8).
-- MORNING: "لا إله إلا الله وحده..." appeared twice (10 times and 100 times); it is now one 100-times item that carries
-- both virtues. "سبحان الله وبحمده" on its own repeated the start of "سبحان الله وبحمده، سبحان الله العظيم" and is
-- removed. EVENING: the same lone "سبحان الله وبحمده" is removed. 20 → 18 morning and 19 → 18 evening items.
-- Users who saved a removed item as a favorite get the item it was merged into (or the longer item it repeated) saved
-- instead; past daily completions keep their counts and lose only the item link (onDelete SetNull).
-- Rows are matched by position, exact text and repeat count. An empty database or one already updated is left alone;
-- any other state aborts instead of guessing.
DO $migration$
DECLARE
  morning_id TEXT;
  evening_id TEXT;
  morning_count INT;
  evening_count INT;
  m_tahlil10 TEXT;
  m_tahlil100 TEXT;
  m_subhan TEXT;
  m_subhan_azim TEXT;
  e_subhan TEXT;
  e_subhan_azim TEXT;
BEGIN
  SELECT "id" INTO morning_id FROM "dhikr_categories" WHERE "key" = 'MORNING';
  SELECT "id" INTO evening_id FROM "dhikr_categories" WHERE "key" = 'EVENING';
  IF morning_id IS NULL OR evening_id IS NULL THEN
    RETURN;
  END IF;
  SELECT count(*) INTO morning_count FROM "dhikr_items" WHERE "categoryId" = morning_id;
  SELECT count(*) INTO evening_count FROM "dhikr_items" WHERE "categoryId" = evening_id;
  IF (morning_count = 18 AND evening_count = 18) OR (morning_count = 0 AND evening_count = 0) THEN
    RETURN;
  END IF;
  IF morning_count <> 20 OR evening_count <> 19 THEN
    RAISE EXCEPTION 'adhkar dedupe: expected % morning and % evening items, found % and %', 20, 19, morning_count, evening_count;
  END IF;

  SELECT "id" INTO m_tahlil10 FROM "dhikr_items" WHERE "categoryId" = morning_id AND "orderInCategory" = 15 AND "repeatCount" = 10 AND "textAr" = $a$لَا إِلَهَ إِلَّا اللَّهُ وَحْدَهُ لَا شَرِيكَ لَهُ، لَهُ الْمُلْكُ وَلَهُ الْحَمْدُ وَهُوَ عَلَى كُلِّ شَيْءٍ قَدِيرٌ$a$;
  SELECT "id" INTO m_tahlil100 FROM "dhikr_items" WHERE "categoryId" = morning_id AND "orderInCategory" = 16 AND "repeatCount" = 100 AND "textAr" = $a$لاَ إِلَهَ إِلاَّ اللَّهُ وَحْدَهُ لاَ شَرِيكَ لَهُ، لَهُ الْمُلْكُ، وَلَهُ الْحَمْدُ، وَهُوَ عَلَى كُلِّ شَيْءٍ قَدِيرٌ$a$;
  SELECT "id" INTO m_subhan FROM "dhikr_items" WHERE "categoryId" = morning_id AND "orderInCategory" = 17 AND "repeatCount" = 100 AND "textAr" = $a$سُبْحَانَ اللَّهِ وَبِحَمْدِهِ$a$;
  SELECT "id" INTO m_subhan_azim FROM "dhikr_items" WHERE "categoryId" = morning_id AND "orderInCategory" = 18 AND "textAr" = $a$سُبْحَانَ اللَّهِ وَبِحَمْدِهِ، سُبْحَانَ اللَّهِ الْعَظِيمِ$a$;
  SELECT "id" INTO e_subhan FROM "dhikr_items" WHERE "categoryId" = evening_id AND "orderInCategory" = 16 AND "repeatCount" = 100 AND "textAr" = $a$سُبْحَانَ اللَّهِ وَبِحَمْدِهِ$a$;
  SELECT "id" INTO e_subhan_azim FROM "dhikr_items" WHERE "categoryId" = evening_id AND "orderInCategory" = 17 AND "textAr" = $a$سُبْحَانَ اللَّهِ وَبِحَمْدِهِ، سُبْحَانَ اللَّهِ الْعَظِيمِ$a$;
  IF m_tahlil10 IS NULL OR m_tahlil100 IS NULL OR m_subhan IS NULL OR m_subhan_azim IS NULL OR e_subhan IS NULL OR e_subhan_azim IS NULL THEN
    RAISE EXCEPTION 'adhkar dedupe: morning/evening rows do not match catalog version 7';
  END IF;

  -- Favorites follow the removed item to the item that replaces it (a user who saved both keeps one).
  INSERT INTO "adhkar_favorites" ("id", "userId", "itemId", "createdAt")
    SELECT gen_random_uuid()::text, f."userId", m_tahlil100, f."createdAt" FROM "adhkar_favorites" f WHERE f."itemId" = m_tahlil10
    ON CONFLICT ("userId", "itemId") DO NOTHING;
  INSERT INTO "adhkar_favorites" ("id", "userId", "itemId", "createdAt")
    SELECT gen_random_uuid()::text, f."userId", m_subhan_azim, f."createdAt" FROM "adhkar_favorites" f WHERE f."itemId" = m_subhan
    ON CONFLICT ("userId", "itemId") DO NOTHING;
  INSERT INTO "adhkar_favorites" ("id", "userId", "itemId", "createdAt")
    SELECT gen_random_uuid()::text, f."userId", e_subhan_azim, f."createdAt" FROM "adhkar_favorites" f WHERE f."itemId" = e_subhan
    ON CONFLICT ("userId", "itemId") DO NOTHING;

  UPDATE "dhikr_items" SET "benefitAr" = $a$من قالها «فِي يَوْمٍ مِائَةَ مَرَّةٍ، كَانَتْ لَهُ عَدْلَ عَشْرِ رِقَابٍ، وَكُتِبَتْ لَهُ مِائَةُ حَسَنَةٍ، وَمُحِيَتْ عَنْهُ مِائَةُ سَيِّئَةٍ، وَكَانَتْ لَهُ حِرْزًا مِنَ الشَّيْطَانِ يَوْمَهُ ذَلِكَ حَتَّى يُمْسِيَ، وَلَمْ يَأْتِ أَحَدٌ بِأَفْضَلَ مِمَّا جَاءَ بِهِ، إِلاَّ أَحَدٌ عَمِلَ أَكْثَرَ مِنْ ذَلِكَ». ومن قالها عشر مرات كان كمن أعتق أربعة أنفس من ولد إسماعيل (رواه البخاري ومسلم)$a$, "updatedAt" = CURRENT_TIMESTAMP WHERE "id" = m_tahlil100;
  DELETE FROM "dhikr_items" WHERE "id" IN (m_tahlil10, m_subhan, e_subhan);

  UPDATE "dhikr_items" i SET "orderInCategory" = r.n, "updatedAt" = CURRENT_TIMESTAMP
  FROM (SELECT "id", row_number() OVER (PARTITION BY "categoryId" ORDER BY "orderInCategory", "id")::int AS n
        FROM "dhikr_items" WHERE "categoryId" IN (morning_id, evening_id)) r
  WHERE i."id" = r."id" AND i."orderInCategory" <> r.n;

  UPDATE "dhikr_categories" SET "totalItems" = 18, "updatedAt" = CURRENT_TIMESTAMP WHERE "id" IN (morning_id, evening_id);
END
$migration$;

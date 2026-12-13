/**
 * Checks the 2026-12-13 morning/evening dedupe migration in an isolated PostgreSQL schema:
 * a database holding catalog version 7 (20 morning, 19 evening) ends up exactly equal to the catalog, kept rows keep
 * their ids, favorites of removed items move to the item that replaces them, a second run changes nothing, an empty
 * database is left alone, and an unexpected state aborts. All changes are rolled back.
 *
 *   ADHKAR_TEST_DB=true npx tsx scripts/test-adhkar-dedupe-migration.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { ADHKAR_CATALOG_ITEMS } from '../src/shared/data/adhkar-catalog';
import { adhkarVersion7 as version7 } from './lib/adhkar-catalog-v7';

const SQL = readFileSync('prisma/migrations/20261213090000_adhkar_morning_evening_dedupe/migration.sql', 'utf8');

async function main() {
  if (process.env.ADHKAR_TEST_DB !== 'true') {
    console.log('SKIP: set ADHKAR_TEST_DB=true to run the isolated PostgreSQL migration check.');
    return;
  }
  const rollback = new Error('ROLLBACK');
  const schema = 'adhkar_dedupe_' + randomUUID().replace(/-/g, '');
  try {
    await prisma.$transaction(async (tx: any) => {
      await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}", public`);
      await tx.$executeRawUnsafe(`CREATE TABLE "dhikr_categories" ("id" TEXT PRIMARY KEY, "key" TEXT UNIQUE NOT NULL, "totalItems" INT NOT NULL DEFAULT 0, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
      await tx.$executeRawUnsafe(`CREATE TABLE "dhikr_items" ("id" TEXT PRIMARY KEY, "categoryId" TEXT NOT NULL REFERENCES "dhikr_categories"("id") ON DELETE CASCADE, "orderInCategory" INT NOT NULL,
        "textAr" TEXT NOT NULL, "repeatCount" INT NOT NULL, "referenceAr" TEXT, "benefitAr" TEXT, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
      await tx.$executeRawUnsafe(`CREATE TABLE "adhkar_favorites" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "itemId" TEXT NOT NULL REFERENCES "dhikr_items"("id") ON DELETE CASCADE,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE ("userId", "itemId"))`);
      await tx.$executeRawUnsafe(`CREATE TABLE "daily_dhikr_completions" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "itemId" TEXT REFERENCES "dhikr_items"("id") ON DELETE SET NULL, "countDone" INT NOT NULL)`);

      // 1) Empty database (fresh install): nothing happens.
      await tx.$executeRawUnsafe(SQL);
      assert.equal(Number((await tx.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "dhikr_items"`))[0].n), 0);

      // 2) Database with catalog version 7.
      for (const key of ['MORNING', 'EVENING'] as const) {
        const rows = version7(key);
        await tx.$executeRawUnsafe(`INSERT INTO "dhikr_categories" ("id", "key", "totalItems") VALUES ($1, $2, $3)`, `cat-${key}`, key, rows.length);
        for (const [i, r] of rows.entries()) {
          await tx.$executeRawUnsafe(`INSERT INTO "dhikr_items" ("id", "categoryId", "orderInCategory", "textAr", "repeatCount", "referenceAr", "benefitAr") VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            `v7-${key}-${i + 1}`, `cat-${key}`, i + 1, r.textAr, r.repeatCount, r.referenceAr, r.benefitAr);
        }
      }
      assert.equal(version7('MORNING').length, 20);
      assert.equal(version7('EVENING').length, 19);
      // Favorites: u1 saved only removed items, u2 saved both the 10-times and the 100-times tahlil.
      const fav = (user: string, item: string) => tx.$executeRawUnsafe(`INSERT INTO "adhkar_favorites" ("id", "userId", "itemId") VALUES ($1, $2, $3)`, randomUUID(), user, item);
      await fav('u1', 'v7-MORNING-15'); await fav('u1', 'v7-MORNING-17'); await fav('u1', 'v7-EVENING-16');
      await fav('u2', 'v7-MORNING-15'); await fav('u2', 'v7-MORNING-16'); await fav('u2', 'v7-MORNING-3');
      await tx.$executeRawUnsafe(`INSERT INTO "daily_dhikr_completions" VALUES ('c1', 'u1', 'v7-MORNING-17', 100)`);

      await tx.$executeRawUnsafe(SQL);
      const snapshot = async () => tx.$queryRawUnsafe(`SELECT c."key", i."id", i."orderInCategory", i."textAr", i."repeatCount", i."referenceAr", i."benefitAr"
        FROM "dhikr_items" i JOIN "dhikr_categories" c ON c."id" = i."categoryId" ORDER BY c."key", i."orderInCategory"`) as Promise<any[]>;
      const rows = await snapshot();
      for (const key of ['MORNING', 'EVENING'] as const) {
        const got = rows.filter(r => r.key === key);
        const want = ADHKAR_CATALOG_ITEMS[key];
        assert.equal(got.length, want.length, `${key} count`);
        const kept = version7(key).map((r, i) => ({ id: `v7-${key}-${i + 1}`, newOrder: r.newOrder })).filter(r => r.newOrder !== null);
        got.forEach((r, i) => {
          const w = want[i]!;
          assert.equal(r.orderInCategory, w.orderInCategory);
          assert.equal(r.textAr, w.textAr, `${key} #${i + 1} text`);
          assert.equal(r.repeatCount, w.repeatCount, `${key} #${i + 1} count`);
          assert.equal(r.referenceAr, w.referenceAr, `${key} #${i + 1} reference`);
          assert.equal(r.benefitAr, w.benefitAr, `${key} #${i + 1} benefit`);
          assert.equal(r.id, kept[i]!.id, `${key} #${i + 1} keeps its id`);
        });
        const total = await tx.$queryRawUnsafe(`SELECT "totalItems" FROM "dhikr_categories" WHERE "key" = $1`, key);
        assert.equal(total[0].totalItems, want.length);
      }
      const favs = (await tx.$queryRawUnsafe(`SELECT f."userId", c."key", i."orderInCategory" AS o FROM "adhkar_favorites" f JOIN "dhikr_items" i ON i."id" = f."itemId"
        JOIN "dhikr_categories" c ON c."id" = i."categoryId" ORDER BY 1, 2, 3`) as any[]).map(r => `${r.userId}:${r.key}:${r.o}`);
      assert.deepEqual(favs, ['u1:EVENING:16', 'u1:MORNING:15', 'u1:MORNING:16', 'u2:MORNING:3', 'u2:MORNING:15'], 'favorites follow the merged items');
      const completion = await tx.$queryRawUnsafe(`SELECT "itemId", "countDone" FROM "daily_dhikr_completions" WHERE "id" = 'c1'`);
      assert.deepEqual(completion[0], { itemId: null, countDone: 100 }, 'past completions keep their count');

      // 3) Second run: no change.
      await tx.$executeRawUnsafe(SQL);
      assert.deepEqual(await snapshot(), rows);

      // 4) Unexpected state aborts instead of guessing.
      await tx.$executeRawUnsafe(`DELETE FROM "dhikr_items" WHERE "categoryId" = 'cat-EVENING' AND "orderInCategory" = 18`);
      await assert.rejects(tx.$executeRawUnsafe(SQL), /expected 20 morning and 19 evening/);
      console.log('Adhkar dedupe migration checks passed: empty DB untouched, 20/19 → 18/18 equal to the catalog, ids kept, favorites moved, idempotent, unexpected state aborts. Rolled back.');
      throw rollback;
    }, { timeout: 60000 });
  } catch (e) {
    if (e !== rollback) throw e;
  } finally {
    await prisma.$disconnect();
  }
}
main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });

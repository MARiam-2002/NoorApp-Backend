import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { setPrayerForDay, togglePrayer } from '../src/services/journey.service';
import { localDayKeyForTimezone } from '../src/shared/utils/user-local-date';

/** Marks made offline are filed on the day they were made, never on the day they were sent. Mock DB only. */
async function main() {
  const original = {
    user: prisma.user.findUnique,
    upsert: prisma.prayerCompletion.upsert,
    remove: prisma.prayerCompletion.deleteMany,
    many: prisma.prayerCompletion.findMany,
  };
  const timezone = 'Africa/Cairo';
  const dayAgo = (days: number) => localDayKeyForTimezone(timezone, new Date(Date.now() - days * 86_400_000));
  const marks = new Set<string>();
  const id = (date: Date, prayer: string) => `${date.toISOString().slice(0, 10)} ${prayer}`;
  try {
    prisma.user.findUnique = (async () => ({ timezone })) as any;
    prisma.prayerCompletion.upsert = (async ({ create }: any) => marks.add(id(create.date, create.prayer))) as any;
    prisma.prayerCompletion.deleteMany = (async ({ where }: any) => marks.delete(id(where.date, where.prayer))) as any;
    prisma.prayerCompletion.findMany = (async ({ where }: any) =>
      [...marks].filter(m => m.startsWith(where.date.toISOString().slice(0, 10))).map(m => ({ prayer: m.split(' ')[1], completedAt: null }))) as any;

    const late = await setPrayerForDay('u', dayAgo(1), 'ISHA', true);
    assert.equal(late.date, dayAgo(1));
    assert.equal(late.prayers.completed, 1);
    assert.deepEqual([...marks], [`${dayAgo(1)} ISHA`], 'last night is not recorded as today');

    await setPrayerForDay('u', dayAgo(1), 'isha', true);
    assert.equal(marks.size, 1, 'sending the same mark twice changes nothing');
    await setPrayerForDay('u', dayAgo(1), 'ISHA', false);
    assert.equal(marks.size, 0);

    await togglePrayer('u', 'FAJR');
    assert.deepEqual([...marks], [`${dayAgo(0)} FAJR`], 'the ordinary mark still uses today');

    await assert.rejects(setPrayerForDay('u', dayAgo(-1), 'FAJR', true), /last 7 days/);
    await assert.rejects(setPrayerForDay('u', dayAgo(8), 'FAJR', true), /last 7 days/);
    await assert.rejects(setPrayerForDay('u', dayAgo(1), 'WITR', true), /Invalid prayer key/);
    console.log('Late prayer marks passed: own day, idempotent, 7-day window. Mock DB.');
  } finally {
    prisma.user.findUnique = original.user;
    prisma.prayerCompletion.upsert = original.upsert;
    prisma.prayerCompletion.deleteMany = original.remove;
    prisma.prayerCompletion.findMany = original.many;
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });

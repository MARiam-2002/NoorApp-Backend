import { getExcusedDayKeys } from './prayer-excuse.service';
import { localMidnight } from './reading-plan.service';
import { getReadingGoal } from './reading-goal.service';
import { creditContinuityDay, prepareReadingContinuity } from './continuity.service';
import type { ChallengeType } from '@prisma/client';

import { ErrorCodes, HttpStatus } from '../config';
import { AppError } from '../lib/errors';
import { prisma } from '../lib/prisma';
import { charityExperience, getZakatHomeTile } from './zakat.service';
import { getDailyQuranGoal } from './quran-daily-goal.service';
import { personalizeChallengeTemplate } from '../shared/utils/challenge-personalize';
import { calendarDayOfYear, dateOnlyFromDayKey, getUserLocalCalendarDay } from '../shared/utils/user-local-date';
import { dailyChallengeProgress } from '../utils/challenge';
import {
  FALLBACK_CHALLENGE,
} from '../shared/constants/fallbacks';
import {
  DEFAULT_SADAQAH_GOAL_EGP,
  SADAQAH_CATEGORIES,
  SADAQAH_CURRENCY,
  SADAQAH_CURRENCY_LABEL_AR,
  SADAQAH_CURRENCY_LABEL_EN,
  SADAQAH_FEATURED_BANNER,
  SADAQAH_GOAL_CAPTION_AR,
  SADAQAH_GOAL_CAPTION_EN,
  SADAQAH_GOAL_MAX_EGP,
  SADAQAH_GOAL_MIN_EGP,
  SADAQAH_TRACKING_ONLY_NOTE_EN,
  normalizeSadaqahCategoryId,
  normalizeSadaqahGoal,
  sadaqahProgressPercent,
  type SadaqahCategoryId,
} from '../shared/constants/sadaqah';
import {
  getDailyChallengeTemplateWithFallback,
} from './daily-content.service';
import { parsePrayerKey } from '../shared/utils/prayer-names';
import { applyJourneyAdhkarToDhikrLedger, syncJourneyAdhkarFromDhikr } from './adhkar.service';
import { getJourneyLevelProgress } from '../shared/constants/journey-levels';

type SadaqahBreakdown = Partial<Record<SadaqahCategoryId, number>>;

function parseSadaqahBreakdown(raw: unknown): SadaqahBreakdown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: SadaqahBreakdown = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const category = normalizeSadaqahCategoryId(key);
    const amount = Number(value);
    if (category && Number.isFinite(amount) && amount >= 0) {
      out[category] = amount;
    }
  }
  return out;
}

export async function getUserSadaqahGoal(userId: string): Promise<number> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { sadaqahGoal: true },
  });
  return normalizeSadaqahGoal(user?.sadaqahGoal, DEFAULT_SADAQAH_GOAL_EGP);
}

function buildSadaqahPayload(
  amount: number,
  date: Date,
  breakdown?: SadaqahBreakdown,
  category?: SadaqahCategoryId,
  goal: number = DEFAULT_SADAQAH_GOAL_EGP,
) {
  const percent = sadaqahProgressPercent(amount, goal);
  return {
    /** Existing Flutter contract field — keep forever. */
    sadaqahAmount: amount,
    amount,
    goal,
    percent,
    currency: SADAQAH_CURRENCY,
    currencyLabelAr: SADAQAH_CURRENCY_LABEL_AR,
    currencyLabelEn: SADAQAH_CURRENCY_LABEL_EN,
    date: date.toISOString().slice(0, 10),
    ...(category ? { category } : {}),
    ...(breakdown && Object.keys(breakdown).length > 0 ? { breakdown } : {}),
  };
}

const VALID_PRAYER_KEYS = ['FAJR', 'DHUHR', 'ASR', 'MAGHRIB', 'ISHA'] as const;
type ValidPrayerKey = typeof VALID_PRAYER_KEYS[number];

const PRAYER_META: Record<ValidPrayerKey, {
  order: number;
  nameAr: string;
  nameEn: string;
  timeHintAr: string;
  timeHintEn: string;
}> = {
  FAJR: {
    order: 1,
    nameAr: 'الفجر',
    nameEn: 'Fajr',
    timeHintAr: 'قبل شروق الشمس',
    timeHintEn: 'Before sunrise',
  },
  DHUHR: {
    order: 2,
    nameAr: 'الظهر',
    nameEn: 'Dhuhr',
    timeHintAr: 'بعد زوال الشمس',
    timeHintEn: 'After midday',
  },
  ASR: {
    order: 3,
    nameAr: 'العصر',
    nameEn: 'Asr',
    timeHintAr: 'بعد الظهر',
    timeHintEn: 'Afternoon',
  },
  MAGHRIB: {
    order: 4,
    nameAr: 'المغرب',
    nameEn: 'Maghrib',
    timeHintAr: 'عند غروب الشمس',
    timeHintEn: 'At sunset',
  },
  ISHA: {
    order: 5,
    nameAr: 'العشاء',
    nameEn: 'Isha',
    timeHintAr: 'بعد مغيب الشفق',
    timeHintEn: 'After twilight',
  },
};

async function getOrCreateToday(userId: string, date?: Date) {
  const resolved = date ?? (await getUserLocalCalendarDay(userId)).date;
  return prisma.dailyProgress.upsert({
    where: { userId_date: { userId, date: resolved } },
    create: { userId, date: resolved },
    update: {},
  });
}

const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Days that count in «سلسلة الحسنات»: Quran read, morning/evening adhkar or the daily wird done, or a prayer marked.
 * Opening the app creates an empty DailyProgress row, which is not a deed and never counts.
 */
export async function getActiveDayKeys(userId: string, from: Date, to: Date): Promise<Set<string>> {
  const [rows, prayers] = await Promise.all([
    prisma.dailyProgress.findMany({
      where: { userId, date: { gte: from, lte: to } },
      select: { date: true, quranPagesRead: true, morningAdhkarCompleted: true, eveningAdhkarCompleted: true, adhkarCompleted: true },
    }),
    prisma.prayerCompletion.findMany({ where: { userId, date: { gte: from, lte: to } }, select: { date: true } }),
  ]);
  const active = new Set<string>();
  for (const r of rows) {
    if (r.quranPagesRead > 0 || r.morningAdhkarCompleted || r.eveningAdhkarCompleted || r.adhkarCompleted) active.add(dayKey(r.date));
  }
  for (const p of prayers) active.add(dayKey(p.date));
  return active;
}

/**
 * Consecutive active days ending today, or ending yesterday while today has no deed yet
 * (the streak stays alive until the day is over).
 */
export function streakFromActiveDays(active: Set<string>, today: Date): { days: number; todayActive: boolean; endDate: string | null } {
  const todayActive = active.has(dayKey(today));
  const cursor = new Date(today);
  if (!todayActive) cursor.setUTCDate(cursor.getUTCDate() - 1);
  const end = dayKey(cursor);
  let days = 0;
  while (active.has(dayKey(cursor))) {
    days += 1;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return { days, todayActive, endDate: days > 0 ? end : null };
}

export async function getTodayJourney(userId: string) {
  const [today, readingGoal] = await Promise.all([getTodayJourneyLegacy(userId), getReadingGoal(userId)]);
  const readingTasks=today.tasks.map(t=>t.key==='quran'?{...t,captionAr:`${readingGoal.completed} / ${readingGoal.target} ${readingGoal.unit==='VERSE'?'آية':'صفحة'}`,captionEn:`${readingGoal.completed} / ${readingGoal.target} ${readingGoal.unit==='VERSE'?'verses':'pages'}`,done:readingGoal.done,progress:readingGoal.percent/100}:t);
  const readingJourney={percent:today.prayers.excused?Math.round((readingGoal.percent+today.adhkar.percent)/2):Math.round((readingGoal.percent+today.prayers.percent+today.adhkar.percent)/3),completedCategories:readingTasks.filter(t=>t.done).length,totalCategories:3};
  return { ...today, readingGoal,readingTasks,readingJourney };
}
async function getTodayJourneyLegacy(userId: string) {
  const { date } = await getUserLocalCalendarDay(userId);
  // Align DailyProgress adhkar flags with Azkar item completions (same source of truth).
  await syncJourneyAdhkarFromDhikr(userId, date).catch(() => undefined);
  const progress = await getOrCreateToday(userId, date);

  let prayersCompletedRows: Array<{ prayer: any }> = [];
  let prayersCompleted = 0;
  try {
    prayersCompletedRows = await prisma.prayerCompletion.findMany({
      where: { userId, date },
      select: { prayer: true, completedAt: true },
    });
    prayersCompleted = prayersCompletedRows.length;
  } catch {
    // table may not exist yet
  }

  const completedPrayerKeys = new Set(
    prayersCompletedRows.map((r) => String(r.prayer).toUpperCase()),
  );

  const detailedPrayers = VALID_PRAYER_KEYS.map((key) => {
    const meta = PRAYER_META[key];
    const completed = completedPrayerKeys.has(key);
    const row = prayersCompletedRows.find((r) => String(r.prayer).toUpperCase() === key);
    return {
      key,
      order: meta.order,
      nameAr: meta.nameAr,
      nameEn: meta.nameEn,
      timeHintAr: meta.timeHintAr,
      timeHintEn: meta.timeHintEn,
      completed,
      completedAt: completed && 'completedAt' in (row ?? {}) ? (row as any).completedAt : null,
    };
  });

  const totalPrayers = 5;
  const dailyQuranGoal = await getDailyQuranGoal(userId, progress.quranPagesRead);
  const quranGoal = dailyQuranGoal.pagesTarget;
  const sadaqahGoal = await getUserSadaqahGoal(userId);

  const quranProgress = quranGoal > 0 ? Math.min(1, progress.quranPagesRead / quranGoal) : 1;
  const prayerProgress = prayersCompleted / totalPrayers;
  const morningCompleted = progress.morningAdhkarCompleted;
  const eveningCompleted = progress.eveningAdhkarCompleted;
  const overallAdhkar = morningCompleted && eveningCompleted;
  const adhkarPercent = Math.round(((morningCompleted ? 1 : 0) + (eveningCompleted ? 1 : 0)) / 2 * 100);
  const sadaqahAmount = Number(progress.sadaqahAmount);
  const sadaqahProgress = sadaqahGoal > 0 ? Math.min(1, sadaqahAmount / sadaqahGoal) : 0;

  const quranPercent = Math.round(quranProgress * 100);
  const prayerPercent = Math.round(prayerProgress * 100);
  const sadaqahPercent = Math.round(sadaqahProgress * 100);

  const tasks = [
    {
      key: 'quran',
      titleAr: 'قراءة القرآن',
      titleEn: 'Quran Reading',
      captionAr: 'صفحات اليوم: ' + progress.quranPagesRead + ' / ' + quranGoal,
      captionEn: 'Today pages: ' + progress.quranPagesRead + ' / ' + quranGoal,
      labelAr: 'القرآن',
      labelEn: 'Quran',
      done: quranProgress >= 1,
      progress: Math.round(quranProgress * 100) / 100,
    },
    {
      key: 'prayer',
      titleAr: 'الصلوات',
      titleEn: 'Prayers',
      captionAr: 'أتممت ' + prayersCompleted + ' من أصل ' + totalPrayers + ' صلوات',
      captionEn: 'Completed ' + prayersCompleted + ' of ' + totalPrayers + ' prayers',
      labelAr: 'الصلوات',
      labelEn: 'Prayers',
      done: prayersCompleted >= totalPrayers,
      progress: Math.round(prayerProgress * 100) / 100,
      completed: prayersCompleted,
      total: totalPrayers,
    },
    {
      key: 'adhkar',
      titleAr: 'الأذكار',
      titleEn: 'Adhkar',
      captionAr: morningCompleted && eveningCompleted
        ? 'تم أذكار الصباح والمساء ✓'
        : morningCompleted
          ? 'تم أذكار الصباح — باقي أذكار المساء'
          : eveningCompleted
            ? 'تم أذكار المساء — باقي أذكار الصباح'
            : 'باقي أذكار الصباح والمساء',
      captionEn: morningCompleted && eveningCompleted
        ? 'Morning & Evening adhkar complete ✓'
        : morningCompleted
          ? 'Morning done — Evening remaining'
          : eveningCompleted
            ? 'Evening done — Morning remaining'
            : 'Morning & Evening remaining',
      labelAr: 'الأذكار',
      labelEn: 'Adhkar',
      done: overallAdhkar,
      progress: Math.round((((morningCompleted ? 1 : 0) + (eveningCompleted ? 1 : 0)) / 2) * 100) / 100,
      completed: overallAdhkar,
    },
    {
      key: 'sadaqah',
      titleAr: 'الصدقة',
      titleEn: 'Sadaqah',
      captionAr: sadaqahAmount > 0
        ? 'صدقة اليوم: ' + sadaqahAmount + ' جنيه'
        : 'صدقة اليوم: 0 جنيه — هدف ' + sadaqahGoal,
      captionEn: sadaqahAmount > 0
        ? 'Today sadaqah: ' + sadaqahAmount + ' EGP'
        : 'Today sadaqah: 0 EGP — target ' + sadaqahGoal,
      labelAr: 'الصدقة',
      labelEn: 'Sadaqah',
      done: sadaqahAmount > 0,
      amount: sadaqahAmount,
      progress: Math.round(sadaqahProgress * 100) / 100,
    },
  ];

  // Excuse mode: prayers are paused today, so the day's overall percent uses Quran + Adhkar only.
  const todayKey = date.toISOString().slice(0, 10);
  const prayersExcused = (await getExcusedDayKeys(userId, todayKey, todayKey, todayKey)).has(todayKey);
  const adhkarHalfProgress = ((morningCompleted ? 1 : 0) + (eveningCompleted ? 1 : 0)) / 2;
  const overallPercent = prayersExcused
    ? Math.round(((quranProgress + adhkarHalfProgress) / 2) * 100)
    : Math.round(((quranProgress + prayerProgress + adhkarHalfProgress) / 3) * 100);
  const prayerTask = tasks.find(t => t.key === 'prayer') as Record<string, unknown> | undefined;
  if (prayerTask) prayerTask.excused = prayersExcused;

  let points = 0;
  let streakDays = 0;
  let streakTodayActive = false;
  let levelProgress = getJourneyLevelProgress(0);
  let streakDaysCompleted: Array<{ date: string; completed: boolean; index: number }> = [];
  let streakDisplayDays: Array<{
    date: string;
    completed: boolean;
    inCurrentStreak: boolean;
    index: number;
  }> = [];
  let dailyChallenge: any = null;
  let badges: Array<{
    id: string;
    key: string;
    titleAr: string;
    titleEn: string;
    earned: boolean;
    earnedAt: string | null;
  }> = [];
  try {
    const challengeDate = (await getUserLocalCalendarDay(userId)).date;
    const dayOfYear = calendarDayOfYear(challengeDate);
    const year = challengeDate.getUTCFullYear();
    const historyFrom = new Date(date);
    historyFrom.setUTCDate(historyFrom.getUTCDate() - 400);
    const [user, activeDays, challengeTemplate, challengeCompletion] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId }, select: { points: true, level: true, createdAt: true } }),
      getActiveDayKeys(userId, historyFrom, date),
      getDailyChallengeTemplateWithFallback(dayOfYear).catch(() => null),
      prisma.challengeCompletion.findUnique({
        where: { userId_year_dayOfYear: { userId, year, dayOfYear } },
      }).catch(() => null),
    ]);
    points = user?.points ?? 0;
    levelProgress = getJourneyLevelProgress(points);
    // Keep User.level aligned with points-derived ladder (profile + Journey screen).
    if ((user?.level ?? 1) !== levelProgress.level) {
      await prisma.user.update({
        where: { id: userId },
        data: { level: levelProgress.level },
      }).catch(() => undefined);
    }

    const streak = streakFromActiveDays(activeDays, date);
    streakDays = streak.days;
    streakTodayActive = streak.todayActive;
    const streakEnd = streak.endDate ? new Date(`${streak.endDate}T00:00:00.000Z`) : null;

    // Checkmarks for "سلسلة الحسنات" — one entry per consecutive streak day (newest last).
    const streakCap = Math.min(streakDays, 30);
    for (let i = streakCap - 1; i >= 0 && streakEnd; i -= 1) {
      const d = new Date(streakEnd);
      d.setUTCDate(d.getUTCDate() - i);
      streakDaysCompleted.push({
        date: dayKey(d),
        completed: true,
        index: streakCap - i,
      });
    }

    // Fixed 10-slot row matching the Journey mock (filled vs empty circles).
    const displayWindow = 10;
    const streakFromKey = streakEnd ? (() => { const d = new Date(streakEnd); d.setUTCDate(d.getUTCDate() - (streakDays - 1)); return dayKey(d); })() : null;
    for (let i = displayWindow - 1; i >= 0; i -= 1) {
      const d = new Date(date);
      d.setUTCDate(d.getUTCDate() - i);
      const dateStr = dayKey(d);
      const completed = activeDays.has(dateStr);
      const inCurrentStreak = Boolean(streakFromKey && streak.endDate && dateStr >= streakFromKey && dateStr <= streak.endDate);
      streakDisplayDays.push({
        date: dateStr,
        completed,
        inCurrentStreak,
        index: displayWindow - i,
      });
    }

    const challengeTemplateSafe = personalizeChallengeTemplate(challengeTemplate ?? FALLBACK_CHALLENGE, quranGoal);
    const challengeType = (challengeTemplateSafe.type ?? FALLBACK_CHALLENGE.type) as ChallengeType;
    const challengeProgress = dailyChallengeProgress(
      challengeType,
      challengeTemplateSafe.targetValue ?? FALLBACK_CHALLENGE.targetValue,
      {
        quranPagesRead: progress.quranPagesRead,
        adhkarCompleted: overallAdhkar,
        sadaqahAmount: Number(progress.sadaqahAmount),
      },
      [...completedPrayerKeys] as unknown as any[],
    );
    dailyChallenge = {
      type: challengeType,
      dayOfYear,
      titleAr: challengeTemplateSafe.titleAr ?? FALLBACK_CHALLENGE.titleAr,
      titleEn: challengeTemplateSafe.titleEn ?? FALLBACK_CHALLENGE.titleEn,
      descriptionAr: challengeTemplateSafe.descriptionAr ?? FALLBACK_CHALLENGE.descriptionAr,
      descriptionEn: challengeTemplateSafe.descriptionEn ?? FALLBACK_CHALLENGE.descriptionEn,
      rewardPoints: challengeTemplateSafe.rewardPoints ?? FALLBACK_CHALLENGE.rewardPoints,
      targetValue: challengeTemplateSafe.targetValue ?? FALLBACK_CHALLENGE.targetValue,
      completed: challengeProgress.completed,
      claimed: Boolean(challengeCompletion?.claimedAt),
      progress: challengeProgress,
    };

    const nowIso = new Date().toISOString();
    // Five medals for the Journey level card (earned vs locked).
    badges = [
      {
        id: 'first-steps',
        key: 'FIRST_STEPS',
        titleAr: 'الخطوات الأولى',
        titleEn: 'First steps',
        earned: true,
        earnedAt: user?.createdAt?.toISOString?.() ?? nowIso,
      },
      {
        id: 'streak-3',
        key: 'STREAK_3',
        titleAr: 'سلسلة 3 أيام',
        titleEn: '3-day streak',
        earned: streakDays >= 3,
        earnedAt: streakDays >= 3 ? nowIso : null,
      },
      {
        id: 'streak-7',
        key: 'STREAK_7',
        titleAr: 'سلسلة 7 أيام',
        titleEn: '7-day streak',
        earned: streakDays >= 7,
        earnedAt: streakDays >= 7 ? nowIso : null,
      },
      {
        id: 'prayers-all',
        key: 'PRAYERS_ALL_TODAY',
        titleAr: 'صلوات اليوم كاملة',
        titleEn: 'All prayers today',
        earned: prayersCompleted >= totalPrayers,
        earnedAt: prayersCompleted >= totalPrayers ? nowIso : null,
      },
      {
        id: 'streak-14',
        key: 'STREAK_14',
        titleAr: 'سلسلة 14 يوماً',
        titleEn: '14-day streak',
        earned: streakDays >= 14,
        earnedAt: streakDays >= 14 ? nowIso : null,
      },
    ];
  } catch { /* */ }

  return {
    date: date.toISOString().slice(0, 10),
    tasks: tasks.filter(task => task.key !== 'sadaqah'),
    charityExperience,
    streakDays,
    badges,
    points,
    overallPercent,
    /** Additive — Journey screen "المستوى الحالي" card */
    level: levelProgress.level,
    rankTitleAr: levelProgress.rankTitleAr,
    rankTitleEn: levelProgress.rankTitleEn,
    levelProgressPercent: levelProgress.levelProgressPercent,
    pointsInLevel: levelProgress.pointsInLevel,
    pointsToNextLevel: levelProgress.pointsToNextLevel,
    nextLevel: levelProgress.nextLevel,
    nextRankTitleAr: levelProgress.nextRankTitleAr,
    nextRankTitleEn: levelProgress.nextRankTitleEn,
    isMaxLevel: levelProgress.isMaxLevel,
    /** Additive — Journey screen "سلسلة الحسنات" card */
    streak: {
      days: streakDays,
      /** false while today has no deed yet: the streak still counts yesterday until the day ends. */
      todayActive: streakTodayActive,
      labelAr: 'سلسلة الحسنات',
      labelEn: 'Good deeds streak',
      unitAr: 'يوم متواصل',
      unitEn: 'Consecutive days',
      /** Consecutive completed days in the current streak (variable length). */
      recentDays: streakDaysCompleted,
      /** Fixed last-10 calendar days for the checkmark row on the Journey screen. */
      displayDays: streakDisplayDays,
      displayDaysCount: 10,
    },
    dailyChallenge,
    quran: {
      pages: progress.quranPagesRead,
      goal: quranGoal,
      completed: dailyQuranGoal.completed,
      remainingToday: dailyQuranGoal.remainingToday,
      source: dailyQuranGoal.source,
      percent: quranPercent,
    },
    adhkar: {
      morningCompleted,
      eveningCompleted,
      overallCompleted: overallAdhkar,
      percent: adhkarPercent,
    },
    sadaqah: {
      amount: sadaqahAmount,
      goal: sadaqahGoal,
      percent: sadaqahPercent,
      currency: SADAQAH_CURRENCY,
      currencyLabelAr: SADAQAH_CURRENCY_LABEL_AR,
      currencyLabelEn: SADAQAH_CURRENCY_LABEL_EN,
    },
    prayers: {
      completed: prayersCompleted,
      total: totalPrayers,
      percent: prayerPercent,
      detailedPrayers,
      /** Excuse mode is on for today: show prayers as paused, not missed. */
      excused: prayersExcused,
    },
    quranPagesRead: progress.quranPagesRead,
    adhkarCompleted: overallAdhkar,
    sadaqahAmount,
    prayersCompleted,
    prayersTotal: totalPrayers,
  };
}

/** How far back a mark made offline may still be filed on its own day. */
const LATE_PRAYER_MARK_DAYS = 7;

/**
 * Files a prayer mark on the day it was made. The app sends this for marks made without a connection, so last night's
 * Isha is never recorded as today's.
 */
export async function setPrayerForDay(
  userId: string,
  dayKey: string,
  prayerKeyRaw: string,
  completed: boolean,
) {
  const { date: today } = await getUserLocalCalendarDay(userId);
  const day = dateOnlyFromDayKey(dayKey);
  const daysAgo = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (daysAgo < 0 || daysAgo > LATE_PRAYER_MARK_DAYS) {
    throw new AppError(
      `The date must be today or one of the last ${LATE_PRAYER_MARK_DAYS} days`,
      HttpStatus.BAD_REQUEST,
      ErrorCodes.VALIDATION_ERROR,
    );
  }
  return togglePrayer(userId, prayerKeyRaw, completed, day);
}

export async function togglePrayer(
  userId: string,
  prayerKeyRaw: string,
  completed: boolean = true,
  day?: Date,
) {
  const prayerKey = parsePrayerKey(prayerKeyRaw);
  if (!prayerKey) {
    throw new AppError(
      `Invalid prayer key: ${prayerKeyRaw}. Must be one of: FAJR, DHUHR, ASR, MAGHRIB, ISHA (or Fajr, Dhuhr, Asr, Maghrib, Isha)`,
      HttpStatus.BAD_REQUEST,
      ErrorCodes.VALIDATION_ERROR,
    );
  }

  const date = day ?? (await getUserLocalCalendarDay(userId)).date;
  const meta = PRAYER_META[prayerKey];

  if (completed) {
    await prisma.prayerCompletion.upsert({
      where: {
        userId_date_prayer: {
          userId,
          date,
          prayer: prayerKey,
        },
      },
      create: {
        userId,
        date,
        prayer: prayerKey,
      },
      update: {},
    });
  } else {
    try {
      await prisma.prayerCompletion.deleteMany({
        where: { userId, date, prayer: prayerKey },
      });
    } catch {
      // no-op if record doesn't exist
    }
  }

  let completedCount = 0;
  let detailed: Array<{
    key: ValidPrayerKey;
    order: number;
    nameAr: string;
    nameEn: string;
    timeHintAr: string;
    timeHintEn: string;
    completed: boolean;
    completedAt: Date | null;
  }> = [];
  try {
    const rows = await prisma.prayerCompletion.findMany({
      where: { userId, date },
      select: { prayer: true, completedAt: true },
    });
    completedCount = rows.length;
    const completedSet = new Set(rows.map((r) => String(r.prayer).toUpperCase()));
    detailed = VALID_PRAYER_KEYS.map((k) => {
      const m = PRAYER_META[k];
      const row = rows.find((r) => String(r.prayer).toUpperCase() === k);
      return {
        key: k,
        order: m.order,
        nameAr: m.nameAr,
        nameEn: m.nameEn,
        timeHintAr: m.timeHintAr,
        timeHintEn: m.timeHintEn,
        completed: completedSet.has(k),
        completedAt: row ? (row as any).completedAt : null,
      };
    });
  } catch {
    /* ignore */
  }

  const total = 5;
  const percent = Math.round((completedCount / total) * 100);

  return {
    date: date.toISOString().slice(0, 10),
    prayer: {
      key: prayerKey,
      nameAr: meta.nameAr,
      nameEn: meta.nameEn,
      timeHintAr: meta.timeHintAr,
      timeHintEn: meta.timeHintEn,
      completed,
    },
    prayers: {
      completed: completedCount,
      total,
      percent,
      detailedPrayers: detailed,
    },
  };
}

export async function updateQuranPages(userId: string, pages: number) {
  if (pages < 0) {
    throw new AppError(
      'Pages must be zero or greater',
      HttpStatus.BAD_REQUEST,
      ErrorCodes.VALIDATION_ERROR,
    );
  }

  const { date } = await getUserLocalCalendarDay(userId);
  return prisma.$transaction(async tx => {
    const day = await prepareReadingContinuity(tx, userId, date.toISOString().slice(0, 10));
    const progress = await tx.dailyProgress.upsert({
      where: { userId_date: { userId, date } }, create: { userId, date, quranPagesRead: pages }, update: { quranPagesRead: pages },
    });
    if (pages > 0 && day) await creditContinuityDay(tx, userId, day, 'QURAN');
    return { quranPagesRead: progress.quranPagesRead };
  });
}

export async function incrementQuranPages(userId: string, pages: number) {
  if (pages <= 0) {
    throw new AppError(
      'Pages must be greater than zero',
      HttpStatus.BAD_REQUEST,
      ErrorCodes.VALIDATION_ERROR,
    );
  }

  const { date } = await getUserLocalCalendarDay(userId);
  return prisma.$transaction(async tx => {
    const day = await prepareReadingContinuity(tx, userId, date.toISOString().slice(0, 10));
    const progress = await tx.dailyProgress.upsert({
      where: { userId_date: { userId, date } }, create: { userId, date, quranPagesRead: pages }, update: { quranPagesRead: { increment: pages } },
    });
    if (day) await creditContinuityDay(tx, userId, day, 'QURAN');
    return { quranPagesRead: progress.quranPagesRead };
  });
}

export async function updateAdhkar(
  userId: string,
  input: {
    completed?: boolean;
    morningCompleted?: boolean;
    eveningCompleted?: boolean;
    categoryKey?: string;
  },
) {
  const { date } = await getUserLocalCalendarDay(userId);
  const existing = await prisma.dailyProgress.findUnique({
    where: { userId_date: { userId, date } },
  });

  const category = (input.categoryKey ?? '').toUpperCase();
  let morningFromCategory: boolean | undefined;
  let eveningFromCategory: boolean | undefined;
  let wirdFromCategory = false;
  if (category) {
    if (category === 'GENERAL_WIRD') {
      // Completing daily wird marks overall journey Adhkar (same source as hub card).
      morningFromCategory = input.completed ?? true;
      eveningFromCategory = input.completed ?? true;
      wirdFromCategory = (input.completed ?? true) === true;
    } else if (category.includes('MORNING') || category.includes('SABAH')) {
      morningFromCategory = input.completed ?? true;
    } else if (category.includes('EVENING') || category.includes('MASA')) {
      eveningFromCategory = input.completed ?? true;
    } else if (input.completed !== undefined) {
      morningFromCategory = input.completed;
      eveningFromCategory = input.completed;
    }
  }

  const morningSet =
    input.morningCompleted !== undefined
      ? input.morningCompleted
      : morningFromCategory !== undefined
        ? morningFromCategory
        : input.completed !== undefined
          ? input.completed
          : existing?.morningAdhkarCompleted ?? false;
  const eveningSet =
    input.eveningCompleted !== undefined
      ? input.eveningCompleted
      : eveningFromCategory !== undefined
        ? eveningFromCategory
        : input.completed !== undefined
          ? input.completed
          : existing?.eveningAdhkarCompleted ?? false;

  // Mirror true completions into DailyDhikrCompletion so Dashboard sync cannot wipe them.
  if (wirdFromCategory || morningSet || eveningSet) {
    const flags = await applyJourneyAdhkarToDhikrLedger(userId, {
      wirdCompleted: wirdFromCategory,
      morningCompleted: morningSet === true,
      eveningCompleted: eveningSet === true,
    });
    const morningCompleted = flags.morningAdhkarCompleted;
    const eveningCompleted = flags.eveningAdhkarCompleted;
    const overallCompleted = flags.adhkarCompleted;
    const percent = Math.round(((morningCompleted ? 1 : 0) + (eveningCompleted ? 1 : 0)) / 2 * 100);
    return {
      morningCompleted,
      eveningCompleted,
      overallCompleted,
      adhkarCompleted: overallCompleted,
      percent,
    };
  }

  const overallSet = morningSet && eveningSet;
  const progress = await prisma.dailyProgress.upsert({
    where: { userId_date: { userId, date } },
    create: {
      userId,
      date,
      morningAdhkarCompleted: morningSet,
      eveningAdhkarCompleted: eveningSet,
      adhkarCompleted: overallSet,
    },
    update: {
      morningAdhkarCompleted: morningSet,
      eveningAdhkarCompleted: eveningSet,
      adhkarCompleted: overallSet,
    },
  });

  const morningCompleted = progress.morningAdhkarCompleted;
  const eveningCompleted = progress.eveningAdhkarCompleted;
  const overallCompleted = morningCompleted && eveningCompleted;
  const percent = Math.round(((morningCompleted ? 1 : 0) + (eveningCompleted ? 1 : 0)) / 2 * 100);

  return {
    morningCompleted,
    eveningCompleted,
    overallCompleted,
    adhkarCompleted: overallCompleted,
    percent,
  };
}

export type UpdateSadaqahInput = {
  amount?: number;
  /** Personal daily goal (EGP). Does not change today's accumulated amount. */
  goal?: number;
  /** Optional UI category (FOOD | CLOTHES | EDUCATION | MONEY | GENERAL). */
  category?: string;
  /**
   * `set` (default) — replace today's total with `amount` (existing Flutter contract).
   * `add` — increment today's total by `amount` (backward-compatible optional).
   */
  mode?: 'set' | 'add';
};

export async function updateSadaqah(userId: string, input: UpdateSadaqahInput | number) {
  const body: UpdateSadaqahInput =
    typeof input === 'number' ? { amount: input, mode: 'set' } : input;

  const hasAmount = body.amount !== undefined && body.amount !== null;
  const hasGoal = body.goal !== undefined && body.goal !== null;
  if (!hasAmount && !hasGoal) {
    throw new AppError(
      'amount or goal is required',
      HttpStatus.BAD_REQUEST,
      ErrorCodes.VALIDATION_ERROR,
    );
  }

  let goalValue: number | undefined;
  if (hasGoal) {
    const raw = Number(body.goal);
    if (!Number.isFinite(raw) || raw < SADAQAH_GOAL_MIN_EGP || raw > SADAQAH_GOAL_MAX_EGP) {
      throw new AppError(
        `Goal must be between ${SADAQAH_GOAL_MIN_EGP} and ${SADAQAH_GOAL_MAX_EGP}`,
        HttpStatus.BAD_REQUEST,
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    goalValue = Math.round(raw * 100) / 100;
    await prisma.user.update({
      where: { id: userId },
      data: { sadaqahGoal: goalValue },
    });
  }

  const { date } = await getUserLocalCalendarDay(userId);
  const existing = await prisma.dailyProgress.findUnique({
    where: { userId_date: { userId, date } },
  });
  const currentAmount = existing ? Number(existing.sadaqahAmount) : 0;

  let nextAmount = currentAmount;
  let breakdown = parseSadaqahBreakdown(existing?.sadaqahBreakdown);
  let category = normalizeSadaqahCategoryId(body.category);

  if (hasAmount) {
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount < 0 || amount > SADAQAH_GOAL_MAX_EGP) {
      throw new AppError(
        'Amount must be between 0 and 1000000',
        HttpStatus.BAD_REQUEST,
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    const mode = body.mode === 'add' ? 'add' : 'set';
    if (body.category != null && String(body.category).trim() !== '' && !category) {
      throw new AppError(
        'Invalid sadaqah category. Use FOOD, CLOTHES, EDUCATION, MONEY, or GENERAL',
        HttpStatus.BAD_REQUEST,
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    nextAmount = mode === 'add' ? currentAmount + amount : amount;
    if (nextAmount > SADAQAH_GOAL_MAX_EGP) {
      throw new AppError(
        'Amount must be between 0 and 1000000',
        HttpStatus.BAD_REQUEST,
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    if (category) {
      const currentCat = breakdown[category] ?? 0;
      breakdown[category] = mode === 'add' ? currentCat + amount : amount;
    }
    const progress = await prisma.dailyProgress.upsert({
      where: { userId_date: { userId, date } },
      create: {
        userId,
        date,
        sadaqahAmount: nextAmount,
        sadaqahBreakdown: Object.keys(breakdown).length > 0 ? breakdown : undefined,
      },
      update: {
        sadaqahAmount: nextAmount,
        ...(category ? { sadaqahBreakdown: breakdown } : {}),
      },
    });
    nextAmount = Number(progress.sadaqahAmount);
    breakdown = parseSadaqahBreakdown(progress.sadaqahBreakdown);
  }

  const goal = goalValue ?? (await getUserSadaqahGoal(userId));
  return buildSadaqahPayload(nextAmount, date, breakdown, category, goal);
}

/** Full Sadaqah screen payload (auth). Personal tracking only — no payments. */
export async function getSadaqahToday(userId: string) {
  const { date } = await getUserLocalCalendarDay(userId);
  const [progress, goal] = await Promise.all([
    prisma.dailyProgress.findUnique({
      where: { userId_date: { userId, date } },
    }),
    getUserSadaqahGoal(userId),
  ]);
  const amount = progress ? Number(progress.sadaqahAmount) : 0;
  const breakdown = parseSadaqahBreakdown(progress?.sadaqahBreakdown);
  const base = buildSadaqahPayload(amount, date, breakdown, undefined, goal);

  return {
    ...base,
    goalTitleAr: 'هدف الصدقة',
    goalTitleEn: 'Sadaqah goal',
    goalCaptionAr: SADAQAH_GOAL_CAPTION_AR,
    goalCaptionEn: SADAQAH_GOAL_CAPTION_EN,
    featured: SADAQAH_FEATURED_BANNER,
    categories: SADAQAH_CATEGORIES.filter((c) => c.id !== 'GENERAL'),
    trackingOnly: true,
    trackingNoteEn: SADAQAH_TRACKING_ONLY_NOTE_EN,
  };
}

export async function getJourneyProgress(userId: string, requestedDays = 7) {
  // ?days= comes straight from the query string: whole days, 1..90, default 7.
  const days = Number.isInteger(requestedDays) && requestedDays >= 1 ? Math.min(requestedDays, 90) : 7;
  const { date: today } = await getUserLocalCalendarDay(userId);
  const startDate = new Date(today);
  startDate.setUTCDate(startDate.getUTCDate() - (days - 1));

  const [progress, prayerCompletions] = await Promise.all([
    prisma.dailyProgress.findMany({
      where: {
        userId,
        date: { gte: startDate, lte: today },
      },
      orderBy: { date: 'asc' },
    }),
    prisma.prayerCompletion.findMany({
      where: {
        userId,
        date: { gte: startDate, lte: today },
      },
    }),
  ]);

  const prayersByDate = new Map<string, number>();
  for (const pc of prayerCompletions) {
    const key = pc.date.toISOString().slice(0, 10);
    prayersByDate.set(key, (prayersByDate.get(key) ?? 0) + 1);
  }

  const quranGoal = await getDailyQuranGoal(userId, progress.find(row => row.date.getTime() === today.getTime())?.quranPagesRead ?? 0);
  const QURAN_GOAL = quranGoal.pagesTarget;

  const TOTAL_PRAYERS = 5;

  // One row for every day of the window, oldest first: days with no record are empty days, not missing days.
  const byDay = new Map(progress.map(p => [dayKey(p.date), p]));
  const dailyRows: Array<{ date: Date; quranPagesRead: number; morningAdhkarCompleted: boolean; eveningAdhkarCompleted: boolean; adhkarCompleted: boolean; sadaqahAmount: number }> = [];
  for (let i = 0; i < days; i += 1) {
    const d = new Date(startDate);
    d.setUTCDate(d.getUTCDate() + i);
    const p = byDay.get(dayKey(d));
    dailyRows.push({ date: d, quranPagesRead: p?.quranPagesRead ?? 0, morningAdhkarCompleted: p?.morningAdhkarCompleted ?? false,
      eveningAdhkarCompleted: p?.eveningAdhkarCompleted ?? false, adhkarCompleted: p?.adhkarCompleted ?? false,
      sadaqahAmount: Number(p?.sadaqahAmount ?? 0) });
  }
  const todayStr = today.toISOString().slice(0, 10);
  const excusedDays = await getExcusedDayKeys(userId, startDate.toISOString().slice(0, 10), todayStr, todayStr);
  const daily = dailyRows.sort((a, b) => a.date.getTime() - b.date.getTime()).map((p) => {
    const dateStr = p.date.toISOString().slice(0, 10);
    const prayersCompleted = prayersByDate.get(dateStr) ?? 0;
    const quranProgress = QURAN_GOAL > 0 ? Math.min(1, p.quranPagesRead / QURAN_GOAL) : 0;
    const prayerProgress = prayersCompleted / TOTAL_PRAYERS;
    const morningDone = p.morningAdhkarCompleted ?? p.adhkarCompleted;
    const eveningDone = p.eveningAdhkarCompleted ?? p.adhkarCompleted;
    const adhkarCompleted = morningDone && eveningDone;
    const adhkarProgress = ((morningDone ? 1 : 0) + (eveningDone ? 1 : 0)) / 2;
    const prayersExcused = excusedDays.has(dateStr);

    const overallPercent = prayersExcused
      ? Math.round(((quranProgress + adhkarProgress) / 2) * 100)
      : Math.round(((quranProgress + prayerProgress + adhkarProgress ) / 3) * 100);

    return {
      date: dateStr,
      quranPages: p.quranPagesRead,
      quranPagesRead: p.quranPagesRead,
      adhkarCompleted,
      morningAdhkarCompleted: morningDone,
      eveningAdhkarCompleted: eveningDone,
      sadaqah: Number(p.sadaqahAmount),
      sadaqahAmount: Number(p.sadaqahAmount),
      prayersCompleted,
      prayersExcused,
      overallPercent,
    };
  });

  const totalPrayersCompleted = prayerCompletions.length;
  const historyFrom = new Date(today);
  historyFrom.setUTCDate(historyFrom.getUTCDate() - 400);
  const daysStreak = streakFromActiveDays(await getActiveDayKeys(userId, historyFrom, today), today).days;

  const summary = {
    totalQuranPages: progress.reduce((sum, p) => sum + p.quranPagesRead, 0),
    adhkarDaysCompleted: progress.filter((p) => {
      const morning = p.morningAdhkarCompleted ?? p.adhkarCompleted;
      const evening = p.eveningAdhkarCompleted ?? p.adhkarCompleted;
      return morning && evening;
    }).length,
    totalSadaqah: progress.reduce(
      (sum, p) => sum + Number(p.sadaqahAmount),
      0,
    ),
    prayersCompletedCount: totalPrayersCompleted,
    daysStreak,
  };

  return {
    periodDays: days,
    quranGoal: { pagesTarget: QURAN_GOAL, source: quranGoal.source, basis: 'current_goal' },
    daily,
    records: daily,
    summary,
  };
}

const TOTAL_QURAN_PAGES = 604;

export async function getJourneyOverview(userId: string) {
  const [user, khatmah, progressAgg, adhkarDaysCompleted, challengesCompleted, tasbihAgg] =
    await Promise.all([
      prisma.user.findUnique({
        where: { id: userId },
        select: {
          createdAt: true,
          points: true,
          username: true,
        },
      }),
      prisma.khatmah.findUnique({
        where: { userId },
        include: {
          currentSurah: {
            select: {
              id: true,
              nameEn: true,
              nameAr: true,
            },
          },
        },
      }),
      // Aggregate instead of loading every DailyProgress row (same totals).
      prisma.dailyProgress.aggregate({
        where: { userId },
        _sum: { quranPagesRead: true },
        _count: { _all: true },
      }),
      prisma.dailyProgress.count({
        where: { userId, adhkarCompleted: true },
      }),
      prisma.challengeCompletion.count({
        where: { userId, claimedAt: { not: null } },
      }),
      prisma.tasbihLog.aggregate({
        where: { userId },
        _sum: { totalAllTime: true },
      }),
    ]);

  const totalQuranPagesRead = progressAgg._sum.quranPagesRead ?? 0;
  const totalDaysActive = progressAgg._count._all;
  const totalAdhkarDays = adhkarDaysCompleted;
  const khatmahProgress = khatmah
    ? Math.round((khatmah.totalPagesRead / TOTAL_QURAN_PAGES) * 100)
    : 0;
  const totalTasbih = tasbihAgg._sum.totalAllTime ?? 0;

  return {
    user: {
      name: user?.username || 'مستخدم',
      joinedDate: user?.createdAt || new Date(),
      totalPoints: user?.points || 0,
    },
    milestones: {
      quranCompletion: {
        pagesRead: khatmah?.totalPagesRead || 0,
        progressPercent: khatmahProgress,
        currentSurah: khatmah?.currentSurah || { id: 1, nameEn: 'Al-Fatihah', nameAr: 'الفاتحة' },
        isCompleted: khatmahProgress >= 100,
      },
      adhkarConsistency: {
        daysCompleted: totalAdhkarDays,
        percentage: totalDaysActive > 0 ? Math.round((totalAdhkarDays / totalDaysActive) * 100) : 0,
      },
      tasbeehTally: {
        total: totalTasbih,
      },
      challengesCompleted: {
        total: challengesCompleted,
      },
    },
    stats: {
      totalDaysActive,
      totalQuranPagesRead,
      totalChallengesCompleted: challengesCompleted,
      totalTasbih,
    },
  };
}

export async function getWeeklyStats(userId: string) {
  const { date: today } = await getUserLocalCalendarDay(userId);
  const sevenDaysAgo = new Date(today);
  sevenDaysAgo.setUTCDate(sevenDaysAgo.getUTCDate() - 6);

  const [dailyProgressList, prayerCompletions] = await Promise.all([
    prisma.dailyProgress.findMany({
      where: {
        userId,
        date: {
          gte: sevenDaysAgo,
          lte: today,
        },
      },
      orderBy: { date: 'asc' },
    }),
    prisma.prayerCompletion.findMany({
      where: {
        userId,
        date: {
          gte: sevenDaysAgo,
          lte: today,
        },
      },
    }),
  ]);

  const totalQuran = dailyProgressList.reduce((sum, day) => sum + day.quranPagesRead, 0);
  const adhkarDays = dailyProgressList.filter((day) => day.adhkarCompleted).length;
  const prayersCompleted = prayerCompletions.length;

  return {
    period: {
      from: sevenDaysAgo.toISOString().split('T')[0],
      to: today.toISOString().split('T')[0],
      days: 7,
    },
    summary: {
      quranPagesRead: totalQuran,
      adhkarDaysCompleted: adhkarDays,
      prayersCompleted,
      daysActive: dailyProgressList.length,
    },
    daily: dailyProgressList.map((day) => ({
      date: day.date.toISOString().split('T')[0],
      quranPages: day.quranPagesRead,
      adhkarCompleted: day.adhkarCompleted,
    })),
  };
}

export async function getMonthlyStats(userId: string) {
  const { date: today, timezone } = await getUserLocalCalendarDay(userId);
  const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const monthEnd = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0));

  const [dailyProgressList, challengeCompletions] = await Promise.all([
    prisma.dailyProgress.findMany({
      where: {
        userId,
        date: {
          gte: monthStart,
          lte: monthEnd,
        },
      },
    }),
    prisma.challengeCompletion.findMany({
      where: {
        userId,
        claimedAt: { gte: localMidnight(monthStart.toISOString().slice(0, 10), timezone), lt: localMidnight(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1)).toISOString().slice(0, 10), timezone) },
      },
    }),
  ]);

  const totalQuran = dailyProgressList.reduce((sum, day) => sum + day.quranPagesRead, 0);
  const adhkarDays = dailyProgressList.filter((day) => day.adhkarCompleted).length;
  const challengesCompleted = challengeCompletions.filter((c) => c.claimedAt).length;

  return {
    month: {
      month: today.getUTCMonth() + 1,
      year: today.getUTCFullYear(),
    },
    summary: {
      quranPagesRead: totalQuran,
      adhkarDaysCompleted: adhkarDays,
      challengesCompleted,
      daysActive: dailyProgressList.length,
    },
  };
}

/**
 * Weekly category percentages for the "ملخص الاسبوع" card in Journey screen (4 colored progress bars):
 * الصلاة (Prayers), القرآن (Quran), الصدقة (Sadaqah), الذكار (Adhkar).
 * Each returns 0–100 percent (integer) + canonical key + EN/AR labels — exact contract for Flutter to paint colored bars:
 *   الصلاة 95% green, القرآن 90% indigo, الصدقة 75% indigo, الذكار 85% brown
 * All shapes same order as the screenshot.
 */
export async function getWeeklyCategorySummary(userId: string, requestedDays = 7) {
  const days = Number.isInteger(requestedDays) && requestedDays >= 1 ? Math.min(requestedDays, 90) : 7;
  const { date: today } = await getUserLocalCalendarDay(userId);
  const startDate = new Date(today);
  startDate.setUTCDate(startDate.getUTCDate() - (days - 1));

  const PRAYERS_PER_DAY = 5;


  const [progressRows, prayerCompletions] = await Promise.all([
    prisma.dailyProgress.findMany({
      where: { userId, date: { gte: startDate, lte: today } },
    }),
    prisma.prayerCompletion.findMany({
      where: { userId, date: { gte: startDate, lte: today } },
    }),
  ]);

  const quranGoal = await getDailyQuranGoal(userId, progressRows.find(row => row.date.getTime() === today.getTime())?.quranPagesRead ?? 0);
  const QURAN_PAGES_GOAL_PER_DAY = quranGoal.pagesTarget;

  // --- Prayers % --- excused days (excuse mode) leave the denominator and their completions are not counted.
  const todayKey = today.toISOString().slice(0, 10);
  const excusedDays = await getExcusedDayKeys(userId, startDate.toISOString().slice(0, 10), todayKey, todayKey);
  const countedPrayers = prayerCompletions.filter(pc => !excusedDays.has(pc.date.toISOString().slice(0, 10))).length;
  const maxPossiblePrayers = (days - excusedDays.size) * PRAYERS_PER_DAY;
  const prayerPercent =
    maxPossiblePrayers > 0
      ? Math.round(Math.min(1, countedPrayers / maxPossiblePrayers) * 100)
      : 0;

  // --- Quran pages % ---
  const totalQuranPages = progressRows.reduce((s, r) => s + r.quranPagesRead, 0);
  const maxPossiblePages = days * QURAN_PAGES_GOAL_PER_DAY;
  const quranPercent =
    maxPossiblePages > 0 ? Math.round(Math.min(1, totalQuranPages / maxPossiblePages) * 100) : 0;

  // --- Adhkar % (morning + evening both per-day halves) ---
  let adhkarHalves = 0;
  const maxAdhkarHalves = days * 2;
  for (const row of progressRows) {
    if (row.morningAdhkarCompleted ?? row.adhkarCompleted) adhkarHalves += 1;
    if (row.eveningAdhkarCompleted ?? row.adhkarCompleted) adhkarHalves += 1;
  }
  const adhkarPercent =
    maxAdhkarHalves > 0 ? Math.round((adhkarHalves / maxAdhkarHalves) * 100) : 0;

  return {
    quranGoal: { pagesTarget: QURAN_PAGES_GOAL_PER_DAY, source: quranGoal.source, basis: 'current_goal' },
    period: {
      from: startDate.toISOString().slice(0, 10),
      to: today.toISOString().slice(0, 10),
      days,
    },
    // Order MUST match Journey card screenshot top-to-bottom:
    categories: [
      {
        key: 'PRAYER',
        keyAr: 'الصلاة',
        keyEn: 'Prayers',
        percent: prayerPercent,
        excusedDays: excusedDays.size,
        color: 'emerald', // green in screenshot
        descriptionAr: 'إتمام الصلوات الخمس خلال الأسبوع',
        descriptionEn: 'Completion of 5 daily prayers throughout the week',
      },
      {
        key: 'QURAN',
        keyAr: 'القرآن',
        keyEn: 'Quran',
        percent: quranPercent,
        color: 'indigo',
        descriptionAr: 'قراءة صفحات القرآن الكريم',
        descriptionEn: 'Daily Holy Quran pages read',
      },
      {
        key: 'ADHKAR',
        keyAr: 'الأذكار',
        keyEn: 'Dhikr',
        percent: adhkarPercent,
        color: 'amber', // brownish-yellow matching the 85% amber bar
        descriptionAr: 'أذكار الصباح والمساء اليومية',
        descriptionEn: 'Daily morning & evening remembrances',
      },
    ],
  };
}

type HeatmapDayStatus = 'done' | 'partial' | 'missed' | 'future';

/**
 * Monthly calendar heatmap rows — matches شاشة "سبتمبر 2025" with weekday header + 6 rows of cells.
 * Each day returns day number, Arabic/Eastern Arabic digits, status (done/partial/missed/future) and
 * optional overallPercent of that day so Flutter can paint by opacity/colors.
 */
export async function getMonthlyCalendarHeatmap(
  userId: string,
  monthParam?: number,
  yearParam?: number,
) {
  const { date: today } = await getUserLocalCalendarDay(userId);
  const month = (monthParam ?? today.getUTCMonth() + 1); // 1..12
  const year = yearParam ?? today.getUTCFullYear();

  const monthStart = new Date(Date.UTC(year, month - 1, 1));
  const monthEnd = new Date(Date.UTC(year, month, 0));
  const todayStr = today.toISOString().slice(0, 10);
  const daysInMonth = monthEnd.getUTCDate();

  const PRAYERS_PER_DAY = 5;


  const [progressRows, prayerRows] = await Promise.all([
    prisma.dailyProgress.findMany({
      where: { userId, date: { gte: monthStart, lte: monthEnd } },
    }),
    prisma.prayerCompletion.findMany({
      where: { userId, date: { gte: monthStart, lte: monthEnd } },
    }),
  ]);
  const todayProgress = progressRows.find(row => row.date.getTime() === today.getTime())
    ?? await prisma.dailyProgress.findUnique({ where: { userId_date: { userId, date: today } }, select: { quranPagesRead: true } });
  const quranGoal = await getDailyQuranGoal(userId, todayProgress?.quranPagesRead ?? 0);
  const QURAN_GOAL = quranGoal.pagesTarget;
  const prayersByDate = new Map<string, number>();
  for (const p of prayerRows) {
    const k = p.date.toISOString().slice(0, 10);
    prayersByDate.set(k, (prayersByDate.get(k) ?? 0) + 1);
  }
  const progressByDate = new Map(
    progressRows.map((r) => [r.date.toISOString().slice(0, 10), r]),
  );
  const excusedDays = await getExcusedDayKeys(userId, monthStart.toISOString().slice(0, 10), monthEnd.toISOString().slice(0, 10), todayStr);

  // Weekday header — 0 = Sunday (اليوم)… 6 = Saturday) — but Flutter expects Arabic order (Sat-Thu visible in screenshot:
  const weekdayHeaders = [
    { keyEn: 'Sun', keyAr: 'اليوم', en: 'Sun', ar: 'يوم' },
    { keyEn: 'Mon', keyAr: 'الاثنين', en: 'Mon', ar: 'اث' },
    { keyEn: 'Tue', keyAr: 'الثلاثاء', en: 'Tue', ar: 'ثلا' },
    { keyEn: 'Wed', keyAr: 'الأربعاء', en: 'Wed', ar: 'اربع' },
    { keyEn: 'Thu', keyAr: 'الخميس', en: 'Thu', ar: 'خمي' },
    { keyEn: 'Fri', keyAr: 'الجمعة', en: 'Fri', ar: 'جمع' },
    { keyEn: 'Sat', keyAr: 'السبت', en: 'Sat', ar: 'سبت' },
  ];

  // Egyptian/Arabic month names for header (September = سبتمبر
  const MONTH_NAMES_AR = [
    'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
    'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
  ];
  const MONTH_NAMES_EN = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];

  const cells: Array<{
    date: string; // YYYY-MM-DD
    day: number; // 1..daysInMonth
    dayAr: string; // Eastern Arabic digits: ١ ٢ …
    weekdayIndex: number; // 0..6 for placing in calendar grid
    status: HeatmapDayStatus;
    overallPercent: number; // 0..100
    prayersCompleted: number; // 0..5
    /** Excuse mode covered this day: prayers paused, not missed. */
    prayersExcused: boolean;
    quranPages: number;
    adhkarCompleted: boolean;
    sadaqahAmount: number;
    isToday: boolean;
  }> = [];

  for (let d = 1; d <= daysInMonth; d += 1) {
    const dt = new Date(Date.UTC(year, month - 1, d));
    const dateStr = dt.toISOString().slice(0, 10);
    const weekdayIndex = dt.getUTCDay();
    const isToday = dateStr === todayStr;
    const isFuture = dt.getTime() > today.getTime();
    const row = progressByDate.get(dateStr);
    const prayersDone = prayersByDate.get(dateStr) ?? 0;

    let overallPercent = 0;
    let sadaqahAmount = 0;
    let adhkarCompleted = false;
    let quranPages = 0;
    const prayersExcused = excusedDays.has(dateStr);
    if (row || prayersDone > 0) {
      quranPages = row?.quranPagesRead ?? 0;
      sadaqahAmount = Number(row?.sadaqahAmount) || 0;
      const morning = (row?.morningAdhkarCompleted ?? row?.adhkarCompleted) === true;
      const evening = (row?.eveningAdhkarCompleted ?? row?.adhkarCompleted) === true;
      adhkarCompleted = morning && evening;
      const q = QURAN_GOAL > 0 ? Math.min(1, quranPages / QURAN_GOAL) : 0;
      const p = prayersDone / PRAYERS_PER_DAY;
      const a = ((morning ? 1 : 0) + (evening ? 1 : 0)) / 2;

      overallPercent = prayersExcused ? Math.round(((q + a) / 2) * 100) : Math.round(((q + p + a) / 3) * 100);
    }

    let status: HeatmapDayStatus;
    if (isFuture) status = 'future';
    else if (overallPercent >= 80) status = 'done';
    else if (overallPercent > 0) status = 'partial';
    else status = 'missed';

    cells.push({
      date: dateStr,
      day: d,
      dayAr: toEasternArabicDigits(String(d)),
      weekdayIndex,
      status,
      overallPercent: Math.min(100, Math.max(0, overallPercent)),
      prayersCompleted: Math.min(PRAYERS_PER_DAY, prayersDone),
      prayersExcused,
      quranPages,
      adhkarCompleted,
      sadaqahAmount,
      isToday,
    });
  }

  return {
    quranGoal: { pagesTarget: QURAN_GOAL, source: quranGoal.source, basis: 'current_goal' },
    month: {
      number: month,
      year,
      nameAr: MONTH_NAMES_AR[month - 1] ?? String(month),
      nameEn: MONTH_NAMES_EN[month - 1] ?? String(month),
    },
    weekdayHeaders,
    // Return cells in day 1..daysInMonth order, starting index=day1 (sorted chronologically.
    // WeekdayIndex on first cell tells Flutter where to offset the first day box of the month in the grid.
    cells,
    daysInMonth,
    todayDate: todayStr,
  };
}

function toEasternArabicDigits(input: string): string {
  return input.replace(/[0-9]/g, (d) => String.fromCharCode(0x0660 + Number(d)));
}

/**
 * Master ONE-SHOT aggregate endpoint for the "رحلتي" (Journey) main screen.
 * Aggregates all 4 cards matching the screenshot exactly:
 *   1. المستوي الحالي (Level card with medals/badge row)
 *   2. سلسلة الحسنات (Streak 9-checkmark row)
 *   3. ملخص الاسبوع (4 category % bars الصلاة/القرآن/الصدقة/الذكار)
 *   4. الكالندر الشهري (September 2025 heatmap grid)
 * Plus top-level meta (streakDays, points, badges, overall percent etc for quick access without GET /journey/today).
 * Always returns all 4 cards nested in a single envelope response. Preserves the legacy /journey/today & every single
 * existing fields as separate existing endpoints unchanged.
 */
export async function getJourneyDashboard(
  userId: string,
  options: { weekDays?: number; month?: number; year?: number } = {},
) {
  const weekDays = Number.isFinite(options.weekDays) && (options.weekDays as number) > 0
    ? (options.weekDays as number)
    : 7;
  const [today, weekly, heatmap] = await Promise.all([
    getTodayJourney(userId),
    getWeeklyCategorySummary(userId, weekDays),
    getMonthlyCalendarHeatmap(userId, options.month, options.year),
  ]);

  return {
    charityExperience,
    zakat: await getZakatHomeTile(userId),
    // Backward-compat top-level metadata aliases (already present in /today response):
    readingGoal: today.readingGoal,
    readingTasks: today.readingTasks,
    readingJourney: today.readingJourney,
    date: today.date,
    points: today.points,
    streakDays: today.streakDays,
    overallPercent: today.overallPercent,
    badges: today.badges,

    // ===== Card 1 — المستوي الحالي =====
    levelCard: {
      level: today.level,
      rankTitleAr: today.rankTitleAr,      // e.g. "عبد شاكر" for level 6
      rankTitleEn: today.rankTitleEn,      // "Grateful servant"
      levelProgressPercent: today.levelProgressPercent,
      pointsInLevel: today.pointsInLevel,
      pointsToNextLevel: today.pointsToNextLevel,
      nextLevel: today.nextLevel,
      nextRankTitleAr: today.nextRankTitleAr,
      nextRankTitleEn: today.nextRankTitleEn,
      isMaxLevel: today.isMaxLevel,
      // 5-slot medal row matching Journey mock:
      medals: today.badges.slice(0, 5).map((b, i) => ({
        id: b.id,
        key: b.key,
        titleAr: b.titleAr,
        titleEn: b.titleEn,
        // gold/silver distinction for display (bronze)
        type: b.earned ? 'gold' : 'silver',
        earned: Boolean(b.earned),
        // position: i, // 0..4 (left→right as in screenshot: firstSteps, streak3, streak7, prayersAll, streak14)
      })),
    },

    // ===== Card 2 — سلسلة الحسنات =====
    streakCard: {
      days: today.streak.days,
      labelAr: today.streak.labelAr,
      labelEn: today.streak.labelEn,
      unitAr: today.streak.unitAr,
      unitEn: today.streak.unitEn,
      // 10 checkmark boxes, exactly like the UI (filled vs hollow:
      displayDays: today.streak.displayDays,
      displayDaysCount: today.streak.displayDaysCount,
      recentDays: today.streak.recentDays,
    },

    // ===== Card 3 — ملخص الاسبوع — 4 colored progress bars =====
    weeklySummaryCard: {
      period: weekly.period,
      categories: weekly.categories,
    },

    // ===== Card 4 — الكالندر الشهري heatmap =====
    monthlyCalendarCard: {
      month: heatmap.month,
      weekdayHeaders: heatmap.weekdayHeaders,
      cells: heatmap.cells,
      daysInMonth: heatmap.daysInMonth,
      todayDate: heatmap.todayDate,
    },

    // ===== Bonus — today's per-category mini tiles (same data as the /journey/today, useful for bottom mini-badges on top):
    todayTiles: {
      quran: today.quran,
      prayers: today.prayers,
      adhkar: today.adhkar,
      sadaqah: today.sadaqah,
    },
    dailyChallenge: today.dailyChallenge ?? null,
  };
}

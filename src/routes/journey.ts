import { Router } from 'express';
import { z } from 'zod';
import {
  SADAQAH_GOAL_MAX_EGP,
  SADAQAH_GOAL_MIN_EGP,
} from '../shared/constants/sadaqah';
import { authenticate } from '../middleware/auth';
import { validate } from '../lib/validation';
import {
  getJourneyProgress,
  getJourneyToday,
  getJourneyBadges,
  getJourneyDashboard,
  getWeeklyCategorySummary,
  getMonthlyCalendarHeatmap,
  getSadaqah,
  incrementQuranPages,
  patchAdhkar,
  updateQuranPagesHandler,
  patchSadaqah,
  patchPrayer,
  putPrayerForDay,
} from '../controllers/journey.controller';

const quranPagesSetSchema = z.object({
  pages: z.coerce.number().int().min(0).max(604),
});

const quranPagesIncrementSchema = z.object({
  pages: z.coerce.number().int().min(1).max(604).default(1),
});

const adhkarSchema = z.object({
  completed: z.boolean().optional(),
  morningCompleted: z.boolean().optional(),
  eveningCompleted: z.boolean().optional(),
  categoryKey: z.string().trim().min(1).max(64).optional(),
}).superRefine((val, ctx) => {
  if (
    val.completed === undefined &&
    val.morningCompleted === undefined &&
    val.eveningCompleted === undefined &&
    val.categoryKey === undefined
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'At least one of (completed, morningCompleted, eveningCompleted, categoryKey) must be provided',
    });
  }
});

function optionalMoney(min: number, max: number) {
  return z.preprocess((value) => {
    if (value === undefined || value === null || value === '') return undefined;
    return value;
  }, z.coerce.number().finite().min(min).max(max).optional());
}

export const sadaqahSchema = z
  .object({
    amount: optionalMoney(0, SADAQAH_GOAL_MAX_EGP),
    goal: optionalMoney(SADAQAH_GOAL_MIN_EGP, SADAQAH_GOAL_MAX_EGP),
    category: z
      .string()
      .trim()
      .min(1)
      .max(32)
      .optional()
      .transform((v) => (v ? v.toUpperCase() : undefined)),
    mode: z.enum(['set', 'add']).optional().default('set'),
  })
  .refine((body) => body.amount !== undefined || body.goal !== undefined, {
    message: 'amount or goal is required',
  });

const prayerSchema = z.object({
  prayer: z
    .string()
    .trim()
    .min(1)
    .transform((v) => v.trim())
    .refine(
      (v) =>
        ['FAJR', 'DHUHR', 'ASR', 'MAGHRIB', 'ISHA', 'FAJR', 'Fajr', 'Dhuhr', 'Asr', 'Maghrib', 'Isha', 'fajr', 'dhuhr', 'asr', 'maghrib', 'isha'].includes(v)
        || ['FAJR', 'DHUHR', 'ASR', 'MAGHRIB', 'ISHA'].includes(v.toUpperCase()),
      'Prayer must be one of: FAJR, DHUHR, ASR, MAGHRIB, ISHA (or Fajr, Dhuhr, Asr, Maghrib, Isha)',
    ),
  completed: z.boolean().optional().default(true),
});

const prayerForDaySchema = z.object({ completed: z.boolean() });

export const journeyRouter = Router();
journeyRouter.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });

/**
 * @openapi
 * /journey/dashboard:
 *   get:
 *     tags: ['Journey']
 *     summary: 🎯 رحلتي (Journey) Dashboard — ONE-SHOT call for the full 4-card screen
 *     description: |
 *       Single authenticated call that aggregates ALL data for the "رحلتي" (My Journey) screen — matching
 *       the 4 UI cards exactly: (1) Level/Current rank + 5 medals (first 3 gold = earned, 2 silver = locked),
 *       (2) Good-deeds streak 9/10 checkmark row, (3) Weekly summary 4-colored progress bars (Prayer 95%,
 *       Quran 90%, Sadaqah 75%, Dhikr 85%), and (4) Monthly calendar heatmap grid (September 2025 week view
 *       with Sunday→Saturday headers). ALSO includes todayTiles (prayers/quran/adhkar/sadaqah mini tiles),
 *       badges, points, streakDays, overallPercent and dailyChallenge — so Flutter NEVER has to make 7 API calls
 *       to render this screen. All existing legacy endpoints (/journey/today, /progress, /badges) remain
 *       100% backward compatible — untouched fields, same old contracts for existing integrations.
 *     security: [ { bearerAuth: [] } ]
 *     parameters:
 *       - in: query
 *         name: weekDays
 *         schema: { type: integer, default: 7, minimum: 1, maximum: 365, example: 7 }
 *         description: Number of days back to calculate the weekly-summary 4 progress-bar percentages from.
 *       - in: query
 *         name: month
 *         schema: { type: integer, minimum: 1, maximum: 12, example: 9 }
 *         description: 1-indexed month for the heatmap calendar (defaults to current month).
 *       - in: query
 *         name: year
 *         schema: { type: integer, example: 2025 }
 *         description: 4-digit year for the heatmap calendar (defaults to current year).
 *     responses:
 *       200:
 *         description: ✅ Full Journey Dashboard — all 4 cards ready to render.
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
journeyRouter.get('/dashboard', authenticate, getJourneyDashboard);

/**
 * @openapi
 * /journey/weekly-summary:
 *   get:
 *     tags: ['Journey']
 *     summary: Weekly summary card — 4-category % progress bars (Prayer / Quran / Sadaqah / Dhikr)
 *     description: Standalone lazy-reload for the "ملخص الاسبوع" card (same shape as dashboard weeklySummaryCard).
 *                  Useful when Flutter wants to only refresh the weekly card without dashboard payload.
 *     security: [ { bearerAuth: [] } ]
 *     parameters:
 *       - in: query
 *         name: days
 *         schema: { type: integer, default: 7, minimum: 1, maximum: 365, example: 7 }
 *         description: How many trailing days to compute the 4 percentages from.
 *     responses:
 *       200:
 *         description: ✅ Weekly category percentages
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
journeyRouter.get('/weekly-summary', authenticate, getWeeklyCategorySummary);

/**
 * @openapi
 * /journey/monthly-heatmap:
 *   get:
 *     tags: ['Journey']
 *     summary: Monthly calendar heatmap (per-day status/percent + Arabic digits)
 *     description: Standalone swipeable prev/next calendar widget data (same shape as dashboard monthlyCalendarCard).
 *                  Each cell has day + dayAr (Eastern Arabic ١…٣١), weekdayIndex, status (done/partial/missed/future),
 *                  overallPercent (for color opacity), prayersCompleted/quranPages/adhkarCompleted/sadaqahAmount + isToday flag.
 *     security: [ { bearerAuth: [] } ]
 *     parameters:
 *       - in: query
 *         name: month
 *         schema: { type: integer, minimum: 1, maximum: 12, example: 9 }
 *         description: 1-indexed month to render (defaults to current month)
 *       - in: query
 *         name: year
 *         schema: { type: integer, example: 2025 }
 *         description: 4-digit calendar year (defaults to current year)
 *     responses:
 *       200:
 *         description: ✅ Monthly heatmap cells
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
journeyRouter.get('/monthly-heatmap', authenticate, getMonthlyCalendarHeatmap);

/**
 * @openapi
 * /journey/today:
 *   get:
 *     tags: ['Journey']
 *     summary: تقدم اليوم في "رحلتي" (صفحات القرآن + الأذكار + الصدقات)
 *     description: بيانات بطاقات "رحلتك اليومية" اللي في شاشة الرئيسية.
 *     security: [ { bearerAuth: [] } ]
 *     responses:
 *       200:
 *         description: ✅ تقدم اليوم
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: تقدم اليوم في رحلتي
 *               data:
 *                 date: '2026-07-27'
 *                 quran:
 *                   pages: 3
 *                   goal: 4
 *                   percent: 75
 *                 adhkar:
 *                   morningCompleted: true
 *                   eveningCompleted: false
 *                   overallCompleted: false
 *                   percent: 50
 *                 sadaqah:
 *                   amount: 350
 *                   goal: 1000
 *                   percent: 35
 *                   currency: EGP
 *                   currencyLabelAr: جنيه
 *                   currencyLabelEn: EGP
 *                 prayers:
 *                   completed: 3
 *                   total: 5
 *                   percent: 60
 *                 overallPercent: 58.75
 *               meta: null
 *               timestamp: '2026-07-27T10:30:00.000Z'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
journeyRouter.get('/today', authenticate, getJourneyToday);

/**
 * @openapi
 * /journey/badges:
 *   get:
 *     tags: ['Journey']
 *     summary: شارات الرحلة / Journey badges
 *     security: [ { bearerAuth: [] } ]
 *     responses:
 *       200:
 *         description: ✅ Badges payload
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
journeyRouter.get('/badges', authenticate, getJourneyBadges);

/**
 * @openapi
 * /journey/progress:
 *   get:
 *     tags: ['Journey']
 *     summary: تقدم الرحلة خلال عدد من الأيام الماضية
 *     description: إحصائيات رحلة المستخدم خلال الأيام الماضية (افتراضي 7 أيام) مع ملخص إجمالي.
 *     security: [ { bearerAuth: [] } ]
 *     parameters:
 *       - in: query
 *         name: days
 *         schema: { type: integer, default: 7, minimum: 1, maximum: 365, example: 7 }
 *         description: عدد الأيام للرجوع للخلف
 *     responses:
 *       200:
 *         description: ✅ تقدم الرحلة
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: تقدم الرحلة خلال آخر 7 أيام
 *               data:
 *                 periodDays: 7
 *                 summary:
 *                   totalQuranPages: 21
 *                   totalSadaqahAmount: 350
 *                   adhkarDaysCompleted: 5
 *                   prayersCompletedCount: 28
 *                   daysStreak: 7
 *                 daily:
 *                   - date: '2026-07-21'
 *                     quranPages: 2
 *                     sadaqah: 50
 *                     adhkarCompleted: true
 *                     prayersCompleted: 4
 *                     overallPercent: 80
 *                   - date: '2026-07-22'
 *                     quranPages: 4
 *                     sadaqah: 0
 *                     adhkarCompleted: false
 *                     prayersCompleted: 5
 *                     overallPercent: 55
 *               meta: null
 *               timestamp: '2026-07-27T10:30:00.000Z'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
journeyRouter.get('/progress', authenticate, getJourneyProgress);

/**
 * @openapi
 * /journey/quran-pages:
 *   patch:
 *     tags: ['Journey']
 *     summary: ضبط عدد صفحات القرآن المقروءة لليوم بقيمة محددة
 *     security: [ { bearerAuth: [] } ]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [pages]
 *             properties:
 *               pages:
 *                 type: integer
 *                 example: 4
 *                 description: "الإجمالي الجديد للصفحات لليوم"
 *           examples:
 *             default:
 *               summary: ضبط العدد إلى 4 صفحات
 *               value:
 *                 pages: 4
 *     responses:
 *       200:
 *         description: ✅ تم التحديث
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: تم تحديث صفحات القرآن لليوم
 *               data:
 *                 date: '2026-07-27'
 *                 quranPages: 4
 *                 goal: 4
 *                 percent: 100
 *                 overallPercent: 65
 *               meta: null
 *               timestamp: '2026-07-27T10:30:00.000Z'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
journeyRouter.patch('/quran-pages', authenticate, validate(quranPagesSetSchema), updateQuranPagesHandler);

/**
 * @openapi
 * /journey/quran-pages/increment:
 *   post:
 *     tags: ['Journey']
 *     summary: زيادة عدد صفحات القرآن بمقدار (بعد قراءة مجموعة صفحات جديدة)
 *     security: [ { bearerAuth: [] } ]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [pages]
 *             properties:
 *               pages:
 *                 type: integer
 *                 example: 2
 *                 description: "عدد الصفحات المقروءة الآن"
 *           examples:
 *             default:
 *               summary: زيادة بصفحتين
 *               value:
 *                 pages: 2
 *     responses:
 *       200:
 *         description: ✅ تمت الزيادة
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: تمت زيادة صفحات القرآن بنجاح
 *               data:
 *                 date: '2026-07-27'
 *                 quranPages: 5
 *                 addedPages: 2
 *                 goal: 4
 *                 percent: 125
 *                 overallPercent: 68
 *               meta: null
 *               timestamp: '2026-07-27T10:30:00.000Z'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
journeyRouter.post(
  '/quran-pages/increment',
  authenticate,
  validate(quranPagesIncrementSchema),
  incrementQuranPages,
);

/**
 * @openapi
 * /journey/adhkar:
 *   patch:
 *     tags: ['Journey']
 *     summary: تبديل حالة إكمال أذكار اليوم
 *     security: [ { bearerAuth: [] } ]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [completed]
 *             properties:
 *               completed: { type: boolean, example: true }
 *           examples:
 *             default:
 *               summary: وضع علامة أن أذكار اليوم مكتملة
 *               value:
 *                 completed: true
 *     responses:
 *       200:
 *         description: ✅ تم التحديث
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: تم تحديث حالة الأذكار بنجاح
 *               data:
 *                 date: '2026-07-27'
 *                 morningCompleted: true
 *                 eveningCompleted: true
 *                 overallCompleted: true
 *                 percent: 100
 *               meta: null
 *               timestamp: '2026-07-27T10:30:00.000Z'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
journeyRouter.patch('/adhkar', authenticate, validate(adhkarSchema), patchAdhkar);

/**
 * @openapi
 * /journey/sadaqah:
 *   get:
 *     tags: ['Journey']
 *     summary: Today's personal Sadaqah tracking (goal, categories, amount)
 *     description: >
 *       Personal sadaqah tracking only — no payments or gateways.
 *       Auth required; returns only the authenticated user's data.
 *     security: [ { bearerAuth: [] } ]
 *     responses:
 *       200:
 *         description: Today's sadaqah screen payload
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *   patch:
 *     tags: ['Journey']
 *     summary: تحديث مبلغ الصدقة لليوم
 *     security: [ { bearerAuth: [] } ]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: []
 *             properties:
 *               amount:
 *                 type: number
 *                 example: 50.0
 *                 description: "إجمالي الصدقة بالعملة المحلية (mode=set) أو الزيادة (mode=add). Optional if goal is sent."
 *               goal:
 *                 type: number
 *                 example: 1000
 *                 description: "Personal daily Sadaqah goal (EGP). Does not reset today's amount."
 *               category:
 *                 type: string
 *                 enum: [FOOD, CLOTHES, EDUCATION, MONEY, GENERAL]
 *                 description: "Optional UI category (backward-compatible)"
 *               mode:
 *                 type: string
 *                 enum: [set, add]
 *                 default: set
 *                 description: "set = replace today's total (existing Flutter contract); add = increment"
 *           examples:
 *             default:
 *               summary: تسجيل 50 جنيه صدقة (existing Flutter body)
 *               value:
 *                 amount: 50
 *             withCategory:
 *               summary: Add food sadaqah amount
 *               value:
 *                 amount: 100
 *                 category: FOOD
 *                 mode: add
 *     responses:
 *       200:
 *         description: ✅ تم التحديث
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: تم تحديث مبلغ الصدقة بنجاح
 *               data:
 *                 sadaqahAmount: 350
 *                 date: '2026-09-11'
 *                 amount: 350
 *                 goal: 1000
 *                 percent: 35
 *                 currency: EGP
 *               meta: null
 *               timestamp: '2026-09-11T10:30:00.000Z'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
journeyRouter.get('/sadaqah', authenticate, getSadaqah);
journeyRouter.patch('/sadaqah', authenticate, validate(sadaqahSchema), patchSadaqah);

/**
 * @openapi
 * /journey/prayer:
 *   patch:
 *     tags: ['Journey']
 *     summary: تسجيل أو إلغاء تسجيل صلاة معينة كـ "مكتملة" لليوم
 *     description: >
 *       يستخدم لوضع علامة "تم" على صلاة معينة (مثل الفجر أو الظهر) أو إزالة العلامة
 *       من خلال completed=false. بعد كل تعديل يرجع التحديث الكامل للصلوات الخمس
 *       مع حالة كل صلاة (detailedPrayers).
 *     security: [ { bearerAuth: [] } ]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [prayer]
 *             properties:
 *               prayer:
 *                 type: string
 *                 enum: [FAJR, DHUHR, ASR, MAGHRIB, ISHA]
 *                 example: FAJR
 *                 description: "مفتاح الصلاة (حروف كبيرة)"
 *               completed:
 *                 type: boolean
 *                 default: true
 *                 example: true
 *                 description: "true = علامة تم (default)، false = إزالة العلامة"
 *           examples:
 *             markFajrDone:
 *               summary: وضع علامة صلاة الفجر كـ "تم"
 *               value:
 *                 prayer: FAJR
 *                 completed: true
 *             unmarkDhuhr:
 *               summary: إزالة علامة صلاة الظهر
 *               value:
 *                 prayer: DHUHR
 *                 completed: false
 *     responses:
 *       200:
 *         description: ✅ تم التحديث
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Prayer marked as completed successfully
 *               data:
 *                 date: '2026-07-27'
 *                 prayer:
 *                   key: FAJR
 *                   nameAr: الفجر
 *                   nameEn: Fajr
 *                   timeHintAr: قبل شروق الشمس
 *                   timeHintEn: Before sunrise
 *                   completed: true
 *                 prayers:
 *                   completed: 3
 *                   total: 5
 *                   percent: 60
 *                   detailedPrayers:
 *                     - key: FAJR
 *                       order: 1
 *                       nameAr: الفجر
 *                       nameEn: Fajr
 *                       completed: true
 *                       completedAt: '2026-07-27T04:21:00.000Z'
 *                     - key: DHUHR
 *                       order: 2
 *                       nameAr: الظهر
 *                       nameEn: Dhuhr
 *                       completed: true
 *                       completedAt: '2026-07-27T12:30:00.000Z'
 *                     - key: ASR
 *                       order: 3
 *                       nameAr: العصر
 *                       nameEn: Asr
 *                       completed: true
 *                       completedAt: '2026-07-27T16:02:00.000Z'
 *                     - key: MAGHRIB
 *                       order: 4
 *                       nameAr: المغرب
 *                       nameEn: Maghrib
 *                       completed: false
 *                       completedAt: null
 *                     - key: ISHA
 *                       order: 5
 *                       nameAr: العشاء
 *                       nameEn: Isha
 *                       completed: false
 *                       completedAt: null
 *               meta: {}
 *               timestamp: '2026-07-27T10:30:00.000Z'
 *       400:
 *         description: ❌ prayer غير صحيح
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
journeyRouter.patch('/prayer', authenticate, validate(prayerSchema), patchPrayer);

/**
 * @openapi
 * /journey/prayers/{date}/{prayer}:
 *   put:
 *     tags: ['Journey']
 *     summary: تسجيل صلاة في يومها (لعلامات اتعملت من غير نت)
 *     description: >
 *       يسجل العلامة على اليوم المذكور نفسه، من النهارده لحد 7 أيام فاتوا. طلب مكرر بنفس القيمة لا يغير شيئًا.
 *     security: [ { bearerAuth: [] } ]
 *     parameters:
 *       - { in: path, name: date, required: true, schema: { type: string, format: date } }
 *       - { in: path, name: prayer, required: true, schema: { type: string, enum: [FAJR, DHUHR, ASR, MAGHRIB, ISHA] } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [completed]
 *             properties:
 *               completed: { type: boolean }
 *     responses:
 *       200:
 *         description: تم التحديث (نفس شكل رد PATCH /journey/prayer)
 *       400:
 *         description: تاريخ أو صلاة غير صحيحة
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
journeyRouter.put('/prayers/:date/:prayer', authenticate, validate(prayerForDaySchema), putPrayerForDay);

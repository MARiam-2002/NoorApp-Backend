import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth';
import { validate } from '../lib/validation';
import {
  getTodayHandler,
  incrementHandler,
  resetTodayHandler,
  changeDhikrHandler,
  getHistoryHandler,
} from '../controllers/tasbih.controller';
import { asyncHandler } from '../middleware/common';
import { sendSuccess } from '../shared/utils/response';
import { getDhikrArName, getDhikrEnName, getTasbihSummary } from '../services/tasbih.service';
import { DHIKR_GARDEN_COPY, DHIKR_GARDEN_HADITH, DHIKR_GARDEN_PHRASES, DHIKR_GARDEN_VERSION } from '../shared/data/dhikr-garden';

const DhikrEnum = z.enum([
  'SUBHAN_ALLAH',
  'ALHAMDULILLAH',
  'LA_ILAHA_ILLA_ALLAH',
  'ALLAHU_AKBAR',
  'ASTAGHFIRULLAH',
  'LA_HAWLA_WA_LA_QUWWATA_ILLA_BILLAH',
  'SUBHAN_ALLAHI_WA_BIHAMDIHI',
  'LA_ILAHA_ILLA_ALLAH_WAHDAHU',
  'SUBHAN_ALLAHI_WA_BIHAMDIHI_SUBHAN_ALLAHI_L_AZIM',
]);

const incrementTasbihSchema = z.object({
  amount: z.coerce.number().int().min(1).max(1000).default(1).optional(),
  dhikr: DhikrEnum.optional(),
});

const changeDhikrSchema = z.object({
  dhikr: DhikrEnum,
});

const tasbihHistorySchema = z.object({
  page: z.coerce.number().int().min(1).default(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30).optional(),
});

export const tasbihRouter = Router();

/**
 * «غراس الجنة» (public): which counter phrases grow the on-device garden, the evidence and the copy.
 * The garden itself is drawn and counted on the device; nothing is stored here.
 */
tasbihRouter.get('/garden', asyncHandler(async (req, res) => {
  z.object({}).strict().parse(req.query);
  res.setHeader('Cache-Control', 'public, max-age=86400');
  sendSuccess(res, {
    version: DHIKR_GARDEN_VERSION,
    ...DHIKR_GARDEN_COPY,
    phrases: DHIKR_GARDEN_PHRASES.map((p) => ({ ...p, dhikrAr: getDhikrArName(p.dhikr), dhikrEn: getDhikrEnName(p.dhikr) })),
    evidence: DHIKR_GARDEN_HADITH.map(({ id, leadAr, textAr, referenceAr }) => ({ id, leadAr, textAr, referenceAr })),
  }, 'Dhikr garden', req);
}));

/**
 * @openapi
 * /tasbih/today:
 *   get:
 *     tags: ['Tasbih']
 *     summary: حالة المسبحة لليوم الحالي
 *     description: |
 *       شاشة المسبحة الرئيسية. يقوم بإرجاع إجمالي التسبيحات اليوم، والذكر الحالي المختار، وهدف اليوم، وآخر تعديل للذكر.
 *
 *       البيانات المرجعة:
 *       - `todayCount`: عدد التسبيحات التي قام بها المستخدم اليوم
 *       - `currentDhikr`: اسم الذكر الحالي بالإنجليزي (مثل: SUBHAN_ALLAH)
 *       - `currentDhikrAr`: اسم الذكر بالعربي (مثل: سبحان الله)
 *       - `currentDhikrCount`: عدد مرات التكرار للذكر الحالي
 *       - `dailyGoal`: عدد التسبيحات المستهدف اليوم (افتراضي 99 أو حسب الإعدادات)
 *       - `lastDhikrChangeAt`: تاريخ آخر تغيير للذكر
 *       - `perDhikr`: عدد كل ذكر على حدة: `today` ما قيل اليوم (لا يتأثر بتصفير العداد) و`total` منذ بدأ العدّ لكل ذكر
 *
 *       هذا الاستدعاء هو الاستدعاء الأولي عند فتح شاشة المسبحة داخل تطبيق Flutter.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: بيانات المسبحة لليوم الحالي
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       $ref: '#/components/schemas/TasbihToday'
 *             example:
 *               success: true
 *               message: بيانات المسبحة لليوم
 *               data:
 *                 count: 156
 *                 dhikr: SUBHAN_ALLAH
 *                 dhikrAr: سبحان الله
 *                 todayCount: 156
 *                 currentDhikr: SUBHAN_ALLAH
 *                 currentDhikrAr: سبحان الله
 *                 currentDhikrCount: 57
 *                 dailyGoal: 99
 *                 progressPercent: 57.58
 *                 lastDhikrChangeAt: '2026-07-27T09:15:30.000Z'
 *                 perDhikr:
 *                   - { dhikr: SUBHAN_ALLAH, dhikrAr: سبحان الله, dhikrEn: Glory be to Allah, today: 57, total: 640 }
 *                   - { dhikr: ALHAMDULILLAH, dhikrAr: الحمد لله, dhikrEn: All praise is due to Allah, today: 99, total: 310 }
 *               meta: null
 *               timestamp: '2026-07-27T10:30:00.000Z'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
tasbihRouter.get('/today', authenticate, getTodayHandler);

/**
 * @openapi
 * /tasbih/history:
 *   get:
 *     tags: ['Tasbih']
 *     summary: سجل التسبيحات السابق مع تقسيم الصفحات
 *     description: قائمة بتاريخ التسبيحات اليومية للمستخدم لجميع الأيام السابقة. تستخدم في شاشة السجل أو الإحصائيات داخل المسبحة.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/PageParam'
 *       - $ref: '#/components/parameters/LimitParam'
 *     responses:
 *       200:
 *         description: قائمة سجل التسبيحات
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/PaginatedResponse'
 *             example:
 *               success: true
 *               message: سجل التسبيحات
 *               data:
 *                 - date: '2026-07-27'
 *                   totalCount: 156
 *                   dhikrStats:
 *                     - dhikr: SUBHAN_ALLAH
 *                       dhikrAr: سبحان الله
 *                       count: 99
 *                     - dhikr: ALHAMDULILLAH
 *                       dhikrAr: الحمد لله
 *                       count: 57
 *                 - date: '2026-07-26'
 *                   totalCount: 297
 *                   dhikrStats:
 *                     - dhikr: LA_ILAHA_ILLA_ALLAH
 *                       dhikrAr: لا إله إلا الله
 *                       count: 198
 *                     - dhikr: ALLAHU_AKBAR
 *                       dhikrAr: الله أكبر
 *                       count: 99
 *               meta:
 *                 page: 1
 *                 limit: 30
 *                 total: 120
 *                 totalPages: 4
 *                 hasNext: true
 *                 hasPrev: false
 *               timestamp: '2026-07-27T10:30:00.000Z'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
const tasbihSummarySchema = z.object({
  days: z.coerce.number().int().min(1).max(366).default(7).optional(),
});

/**
 * @openapi
 * /tasbih/summary:
 *   get:
 *     tags: ['Tasbih']
 *     summary: ملخص التسبيح لآخر أيام (أسبوع أو شهر)
 *     description: |
 *       المجموع والمتوسط اليومي وأفضل يوم والأيام المتتالية وتوزيع الأذكار لآخر `days` يوماً تنتهي اليوم بتوقيت المستخدم.
 *       الأيام بلا تسبيح تظهر بصفر. رقم اليوم هو ما قيل فيه حتى لو صُفّر العداد.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: days
 *         schema: { type: integer, minimum: 1, maximum: 366, default: 7 }
 *     responses:
 *       200:
 *         description: الملخص
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
tasbihRouter.get('/summary', authenticate, validate(tasbihSummarySchema, 'query'), asyncHandler(async (req, res) => {
  const { days } = req.query as unknown as { days?: number };
  sendSuccess(res, await getTasbihSummary(req.user!.sub, days ?? 7), 'Tasbih summary', req);
}));

tasbihRouter.get(
  '/history',
  authenticate,
  validate(tasbihHistorySchema, 'query'),
  getHistoryHandler,
);

/**
 * @openapi
 * /tasbih/increment:
 *   post:
 *     tags: ['Tasbih']
 *     summary: زيادة عداد المسبحة بمقدار واحد
 *     description: |
 *       هذا هو النقطة الأساسية عند النقر على الزر الدائري في منتصف شاشة المسبحة. يقوم بزيادة عداد الذكر الحالي وعداد اليوم بواحد، ثم يقوم بإرجاع التعداد الجديد لتحديث واجهة المستخدم مباشرة دون الحاجة لإعادة استدعاء بيانات اليوم كاملة.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/TasbihIncrementRequest'
 *           examples:
 *             default:
 *               summary: زيادة بمقدار واحد (افتراضي)
 *               value:
 *                 amount: 1
 *             plus5:
 *               summary: زيادة بخمس (مثال ثانوي)
 *               value:
 *                 amount: 5
 *             offline:
 *               summary: عدّات ذكر معيّن أُرسلت بعد عودة الاتصال
 *               value:
 *                 amount: 12
 *                 dhikr: SUBHAN_ALLAH
 *     responses:
 *       200:
 *         description: تم زيادة العداد بنجاح
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       $ref: '#/components/schemas/TasbihToday'
 *             example:
 *               success: true
 *               message: تم زيادة العداد بنجاح
 *               data:
 *                 todayCount: 157
 *                 currentDhikr: SUBHAN_ALLAH
 *                 currentDhikrAr: سبحان الله
 *                 currentDhikrCount: 58
 *                 dailyGoal: 99
 *                 progressPercent: 58.59
 *                 lastDhikrChangeAt: '2026-07-27T09:15:30.000Z'
 *               meta: null
 *               timestamp: '2026-07-27T10:30:01.000Z'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
tasbihRouter.post(
  '/increment',
  authenticate,
  validate(incrementTasbihSchema),
  incrementHandler,
);

/**
 * @openapi
 * /tasbih/reset:
 *   post:
 *     tags: ['Tasbih']
 *     summary: إعادة ضبط عداد اليوم للصفر
 *     description: يقوم بإعادة ضبط عداد اليوم والذكر الحالي للقيمة الصفرية. يقوم بحفظ المجموع في سجل التاريخ قبل إعادة الضبط لعدم ضياع البيانات. يستخدم من زر إعادة الضبط في شاشة المسبحة.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: تمت إعادة ضبط العداد بنجاح
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       $ref: '#/components/schemas/TasbihToday'
 *             example:
 *               success: true
 *               message: تمت إعادة ضبط العداد بنجاح
 *               data:
 *                 todayCount: 0
 *                 currentDhikr: SUBHAN_ALLAH
 *                 currentDhikrAr: سبحان الله
 *                 currentDhikrCount: 0
 *                 dailyGoal: 99
 *                 progressPercent: 0
 *                 lastDhikrChangeAt: '2026-07-27T10:30:00.000Z'
 *               meta: null
 *               timestamp: '2026-07-27T10:30:00.000Z'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
tasbihRouter.post('/reset', authenticate, resetTodayHandler);

/**
 * @openapi
 * /tasbih/change-dhikr:
 *   patch:
 *     tags: ['Tasbih']
 *     summary: تغيير الذكر الحالي
 *     description: |
 *       يستخدم عند فتح قائمة تغيير الذكر أو النقر على اسم الذكر أعلى الدائرة في الشاشة الرئيسية للمسبحة.
 *
 *       القيم المتاحة للذكر:
 *       - SUBHAN_ALLAH → سبحان الله
 *       - ALHAMDULILLAH → الحمد لله
 *       - LA_ILAHA_ILLA_ALLAH → لا إله إلا الله
 *       - ALLAHU_AKBAR → الله أكبر
 *       - ASTAGHFIRULLAH → أستغفر الله
 *       - LA_HAWLA_WA_LA_QUWWATA_ILLA_BILLAH → لا حول ولا قوة إلا بالله
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/TasbihChangeDhikrRequest'
 *           examples:
 *             default:
 *               summary: تغيير الذكر إلى الحمد لله
 *               value:
 *                 dhikr: ALHAMDULILLAH
 *     responses:
 *       200:
 *         description: تم تغيير الذكر بنجاح
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       $ref: '#/components/schemas/TasbihToday'
 *             example:
 *               success: true
 *               message: تم تغيير الذكر بنجاح
 *               data:
 *                 todayCount: 156
 *                 currentDhikr: ALHAMDULILLAH
 *                 currentDhikrAr: الحمد لله
 *                 currentDhikrCount: 0
 *                 dailyGoal: 99
 *                 progressPercent: 0
 *                 lastDhikrChangeAt: '2026-07-27T10:30:00.000Z'
 *               meta: null
 *               timestamp: '2026-07-27T10:30:00.000Z'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
tasbihRouter.patch(
  '/change-dhikr',
  authenticate,
  validate(changeDhikrSchema),
  changeDhikrHandler,
);

import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth';
import { validate } from '../lib/validation';
import { asyncHandler } from '../middleware/common';
import { sendSuccess } from '../shared/utils/response';
import { getQuranAudioCatalog, getQuranAudioPlaylist } from '../services/quran-audio-playlist.service';
import {
  listSurahsHandler,
  getSurahHandler,
  listAyahsHandler,
  listBookmarksHandler,
  createBookmarkHandler,
  updateBookmarkHandler,
  deleteBookmarkHandler,
  getLastReadHandler,
  updateLastReadHandler,
  listReadingHistoryHandler,
  recordReadingHistoryHandler,
  getKhatmahHandler,
  updateKhatmahHandler,
  resetKhatmahHandler,
  listJuzHandler,
  listJuzSurahsHandler,
  listAyahsByPageHandler,
  getKhatmahStatsHandler,
  searchQuranHandler,
  getRandomAyahHandler,
  getFullQuranCatalogHandler,
  getQuranStaticMetaHandler,
  listAyahsByJuzHandler,
  importLocalDataHandler,
  listRecitersHandler,
  listTafsirsHandler,
  listTranslationsHandler,
  getAyahAudioHandler,
  getAyahTafsirHandler,
  getSurahTafsirHandler,
  getAyahTranslationHandler,
  listSajdahVersesCatalogHandler,
  getSajdahUserProgressHandler,
  toggleSajdahVerseHandler,
} from '../controllers/quran.controller';
import {
  getKhatmahPlanHandler,
  startKhatmahPlanHandler,
  clearKhatmahPlanHandler,
  startKhatmahPlanSchema,
} from '../controllers/khatmah-plan.controller';

const surahIdParamSchema = z.object({
  surahId: z.coerce.number().int().min(1).max(114),
});

const juzNumberParamSchema = z.object({
  juzNumber: z.coerce.number().int().min(1).max(30),
});

const pageNumberParamSchema = z.object({
  pageNumber: z.coerce.number().int().min(1).max(604),
});

const listAyahsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1).optional(),
  perPage: z.coerce.number().int().min(1).max(200).default(20).optional(),
});

const createBookmarkSchema = z.object({
  surahId: z.coerce.number().int().min(1).max(114),
  ayahNumber: z.coerce.number().int().min(1).optional(),
  page: z.coerce.number().int().min(1).max(604).optional(),
  note: z.string().max(500).optional(),
}).refine((d) => d.ayahNumber != null || d.page != null, { message: 'Either ayahNumber or page is required for a bookmark', path: ['ayahNumber', 'page'] });

const updateBookmarkSchema = z.object({
  note: z.string().max(500).default(''),
});

const bookmarkIdParamSchema = z.object({
  bookmarkId: z.string().min(1),
});

const updateLastReadSchema = z.object({
  surahId: z.coerce.number().int().min(1).max(114),
  ayahNumber: z.coerce.number().int().min(1).optional().default(1),
  page: z.coerce.number().int().min(1).max(604),
});

const readingHistoryQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20).optional(),
});

const recordReadingHistorySchema = z.object({
  surahId: z.coerce.number().int().min(1).max(114),
  fromAyah: z.coerce.number().int().min(1).optional(),
  toAyah: z.coerce.number().int().min(1).optional(),
  pagesRead: z.coerce.number().int().min(1).max(604),
});

const updateKhatmahSchema = z.object({
  surahId: z.coerce.number().int().min(1).max(114),
  currentPage: z.coerce.number().int().min(1).max(604),
  pagesRead: z.coerce.number().int().min(1).max(604).optional(),
});

const searchQuranQuerySchema = z.object({
  q: z.string().min(1).max(500),
  page: z.coerce.number().int().min(1).default(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(20).optional(),
});

const getAyahAudioQuerySchema = z.object({
  surahId: z.coerce.number().int().min(1).max(114),
  ayahNumber: z.coerce.number().int().min(1),
  // Contract uses `reciter`; Flutter catalogs also send `reciterId` / `id`
  reciter: z.string().min(1).optional(),
  reciterId: z.string().min(1).optional(),
  id: z.string().min(1).optional(),
});

const getAyahTafsirQuerySchema = z.object({
  surahId: z.coerce.number().int().min(1).max(114),
  ayahNumber: z.coerce.number().int().min(1),
  source: z.string().min(1).optional(),
  tafsirId: z.string().min(1).optional(),
  id: z.string().min(1).optional(),
  // The HTML copy repeats the text; sent only to a client that renders it.
  includeHtml: z.enum(['1', 'true', '0', 'false']).optional(),
});

const getSurahTafsirQuerySchema = z.object({
  surahId: z.coerce.number().int().min(1).max(114),
  source: z.string().min(1).optional(),
  tafsirId: z.string().min(1).optional(),
  id: z.string().min(1).optional(),
});

const getAyahTranslationQuerySchema = z.object({
  surahId: z.coerce.number().int().min(1).max(114),
  ayahNumber: z.coerce.number().int().min(1),
  source: z.string().min(1).optional(),
  translationId: z.string().min(1).optional(),
  id: z.string().min(1).optional(),
});

export const quranRouter = Router();

const audioPlaylistQuerySchema = z.object({
  surahId: z.coerce.number().int().min(1).max(114),
  reciterId: z.string().min(1).max(100).optional(),
  fromAyah: z.coerce.number().int().min(1).max(286).optional(),
  toAyah: z.coerce.number().int().min(1).max(286).optional(),
  qualityKbps: z.coerce.number().int().positive().optional(),
  repeatEach: z.coerce.number().int().min(1).max(50).optional(),
  repeatRange: z.coerce.number().int().min(1).max(50).optional(),
});

/**
 * @openapi
 * /quran/audio/catalog:
 *   get:
 *     tags: ['Quran']
 *     summary: Public versioned Quran audio catalog with configured qualities
 *     responses:
 *       200:
 *         description: Standard Noor envelope containing schemaVersion, catalogVersion and reciters
 * /quran/audio/playlist:
 *   get:
 *     tags: ['Quran']
 *     summary: Ordered verse audio URLs for a surah or inclusive verse range
 *     parameters:
 *       - in: query
 *         name: surahId
 *         required: true
 *         schema: { type: integer, minimum: 1, maximum: 114 }
 *       - in: query
 *         name: reciterId
 *         schema: { type: string }
 *       - in: query
 *         name: fromAyah
 *         schema: { type: integer, minimum: 1, maximum: 286 }
 *       - in: query
 *         name: toAyah
 *         schema: { type: integer, minimum: 1, maximum: 286 }
 *       - in: query
 *         name: qualityKbps
 *         schema: { type: integer, minimum: 1 }
 *     responses:
 *       200:
 *         description: Standard Noor envelope containing reader metadata and ordered verse items
 *       400:
 *         description: Invalid verse coordinates, reader or quality
 */
quranRouter.get('/audio/catalog', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=300');
  sendSuccess(res, await getQuranAudioCatalog(), 'Quran audio catalog retrieved', req);
}));
quranRouter.get('/audio/playlist', validate(audioPlaylistQuerySchema, 'query'), asyncHandler(async (req, res) => {
  const query = audioPlaylistQuerySchema.parse(req.query);
  res.setHeader('Cache-Control', 'public, max-age=300');
  sendSuccess(res, getQuranAudioPlaylist(query), 'Quran audio playlist retrieved', req);
}));

// ===== Ayat as-Sajdah (آيات السجود) — 3 new additive-only routes =====

/**
 * @openapi
 * /quran/sajdah-verses:
 *   get:
 *     tags: ['Quran']
 *     summary: قائمة ثابتة لآيات السجود (10 معتقدة أو 15 شاملة)
 *     description: |
 *       Public (غير محمي) — يُستخدم لعرض قائمة آيات السجود في شاشة "سجل السجود" (scope=muataqidah = 10 آية)
 *       أو شاشة "قائمة الآيات" (scope=full = 15 آية شاملة لاختلاف المذاهب).
 *       لا يحمل حالة المستخدم — استخدم /quran/sajdah-verses/my-progress للحالة الشخصية + الشارات (تم/لم يتم السجود).
 *     parameters:
 *       - in: query
 *         name: scope
 *         schema: { type: string, enum: [full, muataqidah], default: full }
 *         description: muataqidah = 10 آيات فقط (المعتقدة عند أهل السنة) — full = 15 آية شاملة.
 *     responses:
 *       200:
 *         description: ✅ قائمة آيات السجود مع نص كل آية بالعربي والإنجليزي.
 */
quranRouter.get('/sajdah-verses', listSajdahVersesCatalogHandler);

/**
 * @openapi
 * /quran/sajdah-verses/my-progress:
 *   get:
 *     tags: ['Quran']
 *     summary: تقدم المستخدم في أداء آيات السجود (مع الشارات ✓/○ لكل آية + العداد العلوي)
 *     description: |
 *       محمي (Bearer Auth) — يرجع ملخص التقدم العلوي (كم سجدة اكتملت من 10 / كم من 15)
 *       مع كل صف من الآيات ودرجته "تم السجود / لم يتم السجود" لليستخدمها شريط التبديل (Tabs) في Flutter.
 *     security: [ { bearerAuth: [] } ]
 *     parameters:
 *       - in: query
 *         name: scope
 *         schema: { type: string, enum: [full, muataqidah], default: full }
 *     responses:
 *       200: { description: ✅ ملخص وصفوف التقدم لكل آية }
 *       401: { description: ❌ غير مصرح به (missing token) }
 */
quranRouter.get('/sajdah-verses/my-progress', authenticate, getSajdahUserProgressHandler);

/**
 * @openapi
 * /quran/sajdah-verses/{surahId}/{ayahNumber}:
 *   patch:
 *     tags: ['Quran']
 *     summary: تبديل حالة "تم/لم يتم السجود" لآية سجود واحدة (toggle أو set مباشر)
 *     description: |
 *       محمي (Bearer Auth) — عند الضغط على الدائرة المربعة/الشاشة في كل صف، يُرسل هذا الطلب.
 *       إذا وجد body.completed = true/false يُستخدم كقيمة نهائية؛ وإلا يعمل Toggle على القيمة الحالية.
 *       يرجع كل الـ summary + الصفوف المحدثة فورًا، فلا تحتاج Flutter لاستدعاء ثاني بعد العملية.
 *       عند أول تسجيل "تم السجود" لآية معينة، يحصل المستخدم على 20 نقطة إضافية في User.points.
 *     security: [ { bearerAuth: [] } ]
 *     parameters:
 *       - in: path
 *         name: surahId
 *         schema: { type: integer, example: 7 }
 *         required: true
 *         description: رقم السورة (مثلاً 7 للأعراف)
 *       - in: path
 *         name: ayahNumber
 *         schema: { type: integer, example: 206 }
 *         required: true
 *         description: رقم الآية داخل السورة (مثلاً 206)
 *       - in: query
 *         name: scope
 *         schema: { type: string, enum: [full, muataqidah], default: full }
 *         description: أي scope تريد إرجاع البيانات المحدثة به (متطابق للـ tabs المعروضة)
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               completed: { type: boolean, nullable: true, description: "True = تم السجود, False = لم يتم, omit = toggle." }
 *     responses:
 *       200: { description: ✅ تم التبديل بنجاح + بيانات محدثة فورًا (summary + rows). }
 *       400: { description: ❌ الآية المطلوبة ليست من آيات السجود في القائمة الكانونية. }
 */
const sajdahPathParamSchema = z.object({
  surahId: z.coerce.number().int().min(1).max(114),
  ayahNumber: z.coerce.number().int().min(1),
});
quranRouter.patch(
  '/sajdah-verses/:surahId/:ayahNumber',
  authenticate,
  validate(sajdahPathParamSchema, 'params'),
  toggleSajdahVerseHandler,
);

/**
 * @openapi
 * /quran/surahs:
 *   get:
 *     tags: ['Quran']
 *     summary: قائمة جميع سور القرآن الكريم
 *     description: يعرض قائمة بالـ 114 سورة مع الاسم العربي والإنجليزي وعدد الآيات وعدد الصفحات.
 *     responses:
 *       200:
 *         description: ✅ قائمة السور
 */
quranRouter.get('/surahs', listSurahsHandler);

/**
 * @openapi
 * /quran/surahs/{surahId}:
 *   get:
 *     tags: ['Quran']
 *     summary: تفاصيل سورة معينة
 *     parameters:
 *       - in: path
 *         name: surahId
 *         required: true
 *         schema: { type: integer, example: 1 }
 *         description: رقم السورة (من 1 إلى 114) - مثلاً الفاتحة = 1
 *     responses:
 *       200:
 *         description: ✅ تفاصيل السورة
 *       404:
 *         description: ❌ السورة غير موجودة
 */
quranRouter.get('/surahs/:surahId', validate(surahIdParamSchema, 'params'), getSurahHandler);

/**
 * @openapi
 * /quran/surahs/{surahId}/ayahs:
 *   get:
 *     tags: ['Quran']
 *     summary: قائمة آيات سورة معينة (صفحات مفصولة)
 *     parameters:
 *       - in: path
 *         name: surahId
 *         required: true
 *         schema: { type: integer }
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: perPage
 *         schema: { type: integer, default: 20, minimum: 1, maximum: 200 }
 *     responses:
 *       200:
 *         description: ✅ قائمة الآيات
 */
quranRouter.get(
  '/surahs/:surahId/ayahs',
  validate(surahIdParamSchema, 'params'),
  validate(listAyahsQuerySchema, 'query'),
  listAyahsHandler,
);

/**
 * @openapi
 * /quran/bookmarks:
 *   get:
 *     tags: ['Quran']
 *     summary: قائمة علامات القرآن للمستخدم
 *     security: [ { bearerAuth: [] } ]
 *     responses:
 *       200: { description: ✅ قائمة العلامات }
 */
quranRouter.get('/bookmarks', authenticate, listBookmarksHandler);

/**
 * @openapi
 * /quran/bookmarks:
 *   post:
 *     tags: ['Quran']
 *     summary: إضافة علامة جديدة في القرآن
 *     description: حفظ آية معينة للرجوع لها لاحقاً.
 *     security: [ { bearerAuth: [] } ]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [surahId, ayahNumber]
 *             properties:
 *               surahId: { type: integer, example: 2 }
 *               ayahNumber: { type: integer, example: 255 }
 *               note:
 *                 type: string
 *                 nullable: true
 *                 example: "آية الكرسي - قرأتها صباحاً"
 *     responses:
 *       201: { description: ✅ تمت إضافة العلامة }
 *       409: { description: ❌ الآية محفوظة بالفعل }
 */
quranRouter.post(
  '/bookmarks',
  authenticate,
  validate(createBookmarkSchema),
  createBookmarkHandler,
);

/**
 * @openapi
 * /quran/bookmarks/{bookmarkId}:
 *   delete:
 *     tags: ['Quran']
 *     summary: حذف علامة قرآن
 *     security: [ { bearerAuth: [] } ]
 *     parameters:
 *       - in: path
 *         name: bookmarkId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       204: { description: ✅ تم الحذف }
 */
quranRouter.delete(
  '/bookmarks/:bookmarkId',
  authenticate,
  validate(bookmarkIdParamSchema, 'params'),
  deleteBookmarkHandler,
);

/**
 * @openapi
 * /quran/bookmarks/{bookmarkId}:
 *   patch:
 *     tags: ['Quran']
 *     summary: تعديل ملاحظة علامة قرآن موجودة
 *     description: تحديث حقل النص الملاحظة (note) لعلامة قرآن موجودة.
 *     security: [ { bearerAuth: [] } ]
 *     parameters:
 *       - in: path
 *         name: bookmarkId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               note: { type: string, maxLength: 500, example: "آية الكرسي - قرأتها بعد صلاة الفجر" }
 *     responses:
 *       200: { description: ✅ تم تحديث الملاحظة }
 *       404: { description: ❌ العلامة غير موجودة أو تنتمي لمستخدم آخر }
 */
quranRouter.patch(
  '/bookmarks/:bookmarkId',
  authenticate,
  validate(bookmarkIdParamSchema, 'params'),
  validate(updateBookmarkSchema),
  updateBookmarkHandler,
);

/**
 * @openapi
 * /quran/last-read:
 *   get:
 *     tags: ['Quran']
 *     summary: آخر موضع قرأه المستخدم (متابعة القراءة)
 *     security: [ { bearerAuth: [] } ]
 *     responses:
 *       200: { description: ✅ آخر قراءة }
 */
quranRouter.get('/last-read', authenticate, getLastReadHandler);

/**
 * @openapi
 * /quran/last-read:
 *   put:
 *     tags: ['Quran']
 *     summary: تحديث آخر موضع قرأه المستخدم
 *     description: يستدعى هذا تلقائياً في الـ Flutter كلما تغيرت الآية المعروضة في الشاشة.
 *     security: [ { bearerAuth: [] } ]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [surahId, ayahNumber]
 *             properties:
 *               surahId: { type: integer, example: 2 }
 *               ayahNumber: { type: integer, example: 286 }
 *               page: { type: integer, nullable: true, example: 60 }
 *     responses:
 *       200: { description: ✅ تم التحديث }
 */
quranRouter.put('/last-read', authenticate, validate(updateLastReadSchema), updateLastReadHandler);

/**
 * @openapi
 * /quran/reading-history:
 *   get:
 *     tags: ['Quran']
 *     summary: سجل عمليات القراءة السابقة
 *     security: [ { bearerAuth: [] } ]
 *     parameters:
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: perPage
 *         schema: { type: integer, default: 20 }
 *     responses:
 *       200: { description: ✅ سجل القراءة }
 */
quranRouter.get(
  '/reading-history',
  authenticate,
  validate(readingHistoryQuerySchema, 'query'),
  listReadingHistoryHandler,
);

/**
 * @openapi
 * /quran/reading-history:
 *   post:
 *     tags: ['Quran']
 *     summary: تسجيل قراءة آيات جديدة (في نهاية الجلسة)
 *     security: [ { bearerAuth: [] } ]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [surahId, ayahFrom, ayahTo]
 *             properties:
 *               surahId: { type: integer, example: 2 }
 *               ayahFrom: { type: integer, example: 1 }
 *               ayahTo: { type: integer, example: 20 }
 *     responses:
 *       201: { description: ✅ تم تسجيل القراءة }
 */
quranRouter.post(
  '/reading-history',
  authenticate,
  validate(recordReadingHistorySchema),
  recordReadingHistoryHandler,
);

/**
 * @openapi
 * /quran/khatmah:
 *   get:
 *     tags: ['Quran']
 *     summary: حالة الختمة الحالية للمستخدم
 *     description: |
 *       بيانات استكمال الختمة: السورة الحالية، الصفحة الحالية، إجمالي الصفحات المقروءة.
 *     security: [ { bearerAuth: [] } ]
 *     responses:
 *       200: { description: ✅ حالة الختمة }
 */
quranRouter.get('/khatmah', authenticate, getKhatmahHandler);

/**
 * @openapi
 * /quran/khatmah/progress:
 *   patch:
 *     tags: ['Quran']
 *     summary: تحديث تقدم الختمة (الانتقال لصفحة أو سورة جديدة)
 *     security: [ { bearerAuth: [] } ]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               surahId: { type: integer, example: 3 }
 *               currentPage: { type: integer, example: 40 }
 *     responses:
 *       200: { description: ✅ تم تحديث التقدم }
 */
quranRouter.patch(
  '/khatmah/progress',
  authenticate,
  validate(updateKhatmahSchema),
  updateKhatmahHandler,
);

/**
 * @openapi
 * /quran/juz:
 *   get:
 *     tags: ['Quran']
 *     summary: قائمة الأجزاء الثلاثين للقرآن الكريم (Tab شاشة الاجزاء)
 *     description: |
 *       يعرض 30 جزءاً (الجزء الأول..الجزء الثلاثون) مع الاسم العربي والإنجليزي،
 *       عدد الآيات، الصفحة الأولى والأخيرة، والسورة الاولى داخل كل جزء (عرض بيانات شاشة 2).
 *     responses:
 *       200:
 *         description: ✅ قائمة الأجزاء
 */
quranRouter.get('/juz', listJuzHandler);

/**
 * @openapi
 * /quran/juz/{juzNumber}/surahs:
 *   get:
 *     tags: ['Quran']
 *     summary: سور الجزء المحدد (عند الضغط على جزء في القائمة)
 *     parameters:
 *       - in: path
 *         name: juzNumber
 *         required: true
 *         schema: { type: integer, minimum: 1, maximum: 30, example: 2 }
 *         description: رقم الجزء (1 إلى 30)
 *     responses:
 *       200: { description: ✅ سور الجزء }
 *       400: { description: ❌ رقم جزء غير صالح (1..30) }
 */
quranRouter.get(
  '/juz/:juzNumber/surahs',
  validate(juzNumberParamSchema, 'params'),
  listJuzSurahsHandler,
);

/**
 * @openapi
 * /quran/pages/{pageNumber}:
 *   get:
 *     tags: ['Quran']
 *     summary: صفحة قرآن مادية بالكامل حسب رقم صفحة المصحف (شاشة قارئ القرآن)
 *     description: |
 *       يعرض كل الآيات الموجودة فعلياً في الصفحة المادية رقم pageNumber من مصحف الملك فهد
 *       (إجمالي الصفحات = 604). يستخدم هذا في شاشة القارئ بدلاً من pagination حسب عدد الآيات.
 *     parameters:
 *       - in: path
 *         name: pageNumber
 *         required: true
 *         schema: { type: integer, minimum: 1, maximum: 604, example: 35 }
 *         description: رقم الصفحة في المصحف (1..604)
 *     responses:
 *       200: { description: ✅ محتوى الصفحة (الآيات + السور التي تحتويها) }
 *       400: { description: ❌ رقم صفحة غير صالح (1..604) }
 */
quranRouter.get(
  '/pages/:pageNumber',
  validate(pageNumberParamSchema, 'params'),
  listAyahsByPageHandler,
);

/**
 * @openapi
 * /quran/khatmah/stats:
 *   get:
 *     tags: ['Quran']
 *     summary: بيانات شاشة استكمال الختمة الكاملة (هدف اليوم + ستريك + الإحصائيات)
 *     description: |
 *       المخصص لشاشة "استكمال الختمة": (1) بيانات الختمة الأساسية مثل السورة الحالية والتقدم،
 *       (2) dailyGoal: هدف اليوم (صفحات/5 + ما قرأه اليوم + باقي للهدف)،
 *       (3) stats: عدد الأيام المتتالية للقراءة + عدد الختمات المنتهية + إجمالي الصفحات المقروءة.
 *     security: [ { bearerAuth: [] } ]
 *     responses:
 *       200: { description: ✅ بيانات الختمة مع الإحصائيات }
 */
quranRouter.get('/khatmah/stats', authenticate, getKhatmahStatsHandler);

/**
 * @openapi
 * /quran/khatmah/plan:
 *   get:
 *     tags: ['Quran']
 *     summary: Get active flexible khatmah plan + today's ward
 *     security: [ { bearerAuth: [] } ]
 *   post:
 *     tags: ['Quran']
 *     summary: Start a new khatmah plan (durationDays XOR juzPerMonth)
 *     security: [ { bearerAuth: [] } ]
 *   delete:
 *     tags: ['Quran']
 *     summary: Clear active plan (return to free-form)
 *     security: [ { bearerAuth: [] } ]
 */
quranRouter.get('/khatmah/plan', authenticate, getKhatmahPlanHandler);
quranRouter.post(
  '/khatmah/plan',
  authenticate,
  validate(startKhatmahPlanSchema),
  startKhatmahPlanHandler,
);
quranRouter.delete('/khatmah/plan', authenticate, clearKhatmahPlanHandler);

// ============================================================
//  Round 2 NEW ENDPOINTS: Reset Khatmah, Quran Search, Random Ayah
// ============================================================

/**
 * @openapi
 * /quran/khatmah/reset:
 *   post:
 *     tags: ['Quran']
 *     summary: تصفير الختمة وبداية ختمة جديدة (سورة البقرة صفحة 1)
 *     description: |
 *       يستخدم هذا بعد إكمال المستخدم الختمة الحالية وإتمام الصفحة 604،
 *       لبدء ختمة جديدة من الصفر (سورة البقرة صفحة 1 وإجمالي صفحات مقروءة = 0).
 *     security: [ { bearerAuth: [] } ]
 *     responses:
 *       200: { description: ✅ تم تصفير الختمة وبداية ختمة جديدة }
 */
quranRouter.post('/khatmah/reset', authenticate, resetKhatmahHandler);

/**
 * @openapi
 * /quran/search:
 *   get:
 *     tags: ['Quran']
 *     summary: بحث نصي في آيات القرآن الكريم (case-insensitive)
 *     description: |
 *       يعيد الآيات التي تحوي عبارة البحث داخل نص الآية بالعربية. كل نتيجة
 *       تشير إلى السورة التابعة لها وصفحة المصحف ورقم الجزء.
 *     parameters:
 *       - in: query
 *         name: q
 *         required: true
 *         schema: { type: string, minLength: 1, maxLength: 500, example: "الرحمن الرحيم" }
 *         description: كلمة أو عبارة البحث داخل نص الآيات
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 20, minimum: 1, maximum: 200 }
 *     responses:
 *       200: { description: ✅ نتائج البحث (عدد النتائج + الصفحات + الآيات المثراة) }
 *       400: { description: ❌ مطلوب معامل q عبارة البحث (min 1 حرف) }
 */
quranRouter.get('/search', validate(searchQuranQuerySchema, 'query'), searchQuranHandler);

/**
 * @openapi
 * /quran/ayahs/random:
 *   get:
 *     tags: ['Quran']
 *     summary: آية عشوائية من القرآن الكريم مع تفاصيل السورة
 *     description: |
 *       يوفر آية عشوائية لاستخدامها في (آية اليوم، عرض ويدجيت، لعبة تحدي اليوم،
 *       أو اقتباس سريع). يضم تفاصيل السورة ورقم الصفحة والجزء.
 *     responses:
 *       200: { description: ✅ آية عشوائية مع تفاصيل السورة التابعة لها }
 */
quranRouter.get('/ayahs/random', getRandomAyahHandler);

// ============================================================
//  Round 3 NEW ENDPOINTS: Offline Quran Catalog + Juz Ayahs
// ============================================================

/**
 * @openapi
 * /quran/static-meta:
 *   get:
 *     tags: ['Quran']
 *     summary: Lightweight Quran offline catalog version (no ayah payload)
 *     description: |
 *       Public. Flutter compares catalogVersion/contentHash to local cache.
 *       If unchanged, skip GET /quran/full-catalog.
 *     responses:
 *       200:
 *         description: Quran static meta
 */
quranRouter.get('/static-meta', getQuranStaticMetaHandler);

/**
 * @openapi
 * /quran/full-catalog:
 *   get:
 *     tags: ['Quran']
 *     summary: كتالوج القرآن الكريم كاملاً (تحميل للقراءة بدون إنترنت)
 *     description: |
 *       يعرض كتالوج القرآن كاملاً (114 سورة + 6236 آية) في payload واحد
 *       لتحميله على الجهاز وتخزينه محلياً لدعم وضع الأوفلاين (Offline Mode).
 *       البيانات معالجة: البسمتلة المكررة مزالة من أول آية كل سورة عدا الفاتحة والتوبة،
 *       ومزالة BOM من كل النصوص، عشان الفلاتر يستخدمها مباشرة في قاعدة البيانات المحلية.
 *       الحجم المتوقع: ~3-4 MB غير مضغوط / ~800 KB مع Gzip/Brotli.
 *     responses:
 *       200:
 *         description: ✅ كتالوج القرآن الكامل جاهز للتحميل
 */
quranRouter.get('/full-catalog', getFullQuranCatalogHandler);

/**
 * @openapi
 * /quran/juz/{juzNumber}/ayahs:
 *   get:
 *     tags: ['Quran']
 *     summary: آيات جزء معين كاملة دفعة واحدة (تحميل جزء بدون إنترنت)
 *     description: |
 *       يعرض كل آيات الجزء المحدد (1 إلى 30) دفعة واحدة لتخزينها محلياً
 *       أو عرضها في شاشة قراءة الجزء بدون طلبات متعددة. الآيات معالجة مثل كتالوج كامل.
 *     parameters:
 *       - in: path
 *         name: juzNumber
 *         required: true
 *         schema: { type: integer, minimum: 1, maximum: 30, example: 1 }
 *         description: رقم الجزء (1..30)
 *     responses:
 *       200: { description: ✅ آيات الجزء كاملة }
 *       400: { description: ❌ رقم جزء غير صالح (1..30) }
 */
quranRouter.get(
  '/juz/:juzNumber/ayahs',
  validate(juzNumberParamSchema, 'params'),
  listAyahsByJuzHandler,
);

// ============================================================
//  Guest Data Merge (Contract §4, §13)
// ============================================================

const importLocalBookmarkSchema = z.object({
  surahId: z.coerce.number().int().min(1).max(114),
  ayahNumber: z.coerce.number().int().min(1).optional(),
  page: z.coerce.number().int().min(1).max(604).optional(),
  pageNumber: z.coerce.number().int().min(1).max(604).optional(),
  note: z.string().max(500).nullish(),
}).transform((b) => ({
  surahId: b.surahId,
  ayahNumber: b.ayahNumber,
  page: b.page ?? b.pageNumber,
  note: b.note ?? undefined,
}));

const importLocalLastReadSchema = z
  .object({
    surahId: z.coerce.number().int().min(1).max(114),
    page: z.coerce.number().int().min(1).max(604).optional(),
    pageNumber: z.coerce.number().int().min(1).max(604).optional(),
    ayahNumber: z.coerce.number().int().min(1).optional(),
  })
  .transform((lr, ctx) => {
    const page = lr.page ?? lr.pageNumber;
    if (page == null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'page or pageNumber is required',
        path: ['page'],
      });
      return z.NEVER;
    }
    return {
      surahId: lr.surahId,
      page,
      ayahNumber: lr.ayahNumber,
    };
  });

const importLocalDataSchema = z.object({
  // Flutter may send null for empty guest bags — treat as omitted.
  bookmarks: z.array(importLocalBookmarkSchema).nullish(),
  lastRead: importLocalLastReadSchema.nullish(),
});

/**
 * @openapi
 * /quran/import-local:
 *   post:
 *     tags: ['Quran']
 *     summary: دمج بيانات القرآن المحلية (Guest → Account)
 *     description: |
 *       يستورد bookmarks و last-read من التطبيق المحلي (Guest) بعد تسجيل الدخول.
 *       يتجنب التكرار — يضيف فقط bookmarks الجديدة ويحدّث last-read فقط إذا لم يكن موجوداً.
 *       **Use case:** عندما يسجل guest دخوله لأول مرة، Flutter يرسل كل البيانات المحلية المحفوظة
 *       في SharedPreferences لدمجها مع حسابه الجديد.
 *     security: [ { bearerAuth: [] } ]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               bookmarks:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [surahId]
 *                   properties:
 *                     surahId: { type: integer, minimum: 1, maximum: 114 }
 *                     ayahNumber: { type: integer, minimum: 1 }
 *                     page: { type: integer, minimum: 1, maximum: 604 }
 *                     note: { type: string, maxLength: 500 }
 *               lastRead:
 *                 type: object
 *                 required: [surahId, page]
 *                 properties:
 *                   surahId: { type: integer, minimum: 1, maximum: 114 }
 *                   page: { type: integer, minimum: 1, maximum: 604 }
 *                   ayahNumber: { type: integer, minimum: 1 }
 *           examples:
 *             guestData:
 *               summary: مثال على بيانات guest محلية
 *               value:
 *                 bookmarks:
 *                   - surahId: 2
 *                     ayahNumber: 255
 *                     page: 42
 *                     note: آية الكرسي
 *                   - surahId: 36
 *                     page: 442
 *                 lastRead:
 *                   surahId: 18
 *                   page: 293
 *                   ayahNumber: 1
 *     responses:
 *       200:
 *         description: ✅ تم دمج البيانات المحلية بنجاح
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Imported 2 bookmark(s) and last-read position
 *               data:
 *                 imported:
 *                   bookmarks: 2
 *                   lastRead: true
 *               timestamp: '2026-08-28T12:00:00.000Z'
 *               requestId: uuid
 *       400:
 *         description: ❌ بيانات غير صالحة
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
quranRouter.post(
  '/import-local',
  authenticate,
  validate(importLocalDataSchema),
  importLocalDataHandler,
);

/**
 * @openapi
 * /quran/reciters:
 *   get:
 *     tags: ['Quran']
 *     summary: قائمة خيارات القراء (Reciters) لقارئ القرآن
 *     description: >
 *       قائمة كاملة بجميع القراء المتاحين لتلاوة القرآن الكريم في قائمة الـ dropdown
 *       بشاشة قارئ القرآن. كل قارئ يحتوي على id مطابق لقيمة الحقل quranReciter في profile،
 *       مع الاسم بالعربي والإنجليزي ونوع القراءة (Murattal / Hudhuri / Tajweed).
 *     responses:
 *       200:
 *         description: ✅ قائمة القراء
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Quran reciter options retrieved successfully
 *               data:
 *                 - id: Mishary_Alafasy
 *                   nameAr: مشاري العفاسي
 *                   nameEn: Mishary bin Rashid Al-Afasy
 *                   style: Murattal
 *                   isDefault: true
 *                 - id: Abdul_Basit
 *                   nameAr: عبد الباسط عبد الصمد
 *                   nameEn: Abdul Basit Abd us-Samad
 *                   style: Murattal
 *               meta: {}
 */
quranRouter.get('/reciters', listRecitersHandler);

/**
 * @openapi
 * /quran/tafsirs:
 *   get:
 *     tags: ['Quran']
 *     summary: قائمة خيارات التفاسير (Tafsirs) لقارئ القرآن
 *     description: >
 *       قائمة كاملة بجميع التفاسير المتاحة لتأويل آيات القرآن الكريم.
 *       كل تفسير يحتوي على id مطابق لقيمة الحقل quranTafsir في profile،
 *       مع الاسم بالعربي والإنجليزي واسم المؤلف وسنة النشر.
 *     responses:
 *       200:
 *         description: ✅ قائمة التفاسير
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Quran tafsir options retrieved successfully
 *               data:
 *                 - id: Ibn_Kathir
 *                   nameAr: تفسير ابن كثير
 *                   nameEn: Tafsir Ibn Kathir
 *                   authorAr: إسماعيل بن كثير الدمشقي
 *                   authorEn: Ismail ibn Kathir al-Dimashqi
 *                   yearHijri: 774
 *                   yearGregorian: 1373
 *                   isDefault: true
 *                 - id: Al_Tabari
 *                   nameAr: تفسير الطبري
 *                   nameEn: Tafsir Al-Tabari
 *                   authorAr: محمد بن جرير الطبري
 *                   authorEn: Muhammad ibn Jarir Al-Tabari
 *                   yearHijri: 310
 *                   yearGregorian: 923
 *               meta: {}
 */
quranRouter.get('/tafsirs', listTafsirsHandler);

/**
 * @openapi
 * /quran/translations:
 *   get:
 *     tags: ['Quran']
 *     summary: قائمة خيارات ترجمات معاني القرآن (Translations)
 *     description: >
 *       قائمة بترجمات معاني القرآن الكريم للغات مختلفة. كل ترجمة تحتوي على id مطابق
 *       لقيمة الحقل quranTranslation في profile، مع اسم الترجمة بالعربي والإنجليزي
 *       واللغة واسم المترجم.
 *     responses:
 *       200:
 *         description: ✅ قائمة الترجمات
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Quran translation options retrieved successfully
 *               data:
 *                 - id: Sahih_International
 *                   nameAr: الترجمة الصحيحة الدولية
 *                   nameEn: Saheeh International
 *                   language: English
 *                   languageCode: en
 *                   authorAr: مجموعة من العلماء
 *                   authorEn: Group of Saudi Scholars
 *                   isDefault: true
 *                 - id: Yusuf_Ali
 *                   nameAr: ترجمة يوسف علي
 *                   nameEn: Yusuf Ali
 *                   language: English
 *                   languageCode: en
 *               meta: {}
 */
quranRouter.get('/translations', listTranslationsHandler);

/**
 * @openapi
 * /quran/audio:
 *   get:
 *     tags: ['Quran']
 *     summary: الحصول على رابط تلاوة آية بصوت قارئ (قريباً)
 *     description: يعيد رابط ملف الصوت MP3 لآية محددة مع القارئ المختار. (Coming soon — P2)
 *     parameters:
 *       - in: query
 *         name: surahId
 *         required: true
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 114
 *         description: رقم السورة (1-114)
 *       - in: query
 *         name: ayahNumber
 *         required: true
 *         schema:
 *           type: integer
 *           minimum: 1
 *         description: رقم الآية داخل السورة
 *       - in: query
 *         name: reciter
 *         required: false
 *         schema:
 *           type: string
 *         description: "معرف القارئ (مثل Mishary_Alafasy). افتراضي: أول قارئ في القائمة."
 *     responses:
 *       200:
 *         description: ✅ تم إنشاء رابط الصوت بنجاح
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Quran audio URL generated successfully
 *               data:
 *                 audioUrl: https://server8.mp3quran.net/afs/001001.mp3
 *                 reciter: Mishary_Alafasy
 *                 surahId: 1
 *                 ayahNumber: 1
 *               meta: {}
 */
quranRouter.get('/audio', validate(getAyahAudioQuerySchema, 'query'), getAyahAudioHandler);

/**
 * @openapi
 * /quran/tafsir:
 *   get:
 *     tags: ['Quran']
 *     summary: الحصول على تفسير آية
 *     description: >
 *       يعيد نص التفسير لآية محددة مع المصدر المختار، ومعه نص الآية (ayahTextAr، حسب المتاح) و previous / next
 *       للتنقل بين الآيات (خطوة واحدة لكل مجموعة آيات، وتعبر بين السور؛ null في أول المصحف وآخره).
 *     parameters:
 *       - in: query
 *         name: surahId
 *         required: true
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 114
 *         description: رقم السورة (1-114)
 *       - in: query
 *         name: ayahNumber
 *         required: true
 *         schema:
 *           type: integer
 *           minimum: 1
 *         description: رقم الآية داخل السورة
 *       - in: query
 *         name: source
 *         required: false
 *         schema:
 *           type: string
 *         description: "معرف مصدر التفسير (مثل Ibn_Kathir). افتراضي: أول مصدر في القائمة."
 *     responses:
 *       200:
 *         description: ✅ تم استرجاع التفسير بنجاح
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Quran tafsir retrieved successfully
 *               data:
 *                 textAr: تفسير متاح قريباً
 *                 source: Ibn_Kathir
 *                 surahId: 1
 *                 ayahNumber: 1
 *                 ayahTextAr: بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ
 *                 surahAyahCount: 7
 *                 previous: null
 *                 next: { surahId: 1, ayahNumber: 2 }
 *               meta: {}
 */
quranRouter.get('/tafsir', validate(getAyahTafsirQuerySchema, 'query'), getAyahTafsirHandler);

/**
 * @openapi
 * /quran/tafsir/surah:
 *   get:
 *     tags: [Quran]
 *     summary: Whole surah of one tafsir for offline reading
 *     description: >
 *       Same text and source choice as /quran/tafsir (verified «التفسير الميسر», formatted Al-Qurtubi, Quran Foundation
 *       for the rest). The app downloads it the first time tafsir is opened in a surah and reads it offline afterwards.
 *       ayat[] has one row per ayah; textAr is null for ayat the tafsir does not explain (listed in missingAyat).
 *       Muyassar rows also carry groupFromAyah/groupToAyah. Public, cacheable for a day.
 *     parameters:
 *       - { in: query, name: surahId, required: true, schema: { type: integer, minimum: 1, maximum: 114 } }
 *       - { in: query, name: tafsirId, schema: { type: string }, description: Same ids as /quran/tafsir (also source / id) }
 *     responses:
 *       200: { description: Surah tafsir }
 *       503: { description: Provider temporarily unavailable (retryAfterSeconds) }
 */
quranRouter.get('/tafsir/surah', validate(getSurahTafsirQuerySchema, 'query'), getSurahTafsirHandler);

/**
 * @openapi
 * /quran/translation:
 *   get:
 *     tags: ['Quran']
 *     summary: الحصول على ترجمة آية (قريباً)
 *     description: يعيد نص ترجمة الآية لغة مصدر محدد. (Coming soon — P2)
 *     parameters:
 *       - in: query
 *         name: surahId
 *         required: true
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 114
 *         description: رقم السورة (1-114)
 *       - in: query
 *         name: ayahNumber
 *         required: true
 *         schema:
 *           type: integer
 *           minimum: 1
 *         description: رقم الآية داخل السورة
 *       - in: query
 *         name: source
 *         required: false
 *         schema:
 *           type: string
 *         description: "معرف مصدر الترجمة (مثل Sahih_International). افتراضي: أول مصدر في القائمة."
 *     responses:
 *       200:
 *         description: ✅ تم استرجاع الترجمة بنجاح
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Quran translation retrieved successfully
 *               data:
 *                 text: Translation coming soon
 *                 source: Sahih_International
 *                 surahId: 1
 *                 ayahNumber: 1
 *               meta: {}
 */
quranRouter.get('/translation', validate(getAyahTranslationQuerySchema, 'query'), getAyahTranslationHandler);

/**
 * Admin certification: the overview of every course's exam, one course's exam (rules, question
 * bank, CSV import and export), the certificate design and its live preview, and the issued list
 * (search, CSV export, revoke).
 */

import { and, asc, count, desc, eq, gt, isNotNull, like, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import {
	certificates,
	chapters,
	chapterTranslations,
	courses,
	examAttempts,
	examQuestions,
	examQuestionTranslations,
	exams,
	lessons,
	users,
} from "../../db/schema";
import { isLocale, LOCALES, type Locale } from "../../locales";
import { normalizeDesign } from "../certificates/design";
import type { Db } from "../db";
import { canReachCourse, courseScope } from "../lib/course-access";
import { randomToken } from "../lib/crypto";
import { setSetting } from "../lib/settings";
import { audit } from "../services/accounts";
import { getCourse, listCourses, pick } from "../services/catalog";
import {
	certificateStatus,
	certificateView,
	clearFiles,
	loadDesign,
	revokeCertificate,
} from "../services/certificates";
import {
	DEFAULT_RULES,
	enableProblem,
	ensureExam,
	examLanguages,
	getExam,
	isComplete,
	loadBank,
	OPTION_COUNT,
	toBanks,
	translationCounts,
} from "../services/exams";
import { allCourses, courseParam, questionParam } from "./course-scope";
import { type ApiContext, apiError, type HonoEnv, readJson, requirePermission } from "./types";

export const certificationAdmin = new Hono<HonoEnv>();

// Editors limited to some courses change only their exams; the shared design needs all courses.
certificationAdmin.use("/courses/:id/*", courseParam);
certificationAdmin.use("/exam-questions/:id", questionParam);
certificationAdmin.on(["PUT", "POST"], ["/certificate-design", "/certificate-assets"], allCourses);

/** Certificates of these courses. One bound value, however many courses. */
const ofCourses = (courseIds: string[]) =>
	sql`${certificates.courseId} IN (SELECT value FROM json_each(${JSON.stringify(courseIds)}))`;

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : null);

/** Pass rates, scores and shares for one exam (or all when `examIds` is null). */
const attemptColumns = {
	userId: examAttempts.userId,
	examId: examAttempts.examId,
	passed: examAttempts.passed,
	startedAt: examAttempts.startedAt,
};
const certificateColumns = {
	courseId: certificates.courseId,
	sharedVia: certificates.sharedVia,
	views: certificates.verifyViews,
	score: certificates.score,
	total: certificates.total,
};
type AttemptFacts = Pick<
	typeof examAttempts.$inferSelect,
	"userId" | "examId" | "passed" | "startedAt"
>;
type CertificateFacts = Pick<
	typeof certificates.$inferSelect,
	"courseId" | "sharedVia" | "score" | "total"
> & { views: number };

/** Results from submitted attempts (oldest first) and issued certificates. */
function examStats(attempts: AttemptFacts[], certs: CertificateFacts[]) {
	const people = new Map<string, { first: boolean | null; any: boolean }>();
	for (const a of attempts) {
		const key = `${a.userId}:${a.examId}`;
		const p = people.get(key) ?? { first: null, any: false };
		if (p.first === null) p.first = !!a.passed;
		if (a.passed) p.any = true;
		people.set(key, p);
	}
	const takers = [...people.values()];
	const scored = certs.filter((x) => x.total);
	return {
		issued: certs.length,
		takers: takers.length,
		passRate: pct(takers.filter((p) => p.any).length, takers.length),
		firstTry: pct(takers.filter((p) => p.first).length, takers.length),
		averageScore: scored.length
			? Math.round(
					(scored.reduce((s, x) => s + (x.score ?? 0) / (x.total ?? 1), 0) /
						scored.length) *
						100,
				)
			: null,
		shared: certs.filter((x) => (x.sharedVia ?? []).length).length,
		verifyViews: certs.reduce((s, x) => s + x.views, 0),
	};
}

// --- Overview ----------------------------------------------------------------------------------

/** What the overview needs to know about every exam, read in one trip however many there are. */
export async function loadExams(db: Db) {
	const [rows, questions, translations, attempts, certs] = await db.batch([
		db.select().from(exams),
		db
			.select()
			.from(examQuestions)
			.orderBy(asc(examQuestions.position), asc(examQuestions.createdAt)),
		db.select().from(examQuestionTranslations),
		db
			.select(attemptColumns)
			.from(examAttempts)
			.where(isNotNull(examAttempts.submittedAt))
			.orderBy(asc(examAttempts.startedAt)),
		db.select(certificateColumns).from(certificates),
	]);
	return {
		byCourse: new Map(rows.map((e) => [e.courseId, e])),
		banks: toBanks(questions, translations),
		attempts,
		certs,
		attemptsByExam: Map.groupBy(attempts, (a) => a.examId),
		certsByCourse: Map.groupBy(certs, (x) => x.courseId),
	};
}

type ExamData = Awaited<ReturnType<typeof loadExams>>;

/** One course's line in the overview. */
export function examRow(
	course: Awaited<ReturnType<typeof listCourses>>[number],
	{ byCourse, banks, attemptsByExam, certsByCourse }: ExamData,
) {
	const exam = byCourse.get(course.id);
	const bank = (exam && banks.get(exam.id)) ?? [];
	const languages = examLanguages(bank);
	const stats = exam
		? examStats(attemptsByExam.get(exam.id) ?? [], certsByCourse.get(course.id) ?? [])
		: null;
	return {
		courseId: course.id,
		title: course.title,
		lessons: course.publishedCount,
		visibility: course.visibility,
		bank: bank.length,
		questionCount: exam?.questionCount ?? DEFAULT_RULES.questionCount,
		languages: LOCALES.map((l) => ({ code: l, complete: languages.includes(l) })),
		status: !exam ? "none" : exam.enabled ? "live" : "draft",
		passRate: stats?.passRate ?? null,
		issued: stats?.issued ?? 0,
	};
}

/**
 * Every course's exam, totals and recent certificates, for the Certification overview. With a
 * `scope`, all of it is about those courses only.
 */
export async function certificationOverview(db: Db, scope: string[] | null) {
	const mine = (courseId: string | undefined) => !scope || scope.includes(courseId ?? "");
	const [everyCourse, data, recent, design] = await Promise.all([
		listCourses(db, "en"),
		loadExams(db),
		db
			.select({
				id: certificates.id,
				name: certificates.nameOnCertificate,
				courseId: certificates.courseId,
				score: certificates.score,
				total: certificates.total,
				sharedVia: certificates.sharedVia,
				issuedAt: certificates.issuedAt,
				revokedAt: certificates.revokedAt,
			})
			.from(certificates)
			.where(scope ? ofCourses(scope) : undefined)
			.orderBy(desc(certificates.issuedAt))
			.limit(6)
			.all(),
		loadDesign(db, null),
	]);
	const list = everyCourse.filter((x) => mine(x.id));
	const all = [...data.byCourse.values()].filter((e) => mine(e.courseId));
	const examIds = new Set(all.map((e) => e.id));
	const titles = new Map(list.map((x) => [x.id, x.title]));
	return {
		stats: {
			...examStats(
				data.attempts.filter((a) => examIds.has(a.examId)),
				data.certs.filter((x) => mine(x.courseId)),
			),
			live: all.filter((e) => e.enabled).length,
			drafts: all.filter((e) => !e.enabled).length,
		},
		courses: list.map((course) => examRow(course, data)),
		recent: recent.map((r) => ({
			...r,
			course: titles.get(r.courseId) ?? "",
			pct: pct(r.score ?? 0, r.total ?? 0),
			issuedAt: r.issuedAt.getTime(),
			revokedAt: r.revokedAt?.getTime() ?? null,
		})),
		design,
	};
}

certificationAdmin.get("/certification", requirePermission("admin.access"), async (c) =>
	c.json({
		ok: true,
		...(await certificationOverview(c.get("db"), courseScope(c.get("session")!.user))),
	}),
);

// --- One course's exam ---------------------------------------------------------------------------

async function courseOr404(db: Db, id: string) {
	return db.select().from(courses).where(eq(courses.id, id)).get();
}

/** One course's exam: rules, the bank with every language, lessons for rewatch links, and stats. */
export async function courseExamDetail(db: Db, courseId: string) {
	const course = await courseOr404(db, courseId);
	if (!course) return null;
	const detail = (await getCourse(db, { id: course.id }, "en"))!;
	const exam = await getExam(db, course.id);
	const bank = exam ? await loadBank(db, exam.id) : [];
	// How often each question was answered right.
	const rates = new Map<string, { right: number; seen: number }>();
	if (exam) {
		const attempts = await db
			.select({ questionIds: examAttempts.questionIds, answers: examAttempts.answers })
			.from(examAttempts)
			.where(and(eq(examAttempts.examId, exam.id), isNotNull(examAttempts.submittedAt)))
			.all();
		const correct = new Map(bank.map((q) => [q.id, q.correctOption]));
		for (const a of attempts) {
			for (const id of a.questionIds) {
				const r = rates.get(id) ?? { right: 0, seen: 0 };
				r.seen++;
				if (a.answers?.[id] === correct.get(id)) r.right++;
				rates.set(id, r);
			}
		}
	}
	// Joined on the course: a long list of lesson or chapter IDs would pass D1's limit.
	const chapterRows = await db
		.select({
			id: chapters.id,
			lessonId: chapters.lessonId,
			position: chapters.position,
			startSec: chapters.startSec,
		})
		.from(chapters)
		.innerJoin(lessons, eq(lessons.id, chapters.lessonId))
		.where(eq(lessons.courseId, course.id))
		.orderBy(asc(chapters.position))
		.all();
	const chapterTitles = (
		await db
			.select({ t: chapterTranslations })
			.from(chapterTranslations)
			.innerJoin(chapters, eq(chapters.id, chapterTranslations.chapterId))
			.innerJoin(lessons, eq(lessons.id, chapters.lessonId))
			.where(eq(lessons.courseId, course.id))
			.all()
	).map((r) => r.t);
	const stats = exam
		? examStats(
				...(await db.batch([
					db
						.select(attemptColumns)
						.from(examAttempts)
						.where(
							and(
								isNotNull(examAttempts.submittedAt),
								eq(examAttempts.examId, exam.id),
							),
						)
						.orderBy(asc(examAttempts.startedAt)),
					db
						.select(certificateColumns)
						.from(certificates)
						.where(eq(certificates.courseId, course.id)),
				])),
			)
		: null;
	const watchers = await db
		.select({ n: count() })
		.from(certificates)
		.where(eq(certificates.courseId, course.id));
	return {
		course: {
			id: course.id,
			slug: course.slug,
			title: detail.title,
			originalLocale: course.originalLocale,
			publishedLessons: detail.lessons.filter((l) => l.status === "published").length,
		},
		exam: exam
			? {
					id: exam.id,
					enabled: exam.enabled,
					questionCount: exam.questionCount,
					passMark: exam.passMark,
					maxAttempts: exam.maxAttempts,
					cooldownHours: exam.cooldownHours,
					shuffle: exam.shuffle,
					reviewAfterPass: exam.reviewAfterPass,
					answersAfterFail: exam.answersAfterFail,
					hasOwnDesign: !!exam.design,
				}
			: null,
		enableProblem: exam ? enableProblem(exam, bank) : null,
		languages: examLanguages(bank),
		counts: translationCounts(bank),
		questions: bank.map((q) => {
			const r = rates.get(q.id);
			return {
				id: q.id,
				position: q.position,
				correctOption: q.correctOption,
				lessonId: q.lessonId,
				chapterId: q.chapterId,
				rate: r?.seen ? pct(r.right, r.seen) : null,
				translations: Object.fromEntries(
					[...q.translations.entries()].map(([l, t]) => [
						l,
						{ ...t, complete: isComplete(t) },
					]),
				),
			};
		}),
		lessons: detail.lessons.map((l, i) => ({
			id: l.id,
			n: i + 1,
			title: l.title,
			status: l.status,
			chapters: chapterRows
				.filter((ch) => ch.lessonId === l.id)
				.map((ch) => ({
					id: ch.id,
					n: ch.position + 1,
					startSec: ch.startSec,
					title:
						pick(
							chapterTitles.filter((t) => t.chapterId === ch.id),
							"en",
							course.originalLocale,
						)?.title ?? `Chapter ${ch.position + 1}`,
				})),
		})),
		stats: stats ?? {
			issued: watchers[0]?.n ?? 0,
			takers: 0,
			passRate: null,
			firstTry: null,
			averageScore: null,
			shared: 0,
			verifyViews: 0,
		},
	};
}

certificationAdmin.get("/courses/:id/exam", requirePermission("admin.access"), async (c) => {
	const detail = await courseExamDetail(c.get("db"), c.req.param("id"));
	return detail ? c.json({ ok: true, ...detail }) : apiError(c, 404, "not_found");
});

const int = (v: unknown, min: number, max: number) => {
	const n = Number(v);
	return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

certificationAdmin.put("/courses/:id/exam", requirePermission("certification.edit"), async (c) => {
	const db = c.get("db");
	const course = await courseOr404(db, c.req.param("id"));
	if (!course) return apiError(c, 404, "not_found");
	const exam = await ensureExam(db, course.id);
	const body = (await readJson<Record<string, unknown>>(c)) ?? {};
	const next = {
		questionCount:
			body.questionCount === undefined ? exam.questionCount : int(body.questionCount, 1, 100),
		passMark: body.passMark === undefined ? exam.passMark : int(body.passMark, 1, 100),
		maxAttempts:
			body.maxAttempts === undefined ? exam.maxAttempts : int(body.maxAttempts, 1, 20),
		cooldownHours:
			body.cooldownHours === undefined ? exam.cooldownHours : int(body.cooldownHours, 0, 720),
	};
	if (Object.values(next).some((v) => v === null)) return apiError(c, 422, "bad_rules");
	if (next.passMark! > next.questionCount!) return apiError(c, 422, "pass_mark_too_high");
	const flags: Partial<
		Record<"shuffle" | "reviewAfterPass" | "answersAfterFail" | "enabled", boolean>
	> = {};
	for (const k of ["shuffle", "reviewAfterPass", "answersAfterFail", "enabled"] as const) {
		if (typeof body[k] === "boolean") flags[k] = body[k] as boolean;
	}
	// A live exam its bank can't fill would disappear for learners.
	if (flags.enabled ?? exam.enabled) {
		const problem = enableProblem(
			{ ...exam, ...(next as typeof DEFAULT_RULES) },
			await loadBank(db, exam.id),
		);
		if (problem) return apiError(c, 422, "cannot_enable", { message: problem });
	}
	await db
		.update(exams)
		.set({ ...(next as typeof DEFAULT_RULES), ...flags, updatedAt: new Date() })
		.where(eq(exams.id, exam.id));
	await audit(db, c.get("session")!.user.id, "exam.update", course.id, { ...next, ...flags });
	return c.json({ ok: true });
});

interface QuestionInput {
	locale: string;
	/** Several languages at once, instead of `locale` and its text. */
	texts: Record<string, { prompt: string; options: string[]; explanation: string }>;
	prompt: string;
	options: string[];
	explanation: string;
	correctOption: number;
	lessonId: string | null;
	chapterId: string | null;
}

async function checkLinks(db: Db, courseId: string, lessonId: unknown, chapterId: unknown) {
	let lesson: string | null = null;
	let chapter: string | null = null;
	if (typeof lessonId === "string" && lessonId) {
		const row = await db
			.select({ id: lessons.id })
			.from(lessons)
			.where(and(eq(lessons.id, lessonId), eq(lessons.courseId, courseId)))
			.get();
		if (!row) return null;
		lesson = row.id;
	}
	if (typeof chapterId === "string" && chapterId && lesson) {
		const row = await db
			.select({ id: chapters.id })
			.from(chapters)
			.where(and(eq(chapters.id, chapterId), eq(chapters.lessonId, lesson)))
			.get();
		if (!row) return null;
		chapter = row.id;
	}
	return { lesson, chapter };
}

function cleanText(body: Partial<QuestionInput>) {
	const options = Array.isArray(body.options)
		? body.options.slice(0, OPTION_COUNT).map((o) =>
				String(o ?? "")
					.trim()
					.slice(0, 300),
			)
		: [];
	while (options.length < OPTION_COUNT) options.push("");
	return {
		prompt: String(body.prompt ?? "")
			.trim()
			.slice(0, 600),
		options,
		explanation:
			String(body.explanation ?? "")
				.trim()
				.slice(0, 1000) || null,
	};
}

const hasText = (text: { prompt: string; options: string[] }) =>
	!!text.prompt || text.options.some(Boolean);

/** The texts sent, cleaned. Null when one is in a language that doesn't exist. */
function sentTexts(body: Partial<QuestionInput>, fallback?: string) {
	const sent =
		body.texts && typeof body.texts === "object"
			? Object.entries(body.texts)
			: [[body.locale ?? fallback ?? "", body] as const];
	const out = [];
	for (const [locale, text] of sent) {
		if (!isLocale(locale)) return null;
		out.push({ locale, ...cleanText(text ?? {}) });
	}
	return out;
}

certificationAdmin.post(
	"/courses/:id/exam/questions",
	requirePermission("certification.edit"),
	async (c) => {
		const db = c.get("db");
		const course = await courseOr404(db, c.req.param("id"));
		if (!course) return apiError(c, 404, "not_found");
		const body = (await readJson<QuestionInput>(c)) ?? {};
		const texts = sentTexts(body, course.originalLocale);
		if (!texts) return apiError(c, 422, "bad_locale");
		const correct = int(body.correctOption, 0, OPTION_COUNT - 1);
		if (correct === null) return apiError(c, 422, "bad_correct_option");
		if (!texts.some((t) => t.prompt)) return apiError(c, 422, "prompt_required");
		const links = await checkLinks(db, course.id, body.lessonId, body.chapterId);
		if (!links) return apiError(c, 422, "bad_link");
		const exam = await ensureExam(db, course.id);
		const [{ n }] = await db
			.select({ n: count() })
			.from(examQuestions)
			.where(eq(examQuestions.examId, exam.id));
		const [q] = await db
			.insert(examQuestions)
			.values({
				examId: exam.id,
				position: n,
				correctOption: correct,
				lessonId: links.lesson,
				chapterId: links.chapter,
			})
			.returning();
		await db
			.insert(examQuestionTranslations)
			.values(texts.filter(hasText).map((t) => ({ questionId: q.id, ...t })));
		return c.json({ ok: true, id: q.id });
	},
);

export async function questionWithCourse(db: Db, id: string) {
	const q = await db.select().from(examQuestions).where(eq(examQuestions.id, id)).get();
	if (!q) return null;
	const exam = await db.select().from(exams).where(eq(exams.id, q.examId)).get();
	return exam ? { q, exam } : null;
}

certificationAdmin.put(
	"/exam-questions/:id",
	requirePermission("certification.edit"),
	async (c) => {
		const db = c.get("db");
		const found = await questionWithCourse(db, c.req.param("id"));
		if (!found) return apiError(c, 404, "not_found");
		const body = (await readJson<QuestionInput>(c)) ?? {};
		const texts = body.texts || body.locale !== undefined ? sentTexts(body) : [];
		if (!texts) return apiError(c, 422, "bad_locale");
		const updates: Partial<typeof examQuestions.$inferInsert> = {};
		if (body.correctOption !== undefined) {
			const correct = int(body.correctOption, 0, OPTION_COUNT - 1);
			if (correct === null) return apiError(c, 422, "bad_correct_option");
			updates.correctOption = correct;
		}
		if (body.lessonId !== undefined || body.chapterId !== undefined) {
			// Null clears a link. A chapter goes with its lesson.
			const lessonId = body.lessonId === undefined ? found.q.lessonId : body.lessonId;
			const chapterId =
				body.chapterId === undefined && lessonId === found.q.lessonId
					? found.q.chapterId
					: body.chapterId;
			const links = await checkLinks(db, found.exam.courseId, lessonId, chapterId);
			if (!links) return apiError(c, 422, "bad_link");
			updates.lessonId = links.lesson;
			updates.chapterId = links.chapter;
		}
		if (Object.keys(updates).length)
			await db.update(examQuestions).set(updates).where(eq(examQuestions.id, found.q.id));
		for (const { locale, ...text } of texts) {
			if (!hasText(text)) {
				await db
					.delete(examQuestionTranslations)
					.where(
						and(
							eq(examQuestionTranslations.questionId, found.q.id),
							eq(examQuestionTranslations.locale, locale),
						),
					);
			} else {
				await db
					.insert(examQuestionTranslations)
					.values({ questionId: found.q.id, locale, ...text })
					.onConflictDoUpdate({
						target: [
							examQuestionTranslations.questionId,
							examQuestionTranslations.locale,
						],
						set: text,
					});
			}
		}
		await disableIfBroken(db, found.exam.id);
		return c.json({ ok: true });
	},
);

certificationAdmin.delete(
	"/exam-questions/:id",
	requirePermission("certification.edit"),
	async (c) => {
		const db = c.get("db");
		const found = await questionWithCourse(db, c.req.param("id"));
		if (!found) return apiError(c, 404, "not_found");
		await db.delete(examQuestions).where(eq(examQuestions.id, found.q.id));
		await disableIfBroken(db, found.exam.id);
		return c.json({ ok: true });
	},
);

/** A live exam whose bank no longer qualifies goes back to draft. */
async function disableIfBroken(db: Db, examId: string) {
	const exam = await db.select().from(exams).where(eq(exams.id, examId)).get();
	if (!exam?.enabled) return;
	if (enableProblem(exam, await loadBank(db, exam.id))) {
		await db.update(exams).set({ enabled: false }).where(eq(exams.id, exam.id));
	}
}

// --- CSV -----------------------------------------------------------------------------------------

export function parseCsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let quoted = false;
	const src = text.replace(/^\uFEFF/, "");
	for (let i = 0; i < src.length; i++) {
		const ch = src[i];
		if (quoted) {
			if (ch === '"' && src[i + 1] === '"') {
				field += '"';
				i++;
			} else if (ch === '"') quoted = false;
			else field += ch;
		} else if (ch === '"') quoted = true;
		else if (ch === ",") {
			row.push(field);
			field = "";
		} else if (ch === "\n" || ch === "\r") {
			if (ch === "\r" && src[i + 1] === "\n") i++;
			row.push(field);
			if (row.some((f) => f.trim())) rows.push(row);
			row = [];
			field = "";
		} else field += ch;
	}
	row.push(field);
	if (row.some((f) => f.trim())) rows.push(row);
	return rows;
}

export function csvLine(values: (string | number | null | undefined)[]): string {
	return values
		.map((v) => {
			const s = v === null || v === undefined ? "" : String(v);
			// A leading = + - @ would run as a formula in spreadsheets.
			const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
			return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
		})
		.join(",");
}

const CSV_HEADER = [
	"id",
	"question",
	"answer_a",
	"answer_b",
	"answer_c",
	"answer_d",
	"correct",
	"why",
	"lesson",
	"chapter",
];

/**
 * Imports questions in one language. Columns: id (blank for a new question; an ID from the export
 * adds this language to that question), question, answer_a … answer_d, correct (A–D), why, lesson
 * (its number in the course), chapter (its number in the lesson).
 */
certificationAdmin.post(
	"/courses/:id/exam/import",
	requirePermission("certification.edit"),
	async (c) => {
		const db = c.get("db");
		const course = await courseOr404(db, c.req.param("id"));
		if (!course) return apiError(c, 404, "not_found");
		const body = (await readJson<{ csv: string; locale: string }>(c)) ?? {};
		const locale: Locale = isLocale(body.locale)
			? body.locale
			: (course.originalLocale as Locale);
		const rows = parseCsv(String(body.csv ?? "").slice(0, 2_000_000));
		if (!rows.length) return apiError(c, 422, "empty_csv");
		const header = rows[0].map((h) => h.trim().toLowerCase());
		const col = (name: string) => header.indexOf(name);
		if (col("question") < 0 || col("answer_a") < 0)
			return apiError(c, 422, "bad_header", { expected: CSV_HEADER });
		const exam = await ensureExam(db, course.id);
		const detail = (await getCourse(db, { id: course.id }, "en"))!;
		const chapterRows = await db
			.select({
				id: chapters.id,
				lessonId: chapters.lessonId,
				position: chapters.position,
			})
			.from(chapters)
			.innerJoin(lessons, eq(lessons.id, chapters.lessonId))
			.where(eq(lessons.courseId, course.id))
			.all();
		const existing = new Set(
			(
				await db
					.select({ id: examQuestions.id })
					.from(examQuestions)
					.where(eq(examQuestions.examId, exam.id))
					.all()
			).map((q) => q.id),
		);
		let [{ n: position }] = await db
			.select({ n: count() })
			.from(examQuestions)
			.where(eq(examQuestions.examId, exam.id));
		const errors: string[] = [];
		let added = 0;
		let updated = 0;
		for (const [i, r] of rows.slice(1).entries()) {
			const line = i + 2;
			const get = (name: string) => (col(name) >= 0 ? (r[col(name)] ?? "").trim() : "");
			const text = cleanText({
				prompt: get("question"),
				options: [get("answer_a"), get("answer_b"), get("answer_c"), get("answer_d")],
				explanation: get("why"),
			});
			if (!text.prompt) {
				errors.push(`Line ${line}: the question is empty.`);
				continue;
			}
			const letter = get("correct").toUpperCase();
			const correct = letter ? "ABCD".indexOf(letter) : -1;
			const lessonN = Number(get("lesson"));
			const lesson =
				Number.isInteger(lessonN) && lessonN > 0 ? detail.lessons[lessonN - 1] : undefined;
			const chapterN = Number(get("chapter"));
			const chapter =
				lesson && Number.isInteger(chapterN) && chapterN > 0
					? chapterRows.find(
							(ch) => ch.lessonId === lesson.id && ch.position === chapterN - 1,
						)
					: undefined;
			const id = get("id");
			if (id && existing.has(id)) {
				await db
					.insert(examQuestionTranslations)
					.values({ questionId: id, locale, ...text })
					.onConflictDoUpdate({
						target: [
							examQuestionTranslations.questionId,
							examQuestionTranslations.locale,
						],
						set: text,
					});
				if (correct >= 0)
					await db
						.update(examQuestions)
						.set({ correctOption: correct })
						.where(eq(examQuestions.id, id));
				updated++;
				continue;
			}
			if (id) {
				errors.push(`Line ${line}: no question has the ID ${id}.`);
				continue;
			}
			if (correct < 0) {
				errors.push(`Line ${line}: "correct" must be A, B, C or D.`);
				continue;
			}
			const [q] = await db
				.insert(examQuestions)
				.values({
					examId: exam.id,
					position: position++,
					correctOption: correct,
					lessonId: lesson?.id ?? null,
					chapterId: chapter?.id ?? null,
				})
				.returning();
			await db.insert(examQuestionTranslations).values({ questionId: q.id, locale, ...text });
			added++;
		}
		await disableIfBroken(db, exam.id);
		await audit(db, c.get("session")!.user.id, "exam.import", course.id, {
			locale,
			added,
			updated,
			errors: errors.length,
		});
		return c.json({ ok: true, added, updated, errors });
	},
);

/** The bank in one language (blank cells where it's missing), ready to translate and re-import. */
certificationAdmin.get(
	"/courses/:id/exam/questions.csv",
	requirePermission("certification.edit"),
	async (c) => {
		const db = c.get("db");
		const course = await courseOr404(db, c.req.param("id"));
		if (!course) return apiError(c, 404, "not_found");
		const locale = isLocale(c.req.query("locale"))
			? c.req.query("locale")!
			: course.originalLocale;
		const exam = await getExam(db, course.id);
		const bank = exam ? await loadBank(db, exam.id) : [];
		const detail = (await getCourse(db, { id: course.id }, "en"))!;
		const lessonN = new Map(detail.lessons.map((l, i) => [l.id, i + 1]));
		const chapterRows = bank.some((q) => q.chapterId)
			? await db
					.select({ id: chapters.id, position: chapters.position })
					.from(chapters)
					.innerJoin(lessons, eq(lessons.id, chapters.lessonId))
					.where(eq(lessons.courseId, course.id))
					.all()
			: [];
		const chapterN = new Map(chapterRows.map((ch) => [ch.id, ch.position + 1]));
		const lines = [csvLine(CSV_HEADER)];
		for (const q of bank) {
			const t = q.translations.get(locale);
			lines.push(
				csvLine([
					q.id,
					t?.prompt,
					t?.options[0],
					t?.options[1],
					t?.options[2],
					t?.options[3],
					"ABCD"[q.correctOption],
					t?.explanation,
					q.lessonId ? lessonN.get(q.lessonId) : "",
					q.chapterId ? chapterN.get(q.chapterId) : "",
				]),
			);
		}
		return new Response(`\uFEFF${lines.join("\r\n")}\r\n`, {
			headers: {
				"content-type": "text/csv; charset=utf-8",
				"content-disposition": `attachment; filename="${course.slug}-exam-${locale}.csv"`,
				"cache-control": "no-store",
			},
		});
	},
);

// --- Certificate design ----------------------------------------------------------------------------

certificationAdmin.get("/certificate-design", requirePermission("admin.access"), async (c) => {
	const db = c.get("db");
	const courseId = c.req.query("courseId") ?? null;
	const exam = courseId ? await getExam(db, courseId) : undefined;
	return c.json({
		ok: true,
		academy: await loadDesign(db, null),
		course: exam?.design ? normalizeDesign(exam.design) : null,
	});
});

/** Saves the design for every course (`all`) or only this one (`course`). */
certificationAdmin.put(
	"/certificate-design",
	requirePermission("certification.edit"),
	async (c) => {
		const db = c.get("db");
		const body =
			(await readJson<{ scope: string; courseId: string; design: unknown }>(c)) ?? {};
		const design = normalizeDesign(body.design);
		if (body.scope === "course") {
			const course = body.courseId ? await courseOr404(db, body.courseId) : undefined;
			if (!course) return apiError(c, 404, "not_found");
			const exam = await ensureExam(db, course.id);
			await db
				.update(exams)
				.set({
					design: design as unknown as Record<string, unknown>,
					updatedAt: new Date(),
				})
				.where(eq(exams.id, exam.id));
		} else {
			await setSetting(
				db,
				"certificates.design",
				design as unknown as Record<string, unknown>,
			);
			// "All courses" from a course's page also drops that course's own design.
			if (body.courseId)
				await db
					.update(exams)
					.set({ design: null })
					.where(eq(exams.courseId, body.courseId));
		}
		await audit(
			db,
			c.get("session")!.user.id,
			"certificate.design",
			body.scope === "course" ? (body.courseId ?? null) : "academy",
			{ template: design.template },
		);
		return c.json({ ok: true, design });
	},
);

/** A sample certificate with this design: PNG (default) or PDF. Nothing is saved. */
certificationAdmin.post(
	"/certificate-design/preview",
	requirePermission("admin.access"),
	async (c) => {
		const db = c.get("db");
		const body =
			(await readJson<{
				design: unknown;
				courseId: string;
				locale: string;
				format: string;
				width: number;
			}>(c)) ?? {};
		const design = normalizeDesign(body.design);
		const locale = isLocale(body.locale) ? body.locale : "en";
		let courseId = typeof body.courseId === "string" ? body.courseId : null;
		if (!courseId)
			courseId =
				(
					await db
						.select({ id: courses.id })
						.from(courses)
						.orderBy(asc(courses.position))
						.limit(1)
						.get()
				)?.id ?? null;
		const exam = courseId ? await getExam(db, courseId) : undefined;
		const total = exam?.questionCount ?? 15;
		const score = Math.max(exam?.passMark ?? 12, Math.round(total * 0.87));
		const view = await certificateView(
			c.env,
			db,
			{
				id: "YGA-7K3M-92QD",
				courseId: courseId ?? "",
				nameOnCertificate: SAMPLE_NAMES[locale] ?? "Ana García",
				locale,
				score,
				total,
				issuedAt: new Date(),
			},
			design,
			c.req.raw,
		);
		const { renderCertificate, renderPreview } = await import("../certificates/render");
		if (body.format === "pdf") {
			const files = await renderCertificate(view, design);
			return new Response(files.pdf.slice(), {
				headers: {
					"content-type": "application/pdf",
					"content-disposition": 'inline; filename="sample-certificate.pdf"',
					"cache-control": "no-store",
				},
			});
		}
		const width = int(body.width, 400, 3508) ?? 1400;
		const png = await renderPreview(view, design, width);
		return new Response(png.slice(), {
			headers: { "content-type": "image/png", "cache-control": "no-store" },
		});
	},
);

const SAMPLE_NAMES: Record<string, string> = {
	en: "Ana García",
	es: "Ana García",
	hi: "अनन्या शर्मा",
	he: "נועה כהן",
};

const ASSET_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg" };

/** Uploads custom artwork or a signature image (PNG or JPEG, up to 10 MB). Returns its key. */
certificationAdmin.put(
	"/certificate-assets",
	requirePermission("certification.edit"),
	async (c) => {
		const type = (c.req.header("content-type") ?? "").split(";")[0].trim();
		const ext = ASSET_TYPES[type];
		if (!ext) return apiError(c, 422, "png_or_jpeg");
		const size = Number(c.req.header("content-length") ?? 0);
		if (size > 10 * 1024 * 1024) return apiError(c, 422, "too_large");
		const bytes = await c.req.arrayBuffer();
		if (bytes.byteLength > 10 * 1024 * 1024 || bytes.byteLength === 0)
			return apiError(c, 422, "too_large");
		const kind = c.req.query("kind") === "signature" ? "signature" : "background";
		const key = `certificates/assets/${kind}-${randomToken().slice(0, 16)}.${ext}`;
		await c.env.FILES.put(key, bytes, { httpMetadata: { contentType: type } });
		return c.json({ ok: true, key });
	},
);

certificationAdmin.get(
	"/certificate-assets/:name",
	requirePermission("admin.access"),
	async (c) => {
		const name = c.req.param("name");
		if (!/^[a-z]+-[A-Za-z0-9_-]+\.(png|jpg)$/.test(name)) return apiError(c, 404, "not_found");
		const object = await c.env.FILES.get(`certificates/assets/${name}`);
		if (!object) return apiError(c, 404, "not_found");
		const headers = new Headers();
		object.writeHttpMetadata(headers);
		headers.set("cache-control", "private, max-age=3600");
		return new Response(object.body, { headers });
	},
);

// --- Issued ------------------------------------------------------------------------------------------

interface IssuedFilter {
	courseId?: string | null;
	/** Part of a name, email or credential ID. */
	q?: string;
	/** Only these courses (an editor's), or null for all. */
	scope: string[] | null;
}

/** Certificates on one page of the Issued tab. */
export const ISSUED_PAGE = 50;
/** Certificates read from the database at a time for the CSV. */
const EXPORT_CHUNK = 1000;

function issuedWhere({ courseId, q, scope }: IssuedFilter, after?: string) {
	const conditions = [];
	if (scope) conditions.push(ofCourses(scope));
	if (courseId) conditions.push(eq(certificates.courseId, courseId));
	if (q) {
		const like_ = `%${q.replace(/[%_]/g, "")}%`;
		conditions.push(
			or(
				like(certificates.nameOnCertificate, like_),
				like(users.email, like_),
				like(certificates.id, like_.toUpperCase()),
			),
		);
	}
	if (after) conditions.push(gt(certificates.id, after));
	return conditions.length ? and(...conditions) : undefined;
}

const issuedColumns = {
	id: certificates.id,
	name: certificates.nameOnCertificate,
	email: users.email,
	courseId: certificates.courseId,
	score: certificates.score,
	total: certificates.total,
	issuedAt: certificates.issuedAt,
	expiresAt: certificates.expiresAt,
	revokedAt: certificates.revokedAt,
	revokedReason: certificates.revokedReason,
	sharedVia: certificates.sharedVia,
	verifyViews: certificates.verifyViews,
};

/** One page of issued certificates, newest first, and how many there are in all. */
export async function issuedPage(
	db: Db,
	filter: IssuedFilter,
	{ page = 1, perPage = ISSUED_PAGE }: { page?: number; perPage?: number } = {},
) {
	const where = issuedWhere(filter);
	const [[{ n: total }], rows] = await db.batch([
		db
			.select({ n: count() })
			.from(certificates)
			.innerJoin(users, eq(users.id, certificates.userId))
			.where(where),
		db
			.select(issuedColumns)
			.from(certificates)
			.innerJoin(users, eq(users.id, certificates.userId))
			.where(where)
			.orderBy(desc(certificates.issuedAt), desc(certificates.id))
			.limit(perPage)
			.offset((page - 1) * perPage),
	]);
	return { rows, total, page, pages: Math.max(1, Math.ceil(total / perPage)) };
}

/** Every issued certificate, newest first, read in parts so no single answer gets too big. */
export async function issuedAll(db: Db, filter: IssuedFilter, chunk = EXPORT_CHUNK) {
	const all = [];
	let after: string | undefined;
	while (true) {
		// By ID, which doesn't change: a certificate issued meanwhile can't shift the parts.
		const rows = await db
			.select(issuedColumns)
			.from(certificates)
			.innerJoin(users, eq(users.id, certificates.userId))
			.where(issuedWhere(filter, after))
			.orderBy(asc(certificates.id))
			.limit(chunk)
			.all();
		all.push(...rows);
		if (rows.length < chunk) break;
		after = rows[rows.length - 1].id;
	}
	return all.sort(
		(a, b) => b.issuedAt.getTime() - a.issuedAt.getTime() || (a.id < b.id ? 1 : -1),
	);
}

/** A row for the Issued tab. */
export const issuedView = (r: Awaited<ReturnType<typeof issuedPage>>["rows"][number]) => ({
	...r,
	pct: r.total ? pct(r.score ?? 0, r.total) : null,
	issuedAt: r.issuedAt.getTime(),
	expiresAt: r.expiresAt?.getTime() ?? null,
	revokedAt: r.revokedAt?.getTime() ?? null,
	status: certificateStatus(r),
});

/** The filter in the address, or null for a course this person can't reach. */
function issuedFilter(c: ApiContext): IssuedFilter | null {
	const user = c.get("session")!.user;
	const courseId = c.req.query("courseId") || null;
	if (courseId && !canReachCourse(user, courseId)) return null;
	return {
		courseId,
		q: (c.req.query("q") ?? "").trim().slice(0, 100),
		scope: courseScope(user),
	};
}

certificationAdmin.get("/certificates", requirePermission("learners.view"), async (c) => {
	const filter = issuedFilter(c);
	if (!filter) return apiError(c, 404, "not_found");
	const page = Math.max(1, Math.floor(Number(c.req.query("page"))) || 1);
	const { rows, ...paging } = await issuedPage(c.get("db"), filter, { page });
	return c.json({ ok: true, ...paging, certificates: rows.map(issuedView) });
});

certificationAdmin.get("/certificates.csv", requirePermission("exports.download"), async (c) => {
	const db = c.get("db");
	const filter = issuedFilter(c);
	if (!filter) return apiError(c, 404, "not_found");
	const rows = await issuedAll(db, filter);
	const list = await listCourses(db, "en");
	const titles = new Map(list.map((x) => [x.id, x.title]));
	const lines = [
		csvLine([
			"credential_id",
			"name",
			"email",
			"course",
			"score_percent",
			"issued",
			"expires",
			"status",
			"revoked",
			"reason",
			"shared",
			"verify_visits",
		]),
	];
	for (const r of rows) {
		lines.push(
			csvLine([
				r.id,
				r.name,
				r.email,
				titles.get(r.courseId),
				pct(r.score ?? 0, r.total ?? 0),
				r.issuedAt.toISOString(),
				r.expiresAt?.toISOString(),
				certificateStatus(r),
				r.revokedAt?.toISOString(),
				r.revokedReason,
				(r.sharedVia ?? []).join(" "),
				r.verifyViews,
			]),
		);
	}
	await audit(db, c.get("session")!.user.id, "certificates.export", filter.courseId, {
		rows: rows.length,
	});
	return new Response(`\uFEFF${lines.join("\r\n")}\r\n`, {
		headers: {
			"content-type": "text/csv; charset=utf-8",
			"content-disposition": `attachment; filename="certificates.csv"`,
			"cache-control": "no-store",
		},
	});
});

certificationAdmin.post(
	"/certificates/:id/revoke",
	requirePermission("certificates.revoke"),
	async (c) => {
		const db = c.get("db");
		const cert = await db
			.select()
			.from(certificates)
			.where(eq(certificates.id, c.req.param("id")))
			.get();
		if (!cert) return apiError(c, 404, "not_found");
		if (cert.revokedAt) return c.json({ ok: true });
		const body = (await readJson<{ reason: string }>(c)) ?? {};
		const reason = String(body.reason ?? "")
			.trim()
			.slice(0, 300);
		await revokeCertificate(c.env, db, cert, reason);
		await audit(db, c.get("session")!.user.id, "certificate.revoke", cert.id, { reason });
		return c.json({ ok: true });
	},
);

certificationAdmin.post(
	"/certificates/:id/restore",
	requirePermission("certificates.revoke"),
	async (c) => {
		const db = c.get("db");
		const cert = await db
			.select()
			.from(certificates)
			.where(eq(certificates.id, c.req.param("id")))
			.get();
		if (!cert) return apiError(c, 404, "not_found");
		await db
			.update(certificates)
			.set({ revokedAt: null, revokedReason: null })
			.where(eq(certificates.id, cert.id));
		await audit(db, c.get("session")!.user.id, "certificate.restore", cert.id);
		return c.json({ ok: true });
	},
);

/** Draws a certificate again with the current design (after a design change, on request). */
certificationAdmin.post(
	"/certificates/:id/redraw",
	requirePermission("certification.edit"),
	async (c) => {
		const db = c.get("db");
		const cert = await db
			.select()
			.from(certificates)
			.where(eq(certificates.id, c.req.param("id")))
			.get();
		if (!cert || !canReachCourse(c.get("session")!.user, cert.courseId))
			return apiError(c, 404, "not_found");
		await clearFiles(c.env, db, cert);
		return c.json({ ok: true });
	},
);

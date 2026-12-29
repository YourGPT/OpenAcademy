/**
 * Learner and public certification APIs: the course exam (start, answer, submit, result), the
 * learner's certificates (name fix, share tracking) and the public verify lookup.
 */

import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import {
	certificates,
	chapters,
	courses,
	examAttempts,
	exams,
	lessons,
	users,
} from "../../db/schema";
import { isLocale, type Locale, translate } from "../../locales";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { inChunks } from "../lib/chunks";
import { getSetting } from "../lib/settings";
import { track } from "../services/analytics";
import { getCourse } from "../services/catalog";
import {
	type Certificate,
	certificateStatus,
	cleanName,
	ensureFiles,
	issueCertificate,
	linkedInAddUrl,
	loadDesign,
	normalizeCertificateId,
	recordShare,
	renameCertificate,
	SHARE_CHANNELS,
	type ShareChannel,
	shareUrls,
	verifyUrl,
} from "../services/certificates";
import { examFinished } from "../services/email-events";
import {
	type Attempt,
	attemptView,
	type Exam,
	examState,
	getExam,
	loadBank,
	missedQuestions,
	pickLocale,
	saveAnswer,
	startAttempt,
	submitAttempt,
} from "../services/exams";
import { apiError, type HonoEnv, readJson, requireUser } from "./types";

export const certification = new Hono<HonoEnv>();

const localeOf = (value: unknown, fallback = "en"): Locale =>
	isLocale(value) ? value : (fallback as Locale);

function rules(
	exam: Pick<Exam, "questionCount" | "passMark" | "maxAttempts" | "cooldownHours">,
	bankSize: number,
) {
	return {
		questionCount: exam.questionCount,
		passMark: exam.passMark,
		passPct: Math.round((exam.passMark / exam.questionCount) * 100),
		maxAttempts: exam.maxAttempts,
		cooldownHours: exam.cooldownHours,
		bankSize,
	};
}

// --- Exam -------------------------------------------------------------------------------------

/** Where the learner stands with a course's exam. Works signed out (to show the card). */
certification.get("/courses/:slug/exam", async (c) => {
	const db = c.get("db");
	const locale = localeOf(c.req.query("locale"));
	const detail = await getCourse(db, { slug: c.req.param("slug") }, locale);
	if (!detail) return apiError(c, 404, "not_found");
	const user = c.get("session")?.user ?? null;
	const state = await examState(db, detail.course.id, user?.id ?? null);
	const exam = await getExam(db, detail.course.id);
	let last = null;
	if (
		exam &&
		user &&
		state.lastAttempt &&
		!state.lastAttempt.passed &&
		state.status !== "in-progress"
	) {
		const attempt = await db
			.select()
			.from(examAttempts)
			.where(eq(examAttempts.id, state.lastAttempt.id))
			.get();
		if (attempt)
			last = await attemptResult(c.env, db, exam, attempt, detail.course.id, c.req.raw);
	}
	return c.json({
		ok: true,
		course: { id: detail.course.id, slug: detail.course.slug, title: detail.title },
		state,
		rules: rules(
			exam ?? { questionCount: 15, passMark: 12, maxAttempts: 3, cooldownHours: 24 },
			state.bankSize,
		),
		name: user?.name ?? null,
		last,
	});
});

certification.post("/courses/:slug/exam/start", requireUser, async (c) => {
	const db = c.get("db");
	const user = c.get("session")!.user;
	const body = (await readJson<{ locale: string; name: string }>(c)) ?? {};
	const course = await db
		.select()
		.from(courses)
		.where(eq(courses.slug, c.req.param("slug")))
		.get();
	if (!course) return apiError(c, 404, "not_found");
	const exam = await getExam(db, course.id);
	const state = await examState(db, course.id, user.id);
	if (!exam || state.status === "no-exam") return apiError(c, 404, "no_exam");
	if (state.status === "in-progress" && state.inProgressId) {
		return c.json({ ok: true, attemptId: state.inProgressId });
	}
	if (state.status !== "ready") return apiError(c, 409, state.status, { state });
	const name = body.name === undefined ? user.name : cleanName(body.name);
	if (!name) return apiError(c, 422, "name_required");
	if (name !== user.name) await db.update(users).set({ name }).where(eq(users.id, user.id));
	const locale = pickLocale(state.languages, body.locale ?? user.locale);
	if (!locale) return apiError(c, 409, "no_language");
	const attemptId = await startAttempt(db, exam, user.id, locale, state.attemptsUsed);
	if (!attemptId) {
		const now = await examState(db, course.id, user.id);
		return apiError(c, 409, now.status, { state: now });
	}
	return c.json({ ok: true, attemptId });
});

async function ownAttempt(db: Db, id: string, userId: string) {
	const attempt = await db.select().from(examAttempts).where(eq(examAttempts.id, id)).get();
	if (!attempt || attempt.userId !== userId) return null;
	const exam = await db.select().from(exams).where(eq(exams.id, attempt.examId)).get();
	if (!exam) return null;
	return { attempt, exam };
}

certification.get("/exam-attempts/:id", requireUser, async (c) => {
	const db = c.get("db");
	const user = c.get("session")!.user;
	const found = await ownAttempt(db, c.req.param("id"), user.id);
	if (!found) return apiError(c, 404, "not_found");
	const { attempt, exam } = found;
	const detail = await getCourse(db, { id: exam.courseId }, attempt.locale);
	const bank = await loadBank(db, exam.id);
	const [{ n }] = await db
		.select({ n: count() })
		.from(examAttempts)
		.where(and(eq(examAttempts.examId, exam.id), eq(examAttempts.userId, user.id)));
	return c.json({
		ok: true,
		submitted: !!attempt.submittedAt,
		course: { slug: detail?.course.slug, title: detail?.title },
		attemptNumber: n,
		rules: rules(exam, bank.length),
		attempt: attempt.submittedAt ? null : attemptView(attempt, bank),
	});
});

certification.put("/exam-attempts/:id/answer", requireUser, async (c) => {
	const db = c.get("db");
	const user = c.get("session")!.user;
	const found = await ownAttempt(db, c.req.param("id"), user.id);
	if (!found) return apiError(c, 404, "not_found");
	if (found.attempt.submittedAt) return apiError(c, 409, "submitted");
	const body =
		(await readJson<{ questionId: string; answer: number | null; flagged: boolean }>(c)) ?? {};
	const answer = body.answer === null || body.answer === undefined ? null : Number(body.answer);
	if (answer !== null && !(Number.isInteger(answer) && answer >= 0 && answer < 4)) {
		return apiError(c, 422, "bad_answer");
	}
	try {
		// `answer` undefined with a flag change keeps the saved answer.
		const keep = body.answer === undefined;
		const current = found.attempt.answers?.[body.questionId ?? ""];
		const order = found.attempt.optionOrder?.[body.questionId ?? ""] ?? [0, 1, 2, 3];
		const shown = keep ? (current === undefined ? null : order.indexOf(current)) : answer;
		await saveAnswer(
			db,
			found.attempt,
			String(body.questionId ?? ""),
			shown,
			typeof body.flagged === "boolean" ? body.flagged : undefined,
		);
	} catch {
		return apiError(c, 422, "bad_question");
	}
	return c.json({ ok: true });
});

certification.post("/exam-attempts/:id/submit", requireUser, async (c) => {
	const db = c.get("db");
	const user = c.get("session")!.user;
	const found = await ownAttempt(db, c.req.param("id"), user.id);
	if (!found) return apiError(c, 404, "not_found");
	const { exam } = found;
	let attempt: Attempt = found.attempt;
	if (!attempt.submittedAt) {
		const closed = await submitAttempt(db, exam, attempt);
		attempt = closed ?? (await ownAttempt(db, attempt.id, user.id))?.attempt ?? attempt;
		if (!attempt.submittedAt) return apiError(c, 409, "out-of-tries");
		if (closed)
			await track(db, attempt.passed ? "exam_passed" : "exam_failed", {
				userId: user.id,
				courseId: exam.courseId,
				locale: attempt.locale,
				data: { score: attempt.score, total: attempt.total },
			});
		if (attempt.passed) {
			const fresh = await db.select().from(users).where(eq(users.id, user.id)).get();
			const name = fresh?.name || user.email.split("@")[0];
			const cert = await issueCertificate(db, {
				userId: user.id,
				courseId: exam.courseId,
				attemptId: attempt.id,
				score: attempt.score ?? 0,
				total: attempt.total ?? 0,
				name,
				locale: attempt.locale,
			});
			// Draw the files now, so the downloads are ready when the page opens.
			c.executionCtx.waitUntil(
				ensureFiles(c.env, db, cert.id, c.req.raw).catch((error) =>
					console.error("[certificates] render", error),
				),
			);
		}
	}
	// Also when a submit is sent again soon after, in case the first one stopped halfway.
	if (attempt.submittedAt && Date.now() - attempt.submittedAt.getTime() < 3600_000)
		await examFinished(c.env, db, attempt.id);
	return c.json({
		ok: true,
		result: await attemptResult(c.env, db, exam, attempt, exam.courseId, c.req.raw),
	});
});

certification.get("/exam-attempts/:id/result", requireUser, async (c) => {
	const db = c.get("db");
	const user = c.get("session")!.user;
	const found = await ownAttempt(db, c.req.param("id"), user.id);
	if (!found?.attempt.submittedAt) return apiError(c, 404, "not_found");
	return c.json({
		ok: true,
		result: await attemptResult(
			c.env,
			db,
			found.exam,
			found.attempt,
			found.exam.courseId,
			c.req.raw,
		),
	});
});

export interface MissedItem {
	id: string;
	prompt: string;
	yourAnswer: string | null;
	rightAnswer: string | null;
	explanation: string | null;
	/** Where to rewatch: lesson slug and number, chapter number, start time. */
	watch: {
		lessonSlug: string;
		lessonNumber: number;
		chapterNumber: number | null;
		startSec: number | null;
	} | null;
}

/** The score, what was missed (and whether to show the right answers), and what comes next. */
export async function attemptResult(
	env: AppEnv,
	db: Db,
	exam: Exam,
	attempt: Attempt,
	courseId: string,
	request: Request,
) {
	const bank = await loadBank(db, exam.id);
	const passed = !!attempt.passed;
	const withAnswers = passed ? exam.reviewAfterPass : exam.answersAfterFail;
	const showList = passed ? exam.reviewAfterPass : true;
	const missed = showList ? await missedQuestions(db, attempt, bank, withAnswers) : [];
	const lessonRows = await db
		.select({ id: lessons.id, slug: lessons.slug, position: lessons.position })
		.from(lessons)
		.where(and(eq(lessons.courseId, courseId), eq(lessons.status, "published")))
		.orderBy(asc(lessons.position))
		.all();
	const lessonInfo = new Map(lessonRows.map((l, i) => [l.id, { slug: l.slug, n: i + 1 }]));
	const chapterIds = missed.map((m) => m.chapterId).filter((x): x is string => !!x);
	const chapterRows = await inChunks(chapterIds, (chunk) =>
		db
			.select({ id: chapters.id, position: chapters.position })
			.from(chapters)
			.where(inArray(chapters.id, chunk))
			.all(),
	);
	const chapterN = new Map(chapterRows.map((ch) => [ch.id, ch.position + 1]));
	const items: MissedItem[] = missed.map((m) => {
		const lesson = m.lessonId ? lessonInfo.get(m.lessonId) : undefined;
		return {
			id: m.id,
			prompt: m.prompt,
			yourAnswer: m.yourAnswer,
			rightAnswer: m.rightAnswer,
			explanation: m.explanation,
			watch: lesson
				? {
						lessonSlug: lesson.slug,
						lessonNumber: lesson.n,
						chapterNumber: m.chapterId ? (chapterN.get(m.chapterId) ?? null) : null,
						startSec: m.startSec,
					}
				: null,
		};
	});
	const used = await db
		.select({ n: count() })
		.from(examAttempts)
		.where(and(eq(examAttempts.examId, exam.id), eq(examAttempts.userId, attempt.userId)));
	const attemptsUsed = used[0]?.n ?? 0;
	const cert = passed
		? await db
				.select({ id: certificates.id })
				.from(certificates)
				.where(
					and(
						eq(certificates.userId, attempt.userId),
						eq(certificates.courseId, courseId),
					),
				)
				.get()
		: undefined;
	return {
		passed,
		score: attempt.score ?? 0,
		total: attempt.total ?? attempt.questionIds.length,
		pct: attempt.total ? Math.round(((attempt.score ?? 0) / attempt.total) * 100) : 0,
		passMark: exam.passMark,
		withAnswers,
		missed: items,
		attemptsUsed,
		triesLeft: Math.max(0, exam.maxAttempts - attemptsUsed),
		cooldownHours: exam.cooldownHours,
		nextAt:
			attempt.submittedAt && !passed
				? attempt.submittedAt.getTime() + exam.cooldownHours * 3_600_000
				: null,
		certificateId: cert?.id ?? null,
		verifyUrl: cert ? verifyUrl(env, cert.id, request) : null,
	};
}

// --- Certificates ------------------------------------------------------------------------------

/** What the learner's certificate page needs, for the owner only. */
export async function certificateForOwner(
	env: AppEnv,
	db: Db,
	cert: Certificate,
	request: Request,
) {
	const academy = await getSetting(db, "academy");
	const locale = localeOf(cert.locale);
	const detail = await getCourse(db, { id: cert.courseId }, locale);
	const url = verifyUrl(env, cert.id, request);
	const course = detail?.title ?? "";
	const postText = translate(locale, "certPage.postText", { course, academy: academy.name });
	const design = await loadDesign(db, cert.courseId);
	return {
		id: cert.id,
		name: cert.nameOnCertificate,
		locale: cert.locale,
		course: { slug: detail?.course.slug ?? "", title: course },
		score: cert.score ?? 0,
		total: cert.total ?? 0,
		pct: cert.total ? Math.round(((cert.score ?? 0) / cert.total) * 100) : 0,
		issuedAt: cert.issuedAt.getTime(),
		expiresAt: cert.expiresAt?.getTime() ?? null,
		nameEditableUntil: cert.nameEditableUntil.getTime(),
		editable: cert.nameEditableUntil.getTime() > Date.now() && !cert.revokedAt,
		status: certificateStatus(cert),
		revokedAt: cert.revokedAt?.getTime() ?? null,
		attemptId: cert.attemptId,
		layout: design.layout,
		verifyUrl: url,
		postText,
		linkedInAdd: linkedInAddUrl({
			course,
			academy: academy.name,
			issuedAt: cert.issuedAt,
			expiresAt: cert.expiresAt,
			url,
			id: cert.id,
		}),
		share: shareUrls({ url, text: postText }),
		files: certificateFiles(cert),
	};
}

export function certificateFiles(cert: Pick<Certificate, "id" | "imageKey">) {
	// The version in the query string busts caches after a name fix.
	const v = cert.imageKey
		? `?v=${cert.imageKey
				.split("/")
				.pop()
				?.replace(/\.png$/, "")}`
		: "";
	const base = `/files/certificates/${cert.id}`;
	return {
		pdf: `${base}/certificate.pdf${v}`,
		image: `${base}/certificate.png${v}`,
		preview: `${base}/preview.png${v}`,
	};
}

async function ownCertificate(db: Db, id: string, userId: string) {
	const cert = await db.select().from(certificates).where(eq(certificates.id, id)).get();
	return cert && cert.userId === userId ? cert : null;
}

certification.get("/certificates/:id", requireUser, async (c) => {
	const db = c.get("db");
	const cert = await ownCertificate(db, c.req.param("id"), c.get("session")!.user.id);
	if (!cert) return apiError(c, 404, "not_found");
	return c.json({ ok: true, certificate: await certificateForOwner(c.env, db, cert, c.req.raw) });
});

certification.patch("/certificates/:id", requireUser, async (c) => {
	const db = c.get("db");
	const cert = await ownCertificate(db, c.req.param("id"), c.get("session")!.user.id);
	if (!cert) return apiError(c, 404, "not_found");
	const body = (await readJson<{ name: string }>(c)) ?? {};
	const name = cleanName(body.name);
	if (!name) return apiError(c, 422, "bad_name");
	if (name !== cert.nameOnCertificate) {
		const ok = await renameCertificate(c.env, db, cert, name);
		if (!ok) return apiError(c, 409, "name_locked");
		// Draw it again before answering, so the page shows the new name straight away.
		await ensureFiles(c.env, db, cert.id, c.req.raw).catch((error) =>
			console.error("[certificates] render", error),
		);
	}
	const fresh = (await db.select().from(certificates).where(eq(certificates.id, cert.id)).get())!;
	return c.json({
		ok: true,
		certificate: await certificateForOwner(c.env, db, fresh, c.req.raw),
	});
});

certification.post("/certificates/:id/shared", requireUser, async (c) => {
	const db = c.get("db");
	const cert = await ownCertificate(db, c.req.param("id"), c.get("session")!.user.id);
	if (!cert) return apiError(c, 404, "not_found");
	const body = (await readJson<{ via: string }>(c)) ?? {};
	if (!SHARE_CHANNELS.includes(body.via as ShareChannel)) return apiError(c, 422, "bad_channel");
	await recordShare(db, cert, body.via as ShareChannel);
	return c.json({ ok: true });
});

certification.get("/me/certificates", requireUser, async (c) => {
	const db = c.get("db");
	const user = c.get("session")!.user;
	const locale = localeOf(c.req.query("locale"), user.locale);
	const rows = await db
		.select()
		.from(certificates)
		.where(eq(certificates.userId, user.id))
		.orderBy(desc(certificates.issuedAt))
		.all();
	const items = [];
	for (const cert of rows) {
		const detail = await getCourse(db, { id: cert.courseId }, locale);
		items.push({
			id: cert.id,
			course: { slug: detail?.course.slug ?? "", title: detail?.title ?? "" },
			pct: cert.total ? Math.round(((cert.score ?? 0) / cert.total) * 100) : 0,
			issuedAt: cert.issuedAt.getTime(),
			status: certificateStatus(cert),
		});
	}
	return c.json({ ok: true, certificates: items });
});

// --- Public verify -----------------------------------------------------------------------------

export async function verifyLookup(
	env: AppEnv,
	db: Db,
	input: string,
	locale: Locale,
	request?: Request,
) {
	const id = normalizeCertificateId(input);
	const cert = id
		? await db.select().from(certificates).where(eq(certificates.id, id)).get()
		: undefined;
	if (!cert) return { status: "unknown" as const, id: id ?? input.slice(0, 40) };
	const [academy, detail, design, exam] = await Promise.all([
		getSetting(db, "academy"),
		getCourse(db, { id: cert.courseId }, locale),
		loadDesign(db, cert.courseId),
		getExam(db, cert.courseId),
	]);
	const bank = exam ? await loadBank(db, exam.id) : [];
	const custom = design.text[locale] ?? design.text[localeOf(cert.locale)] ?? {};
	const status = certificateStatus(cert);
	const course = detail?.course;
	return {
		status,
		id: cert.id,
		name: cert.nameOnCertificate,
		academy: academy.name,
		course: {
			slug: course && course.visibility !== "hidden" ? course.slug : null,
			title: detail?.title ?? "",
		},
		issuedAt: cert.issuedAt.getTime(),
		expiresAt: cert.expiresAt?.getTime() ?? null,
		revokedAt: cert.revokedAt?.getTime() ?? null,
		score:
			design.show.score && cert.total
				? Math.round(((cert.score ?? 0) / cert.total) * 100)
				: null,
		skills: design.show.skills ? (custom.skills ?? []) : [],
		layout: design.layout,
		test: exam
			? {
					count: exam.questionCount,
					bank: bank.length,
					pct: Math.round((exam.passMark / exam.questionCount) * 100),
				}
			: null,
		url: verifyUrl(env, cert.id, request),
		files: status === "revoked" ? null : certificateFiles(cert),
	};
}

/** Counts a visit to the verify page. */
export async function countVerifyView(db: Db, id: string) {
	await db
		.update(certificates)
		.set({ verifyViews: sql`${certificates.verifyViews} + 1` })
		.where(eq(certificates.id, id));
}

certification.get("/verify/:id", async (c) => {
	const db = c.get("db");
	const locale = localeOf(c.req.query("locale"));
	const result = await verifyLookup(c.env, db, c.req.param("id"), locale, c.req.raw);
	c.header("cache-control", "no-store");
	return c.json({ ok: true, certificate: result });
});

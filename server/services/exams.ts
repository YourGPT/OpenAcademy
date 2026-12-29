/**
 * Course exams: a bank of multiple-choice questions, of which each attempt draws `questionCount`
 * (15 of 24 by default). `passMark` right answers pass (12). Three tries, 24 hours apart. An exam
 * is offered in a language only when every question in the bank has that language.
 */
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
	certificates,
	chapters,
	examAttempts,
	examQuestions,
	examQuestionTranslations,
	exams,
	lessons,
	progress,
} from "../../db/schema";
import { isLocale, LOCALES, type Locale } from "../../locales";
import type { Db } from "../db";
import { inChunks } from "../lib/chunks";
import { randomBytes } from "../lib/crypto";

export const OPTION_COUNT = 4;
export const DEFAULT_RULES = { questionCount: 15, passMark: 12, maxAttempts: 3, cooldownHours: 24 };

export type Exam = typeof exams.$inferSelect;
export type Attempt = typeof examAttempts.$inferSelect;

export interface BankQuestion {
	id: string;
	position: number;
	correctOption: number;
	lessonId: string | null;
	chapterId: string | null;
	translations: Map<string, { prompt: string; options: string[]; explanation: string | null }>;
}

export async function getExam(db: Db, courseId: string): Promise<Exam | undefined> {
	return db.select().from(exams).where(eq(exams.courseId, courseId)).get();
}

/** Makes the course's exam if it has none (disabled until the bank is full). */
export async function ensureExam(db: Db, courseId: string): Promise<Exam> {
	const existing = await getExam(db, courseId);
	if (existing) return existing;
	await db
		.insert(exams)
		.values({ courseId, ...DEFAULT_RULES })
		.onConflictDoNothing();
	return (await getExam(db, courseId))!;
}

export async function loadBank(db: Db, examId: string): Promise<BankQuestion[]> {
	// Joined on the exam: a bank can hold more questions than D1 takes IDs in one query.
	const [rows, translations] = await db.batch([
		db
			.select()
			.from(examQuestions)
			.where(eq(examQuestions.examId, examId))
			.orderBy(asc(examQuestions.position), asc(examQuestions.createdAt)),
		db
			.select({ t: examQuestionTranslations })
			.from(examQuestionTranslations)
			.innerJoin(examQuestions, eq(examQuestions.id, examQuestionTranslations.questionId))
			.where(eq(examQuestions.examId, examId)),
	]);
	return toBank(
		rows,
		translations.map((r) => r.t),
	);
}

/** Several exams' questions as one bank for each exam, by its ID. */
export function toBanks(
	rows: (typeof examQuestions.$inferSelect)[],
	translations: (typeof examQuestionTranslations.$inferSelect)[],
): Map<string, BankQuestion[]> {
	const bank = toBank(rows, translations);
	const banks = new Map<string, BankQuestion[]>();
	for (const [i, row] of rows.entries()) {
		const own = banks.get(row.examId);
		if (own) own.push(bank[i]);
		else banks.set(row.examId, [bank[i]]);
	}
	return banks;
}

function toBank(
	rows: (typeof examQuestions.$inferSelect)[],
	translations: (typeof examQuestionTranslations.$inferSelect)[],
): BankQuestion[] {
	const byQuestion = new Map<string, BankQuestion["translations"]>(
		rows.map((r) => [r.id, new Map()]),
	);
	for (const { questionId, locale, prompt, options, explanation } of translations)
		byQuestion.get(questionId)?.set(locale, { prompt, options, explanation });
	return rows.map((r) => ({
		id: r.id,
		position: r.position,
		correctOption: r.correctOption,
		lessonId: r.lessonId,
		chapterId: r.chapterId,
		translations: byQuestion.get(r.id)!,
	}));
}

/** A translation counts when the question and all four answers are filled in. */
export function isComplete(t: { prompt: string; options: string[] } | undefined): boolean {
	return (
		!!t &&
		!!t.prompt.trim() &&
		t.options.length === OPTION_COUNT &&
		t.options.every((o) => !!o?.trim())
	);
}

/** Languages the exam can be taken in: every question in the bank has them. */
export function examLanguages(bank: BankQuestion[]): Locale[] {
	if (!bank.length) return [];
	return LOCALES.filter((l) => bank.every((q) => isComplete(q.translations.get(l))));
}

/** Per-language counts, for "22 of 24 done". */
export function translationCounts(bank: BankQuestion[]): Record<string, number> {
	const out: Record<string, number> = {};
	for (const l of LOCALES) out[l] = bank.filter((q) => isComplete(q.translations.get(l))).length;
	return out;
}

/** Why an exam can't be switched on, or null when it can. */
export function enableProblem(exam: Exam, bank: BankQuestion[]): string | null {
	if (bank.length < exam.questionCount) {
		return `The bank needs at least ${exam.questionCount} questions. It has ${bank.length}.`;
	}
	if (!examLanguages(bank).length)
		return "Every question needs all four answers in at least one language.";
	return null;
}

/** Published lessons, and how many of them this learner watched to 90%. */
export async function courseWatch(db: Db, courseId: string, userId: string | null) {
	const published = await db
		.select({ id: lessons.id, durationSec: lessons.durationSec })
		.from(lessons)
		.where(and(eq(lessons.courseId, courseId), eq(lessons.status, "published")))
		.all();
	let watched = 0;
	if (userId && published.length) {
		const done = await db
			.select({ id: progress.lessonId })
			.from(progress)
			.innerJoin(lessons, eq(lessons.id, progress.lessonId))
			.where(
				and(
					eq(progress.userId, userId),
					eq(lessons.courseId, courseId),
					eq(lessons.status, "published"),
					isNotNull(progress.completedAt),
				),
			)
			.all();
		watched = done.length;
	}
	return {
		total: published.length,
		watched,
		durationSec: published.reduce((sum, l) => sum + (l.durationSec ?? 0), 0),
	};
}

/** Uniform random integer below `n`, from the Web Crypto source. */
function randomBelow(n: number): number {
	const limit = Math.floor(256 / n) * n;
	for (;;) {
		for (const b of randomBytes(16)) if (b < limit) return b % n;
	}
}

function randomIndex(n: number): number {
	if (n <= 256) return randomBelow(n);
	const buf = new Uint32Array(1);
	const limit = Math.floor(0x1_0000_0000 / n) * n;
	for (;;) {
		crypto.getRandomValues(buf);
		if (buf[0] < limit) return buf[0] % n;
	}
}

export function shuffled<T>(items: T[]): T[] {
	const out = [...items];
	for (let i = out.length - 1; i > 0; i--) {
		const j = randomIndex(i + 1);
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
}

/** Draws questions for a new attempt, preferring ones the learner hasn't seen yet. */
export function drawQuestions(
	bank: BankQuestion[],
	count: number,
	seen: Set<string>,
	shuffle: boolean,
): string[] {
	const fresh = shuffled(bank.filter((q) => !seen.has(q.id)));
	const again = shuffled(bank.filter((q) => seen.has(q.id)));
	const picked = [...fresh, ...again].slice(0, count);
	if (shuffle) return picked.map((q) => q.id);
	// Without shuffling, keep the bank's order.
	const ids = new Set(picked.map((q) => q.id));
	return bank.filter((q) => ids.has(q.id)).map((q) => q.id);
}

export interface ExamState {
	status: "no-exam" | "locked" | "ready" | "in-progress" | "waiting" | "out-of-tries" | "passed";
	watched: number;
	lessons: number;
	durationSec: number;
	attemptsUsed: number;
	maxAttempts: number;
	/** When the next try opens (status "waiting"). */
	nextAt: number | null;
	languages: Locale[];
	questionCount: number;
	passMark: number;
	bankSize: number;
	inProgressId: string | null;
	lastAttempt: {
		id: string;
		score: number | null;
		total: number | null;
		passed: boolean | null;
		submittedAt: number | null;
	} | null;
	certificateId: string | null;
}

/** Where a learner stands with a course's exam. */
export async function examState(
	db: Db,
	courseId: string,
	userId: string | null,
	now = Date.now(),
): Promise<ExamState> {
	const exam = await getExam(db, courseId);
	const watch = await courseWatch(db, courseId, userId);
	if (!exam?.enabled) return examStanding(exam, [], watch, null, now);
	const bank = await loadBank(db, exam.id);
	if (!userId) return examStanding(exam, bank, watch, null, now);
	const cert = await db
		.select({ id: certificates.id })
		.from(certificates)
		.where(and(eq(certificates.userId, userId), eq(certificates.courseId, courseId)))
		.get();
	const attempts = await db
		.select()
		.from(examAttempts)
		.where(and(eq(examAttempts.examId, exam.id), eq(examAttempts.userId, userId)))
		.orderBy(desc(examAttempts.startedAt))
		.all();
	return examStanding(exam, bank, watch, { certificateId: cert?.id ?? null, attempts }, now);
}

/**
 * The same from what's already read. `mine` is null for a visitor, and its attempts come newest
 * first.
 */
export function examStanding(
	exam: Exam | undefined,
	bank: BankQuestion[],
	watch: { total: number; watched: number; durationSec: number },
	mine: {
		certificateId: string | null;
		attempts: Pick<Attempt, "id" | "score" | "total" | "passed" | "submittedAt">[];
	} | null,
	now = Date.now(),
): ExamState {
	const base: ExamState = {
		status: "no-exam",
		watched: watch.watched,
		lessons: watch.total,
		durationSec: watch.durationSec,
		attemptsUsed: 0,
		maxAttempts: exam?.maxAttempts ?? DEFAULT_RULES.maxAttempts,
		nextAt: null,
		languages: [],
		questionCount: exam?.questionCount ?? DEFAULT_RULES.questionCount,
		passMark: exam?.passMark ?? DEFAULT_RULES.passMark,
		bankSize: 0,
		inProgressId: null,
		lastAttempt: null,
		certificateId: null,
	};
	if (!exam?.enabled) return base;
	base.languages = examLanguages(bank);
	base.bankSize = bank.length;
	if (bank.length < exam.questionCount || !base.languages.length) return base;
	if (!mine) return { ...base, status: "locked" };

	const { certificateId, attempts } = mine;
	const submitted = attempts.filter((a) => a.submittedAt);
	// An open attempt can't be handed in once the tries are used (the limit was lowered meanwhile).
	const open =
		submitted.length < exam.maxAttempts ? attempts.find((a) => !a.submittedAt) : undefined;
	const last = submitted[0];
	const state: ExamState = {
		...base,
		attemptsUsed: submitted.length,
		inProgressId: open?.id ?? null,
		certificateId,
		lastAttempt: last
			? {
					id: last.id,
					score: last.score,
					total: last.total,
					passed: last.passed,
					submittedAt: last.submittedAt?.getTime() ?? null,
				}
			: null,
	};
	if (certificateId || submitted.some((a) => a.passed)) return { ...state, status: "passed" };
	if (open) return { ...state, status: "in-progress" };
	if (watch.total === 0 || watch.watched < watch.total) return { ...state, status: "locked" };
	if (submitted.length >= exam.maxAttempts) return { ...state, status: "out-of-tries" };
	if (last?.submittedAt) {
		const nextAt = last.submittedAt.getTime() + exam.cooldownHours * 3_600_000;
		if (nextAt > now) return { ...state, status: "waiting", nextAt };
	}
	return { ...state, status: "ready" };
}

export function pickLocale(languages: Locale[], wanted: unknown): Locale | null {
	if (isLocale(wanted) && languages.includes(wanted)) return wanted;
	return languages.includes("en") ? "en" : (languages[0] ?? null);
}

/**
 * Starts an attempt, or returns the open one. Call only when the state is "ready", with the number
 * of attempts it counted: null means one was handed in since, so the state has to be read again.
 */
export async function startAttempt(
	db: Db,
	exam: Exam,
	userId: string,
	locale: Locale,
	attemptsUsed: number,
): Promise<string | null> {
	const bank = await loadBank(db, exam.id);
	const mine = and(eq(examAttempts.examId, exam.id), eq(examAttempts.userId, userId));
	const previous = await db
		.select({ questionIds: examAttempts.questionIds })
		.from(examAttempts)
		.where(mine)
		.all();
	const seen = new Set(previous.flatMap((p) => p.questionIds));
	const questionIds = drawQuestions(bank, exam.questionCount, seen, exam.shuffle);
	const optionOrder: Record<string, number[]> = {};
	if (exam.shuffle) {
		for (const id of questionIds) optionOrder[id] = shuffled([0, 1, 2, 3]);
	}
	// One statement, so of several starts at once only one makes an attempt: the unique index
	// refuses a second open one, and the count one that was checked before the last was handed in.
	await db.$client
		.prepare(
			`INSERT INTO exam_attempts
				(id, exam_id, user_id, locale, question_ids, option_order, answers, flags, started_at)
			 SELECT ?1, ?2, ?3, ?4, ?5, ?6, '{}', '[]', ?7
			 WHERE (SELECT count(*) FROM exam_attempts
				WHERE exam_id = ?2 AND user_id = ?3 AND submitted_at IS NOT NULL) = ?8
			 ON CONFLICT DO NOTHING`,
		)
		.bind(
			crypto.randomUUID(),
			exam.id,
			userId,
			locale,
			JSON.stringify(questionIds),
			JSON.stringify(optionOrder),
			Date.now(),
			attemptsUsed,
		)
		.run();
	const open = await db
		.select({ id: examAttempts.id })
		.from(examAttempts)
		.where(and(mine, isNull(examAttempts.submittedAt)))
		.get();
	return open?.id ?? null;
}

export interface AttemptQuestion {
	id: string;
	prompt: string;
	/** In the order shown. */
	options: string[];
	/** The shown position the learner picked, or null. */
	answer: number | null;
	flagged: boolean;
}

/** The attempt as the learner sees it: no right answers. */
export function attemptView(attempt: Attempt, bank: BankQuestion[]) {
	const byId = new Map(bank.map((q) => [q.id, q]));
	const questions: AttemptQuestion[] = [];
	for (const id of attempt.questionIds) {
		const q = byId.get(id);
		const t = q?.translations.get(attempt.locale);
		if (!q || !t) continue;
		const order = attempt.optionOrder?.[id] ?? [0, 1, 2, 3];
		const stored = attempt.answers?.[id];
		questions.push({
			id,
			prompt: t.prompt,
			options: order.map((i) => t.options[i]),
			answer: stored === undefined ? null : order.indexOf(stored),
			flagged: (attempt.flags ?? []).includes(id),
		});
	}
	return { id: attempt.id, locale: attempt.locale, questions };
}

/** Saves one answer (by shown position) and the flag. */
export async function saveAnswer(
	db: Db,
	attempt: Attempt,
	questionId: string,
	shown: number | null,
	flagged: boolean | undefined,
): Promise<void> {
	if (!attempt.questionIds.includes(questionId)) throw new Error("not-in-attempt");
	let stored: number | null = null;
	if (shown !== null) {
		const order = attempt.optionOrder?.[questionId] ?? [0, 1, 2, 3];
		const option = order[shown];
		if (option === undefined) throw new Error("bad-option");
		stored = option;
	}
	// Changed in place in the database, one question at a time: two saves sent at once (answering
	// quickly) each keep their own answer instead of the later one writing back an older copy.
	const path = `$."${questionId}"`;
	const answers = sql`coalesce(${examAttempts.answers}, '{}')`;
	const flags = sql`coalesce(${examAttempts.flags}, '[]')`;
	await db
		.update(examAttempts)
		.set({
			answers:
				stored === null
					? sql`json_remove(${answers}, ${path})`
					: sql`json_set(${answers}, ${path}, ${stored})`,
			...(flagged === undefined
				? {}
				: {
						flags: flagged
							? sql`CASE WHEN EXISTS (SELECT 1 FROM json_each(${flags}) WHERE value = ${questionId}) THEN ${flags} ELSE json_insert(${flags}, '$[#]', ${questionId}) END`
							: sql`(SELECT coalesce(json_group_array(value), '[]') FROM json_each(${flags}) WHERE value <> ${questionId})`,
					}),
		})
		.where(and(eq(examAttempts.id, attempt.id), isNull(examAttempts.submittedAt)));
}

export interface Missed {
	id: string;
	prompt: string;
	yourAnswer: string | null;
	rightAnswer: string | null;
	explanation: string | null;
	lessonId: string | null;
	chapterId: string | null;
	/** "Lesson 8 · Handoff rules · 0:40" is built by the caller from these. */
	startSec: number | null;
}

/**
 * Scores an open attempt and closes it. Null when it was handed in already, or when the learner has
 * no tries left. Both are checked in the update itself, so two submits at once can't both count.
 */
export async function submitAttempt(db: Db, exam: Exam, attempt: Attempt): Promise<Attempt | null> {
	const bank = await loadBank(db, exam.id);
	const byId = new Map(bank.map((q) => [q.id, q]));
	let score = 0;
	for (const id of attempt.questionIds) {
		const q = byId.get(id);
		if (q && attempt.answers?.[id] === q.correctOption) score++;
	}
	const total = attempt.questionIds.length;
	const passed = score >= exam.passMark;
	const [closed] = await db
		.update(examAttempts)
		.set({ score, total, passed, submittedAt: new Date() })
		.where(
			and(
				eq(examAttempts.id, attempt.id),
				isNull(examAttempts.submittedAt),
				sql`(SELECT count(*) FROM exam_attempts used WHERE used.exam_id = ${exam.id}
					AND used.user_id = ${attempt.userId} AND used.submitted_at IS NOT NULL) < ${exam.maxAttempts}`,
			),
		)
		.returning();
	return closed ?? null;
}

/** Questions the learner got wrong, with the right answer and where to rewatch it. */
export async function missedQuestions(
	db: Db,
	attempt: Attempt,
	bank: BankQuestion[],
	withAnswers: boolean,
): Promise<Missed[]> {
	const byId = new Map(bank.map((q) => [q.id, q]));
	const chapterIds = bank.map((q) => q.chapterId).filter((x): x is string => !!x);
	// The whole bank's chapters: more IDs than D1 takes in one query, in slices.
	const chapterRows = await inChunks(chapterIds, (chunk) =>
		db
			.select({ id: chapters.id, startSec: chapters.startSec })
			.from(chapters)
			.where(inArray(chapters.id, chunk))
			.all(),
	);
	const starts = new Map(chapterRows.map((c) => [c.id, c.startSec]));
	const out: Missed[] = [];
	for (const id of attempt.questionIds) {
		const q = byId.get(id);
		if (!q) continue;
		const answer = attempt.answers?.[id];
		if (answer === q.correctOption) continue;
		const t = q.translations.get(attempt.locale);
		out.push({
			id,
			prompt: t?.prompt ?? "",
			yourAnswer: answer === undefined ? null : (t?.options[answer] ?? null),
			rightAnswer: withAnswers ? (t?.options[q.correctOption] ?? null) : null,
			explanation: withAnswers ? (t?.explanation ?? null) : null,
			lessonId: q.lessonId,
			chapterId: q.chapterId,
			startSec: q.chapterId ? (starts.get(q.chapterId) ?? null) : null,
		});
	}
	return out;
}

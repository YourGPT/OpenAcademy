/**
 * What the course tutor knows about every course: its lessons, length, languages, and exam and
 * certificate, with where the learner stands in each. Only what the academy's own pages show, and
 * never an exam's questions.
 */
import { asc, desc, eq, inArray } from "drizzle-orm";
import {
	certificates,
	examAttempts,
	examQuestions,
	examQuestionTranslations,
	exams,
	lessonMedia,
	lessons,
	lessonTranslations,
	progress,
} from "../../db/schema";
import { isLocale, type Locale, localeName } from "../../locales";
import type { Db } from "../db";
import { getSetting } from "../lib/settings";
import {
	groupMedia,
	listCourses,
	listPaths,
	mediaColumns,
	pick,
	resolveLanguages,
} from "./catalog";
import { type CertificateStatus, certificateStatus } from "./certificates";
import { type ExamState, examStanding, toBanks } from "./exams";

export interface TutorLessonInfo {
	slug: string;
	title: string;
	durationSec: number | null;
	watched: boolean;
	/** Where the learner stopped, or 0. */
	positionSec: number;
}

export interface TutorExamInfo
	extends Pick<
		ExamState,
		| "questionCount"
		| "passMark"
		| "maxAttempts"
		| "attemptsUsed"
		| "watched"
		| "lessons"
		| "nextAt"
	> {
	status: Exclude<ExamState["status"], "no-exam">;
	cooldownHours: number;
	/** Names of the languages it can be taken in. */
	languages: string[];
	certificate: { id: string; status: CertificateStatus } | null;
}

export interface TutorCourseInfo {
	slug: string;
	title: string;
	summary: string;
	/** The learning path it's in. */
	path: string | null;
	durationSec: number;
	/** Names of the languages every lesson can be heard or read in. */
	audio: string[];
	captions: string[];
	lessons: TutorLessonInfo[];
	/** The exam that gives the certificate, when learners can take one. */
	exam: TutorExamInfo | null;
}

const names = (codes: string[]) => codes.filter(isLocale).map(localeName);

/** The public courses, and the one that's open when only its link opens it. */
export async function tutorCourses(
	db: Db,
	opts: { locale: Locale; userId: string | null; open?: string | null },
): Promise<TutorCourseInfo[]> {
	const { locale, userId, open } = opts;
	const [list, paths, mode] = await Promise.all([
		listCourses(db, locale),
		listPaths(db, locale),
		getSetting(db, "languages.fallback"),
	]);
	const shown = list.filter(
		(c) =>
			c.publishedCount > 0 &&
			(c.visibility === "public" || (c.visibility === "link" && c.slug === open)),
	);
	if (!shown.length) return [];

	// Whole tables, as listCourses reads them: no query per course, and no list of IDs to outgrow
	// D1's limit.
	const [lessonRows, texts, mediaRows, examRows, questions, questionTexts] = await db.batch([
		db
			.select({
				id: lessons.id,
				courseId: lessons.courseId,
				slug: lessons.slug,
				folder: lessons.folder,
				durationSec: lessons.durationSec,
				originalLocale: lessons.originalLocale,
			})
			.from(lessons)
			.where(eq(lessons.status, "published"))
			.orderBy(asc(lessons.position)),
		db
			.select({
				lessonId: lessonTranslations.lessonId,
				locale: lessonTranslations.locale,
				title: lessonTranslations.title,
			})
			.from(lessonTranslations),
		db
			.select(mediaColumns)
			.from(lessonMedia)
			.where(inArray(lessonMedia.kind, ["audio", "captions"])),
		db.select().from(exams).where(eq(exams.enabled, true)),
		db
			.select({ q: examQuestions })
			.from(examQuestions)
			.innerJoin(exams, eq(exams.id, examQuestions.examId))
			.where(eq(exams.enabled, true)),
		db
			.select({ t: examQuestionTranslations })
			.from(examQuestionTranslations)
			.innerJoin(examQuestions, eq(examQuestions.id, examQuestionTranslations.questionId))
			.innerJoin(exams, eq(exams.id, examQuestions.examId))
			.where(eq(exams.enabled, true)),
	]);
	const [watchedRows, attempts, certs] = userId
		? await db.batch([
				db
					.select({
						lessonId: progress.lessonId,
						positionSec: progress.positionSec,
						completedAt: progress.completedAt,
					})
					.from(progress)
					.where(eq(progress.userId, userId)),
				db
					.select({
						id: examAttempts.id,
						examId: examAttempts.examId,
						score: examAttempts.score,
						total: examAttempts.total,
						passed: examAttempts.passed,
						submittedAt: examAttempts.submittedAt,
					})
					.from(examAttempts)
					.where(eq(examAttempts.userId, userId))
					.orderBy(desc(examAttempts.startedAt)),
				db
					.select({
						id: certificates.id,
						courseId: certificates.courseId,
						revokedAt: certificates.revokedAt,
						expiresAt: certificates.expiresAt,
					})
					.from(certificates)
					.where(eq(certificates.userId, userId)),
			])
		: [[], [], []];
	const media = groupMedia(
		lessonRows.map((l) => l.id),
		mediaRows,
	);
	const watched = new Map(watchedRows.map((p) => [p.lessonId, p]));
	const banks = toBanks(
		questions.map((r) => r.q),
		questionTexts.map((r) => r.t),
	);

	return shown.map((c) => {
		const published = lessonRows.filter((l) => l.courseId === c.id);
		if (c.newestFirst) published.reverse();
		const own = published.filter(
			(l) =>
				!resolveLanguages(
					{ originalLocale: l.originalLocale, languages: media.get(l.id)! },
					locale,
					mode,
				).hidden,
		);
		const everyLesson = (has: (l: (typeof own)[number], code: string) => boolean) =>
			names(
				[
					...new Set(
						own.flatMap((l) => [
							l.originalLocale,
							...media.get(l.id)!.audio,
							...media.get(l.id)!.captions,
						]),
					),
				].filter((code) => own.every((l) => has(l, code))),
			);
		const exam = examRows.find((e) => e.courseId === c.id);
		const cert = certs.find((x) => x.courseId === c.id);
		const state = examStanding(
			exam,
			(exam && banks.get(exam.id)) ?? [],
			{
				total: published.length,
				watched: published.filter((l) => watched.get(l.id)?.completedAt).length,
				durationSec: c.durationSec,
			},
			userId
				? {
						certificateId: cert?.id ?? null,
						attempts: attempts.filter((a) => a.examId === exam?.id),
					}
				: null,
		);
		return {
			slug: c.slug,
			title: c.title,
			summary: c.summary ?? "",
			path: paths.find((p) => p.slug === c.pathSlug)?.title ?? null,
			durationSec: own.reduce((sum, l) => sum + (l.durationSec ?? 0), 0),
			audio: everyLesson(
				(l, code) => code === l.originalLocale || media.get(l.id)!.audio.includes(code),
			),
			captions: everyLesson((l, code) => media.get(l.id)!.captions.includes(code)),
			lessons: own.map((l) => {
				const p = watched.get(l.id);
				return {
					slug: l.slug,
					title:
						pick(
							texts.filter((x) => x.lessonId === l.id),
							locale,
							l.originalLocale,
						)?.title ??
						l.folder ??
						l.slug,
					durationSec: l.durationSec,
					watched: Boolean(p?.completedAt),
					positionSec: p && !p.completedAt ? p.positionSec : 0,
				};
			}),
			exam:
				!exam || state.status === "no-exam"
					? null
					: {
							status: state.status,
							questionCount: state.questionCount,
							passMark: state.passMark,
							maxAttempts: state.maxAttempts,
							attemptsUsed: state.attemptsUsed,
							watched: state.watched,
							lessons: state.lessons,
							nextAt: state.nextAt,
							cooldownHours: exam.cooldownHours,
							languages: names(state.languages),
							certificate: cert
								? { id: cert.id, status: certificateStatus(cert) }
								: null,
						},
		};
	});
}

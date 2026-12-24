/**
 * Everything an API key can do: each entry is one HTTP endpoint under /api/v1 and one MCP tool.
 *
 * Changes go through the admin's own routes (`ctx.admin`) with the key creator's session, so their
 * validation, role checks, course limits and audit entries apply as they do in the admin. Reads use
 * the same services as the admin pages, with the same limits. Left out on purpose: API keys, team
 * members and ownership, deploy settings, exports, and anything that holds a secret (webhook
 * addresses, signing keys, booking tools).
 */
import { and, eq, inArray } from "drizzle-orm";
import {
	audiences,
	certificates,
	chapters,
	courses,
	courseTranslations,
	examQuestions,
	examQuestionTranslations,
	exams,
	lessons,
	lessonTranslations,
	shareLinks,
} from "../../../db/schema";
import { LOCALES } from "../../../locales";
import type { Db } from "../../db";
import { APP_VERSION, type AppEnv, siteOrigin } from "../../env";
import { inChunks } from "../../lib/chunks";
import { canReachCourse, courseScope, inScope } from "../../lib/course-access";
import { EMAILS, type EmailDef, type EmailKind } from "../../lib/email-model";
import type { Permission } from "../../lib/permissions";
import type { SessionUser } from "../../lib/session";
import { getSettings } from "../../lib/settings";
import { overview } from "../../services/analytics";
import { members, rulesOf } from "../../services/audiences";
import { getCourse, getLesson, listCourses, listPaths } from "../../services/catalog";
import { certificateStatus } from "../../services/certificates";
import { editedEmails, emailSwitches } from "../../services/emails";
import { learnerFacts } from "../../services/learners";
import { getSiteInfo } from "../../services/site";
import {
	certificationOverview,
	courseExamDetail,
	issuedCount,
	issuedRows,
} from "../certification-admin";
import { learnerDetail, learnerList, shareLinkList } from "../growth";
import type { Field, Fields } from "./schema";

export class OperationError extends Error {
	constructor(
		public status: number,
		public code: string,
		public extra: Record<string, unknown> = {},
	) {
		super(code);
	}
}

export interface Pagination {
	page: number;
	perPage: number;
	total: number;
	pages: number;
}

export interface Result {
	data: unknown;
	pagination?: Pagination;
}

export interface OperationContext {
	env: AppEnv;
	db: Db;
	user: SessionUser;
	/** Calls one of the admin's routes as the key's creator. Throws its error. */
	admin(method: string, path: string, body?: unknown): Promise<Record<string, any>>;
}

export interface Operation {
	/** The MCP tool's name, and the operationId. */
	name: string;
	title: string;
	description: string;
	method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
	/** Under /api/v1, with {parameters}. */
	path: string;
	/** A read-only key can use "read" operations only. */
	access: "read" | "write";
	/** What the key's creator must be allowed to do. */
	permission: Permission;
	input: Fields;
	required?: string[];
	/** Deletes something, or takes something away from learners. */
	destructive?: boolean;
	/** Can send email to people. */
	sendsEmail?: boolean;
	/** Calls an hour per key, for the ones that send a lot. */
	hourlyLimit?: number;
	run(ctx: OperationContext, input: Record<string, any>): Promise<Result>;
}

// --- Fields --------------------------------------------------------------------------------------

/** No dots or slashes, so an ID can't change the path of an admin route. */
const id = (description: string): Field => ({
	type: "string",
	description,
	pattern: "^[A-Za-z0-9_-]{1,64}$",
});
const text = (description: string, maxLength: number): Field => ({
	type: "string",
	description,
	maxLength,
});
const needed = (description: string, maxLength: number): Field => ({
	...text(description, maxLength),
	minLength: 1,
});
const clearable = (description: string, maxLength: number): Field => ({
	...text(`${description} Null clears it.`, maxLength),
	nullable: true,
});
const flag = (description: string): Field => ({ type: "boolean", description });
const choice = (values: readonly string[], description: string): Field => ({
	type: "string",
	enum: values,
	description,
});
const whole = (description: string, minimum: number, maximum: number): Field => ({
	type: "integer",
	description,
	minimum,
	maximum,
});
const locale = (description: string) => choice(LOCALES, description);

const PAGES: Fields = {
	page: { ...whole("Page number, from 1.", 1, 100_000), default: 1 },
	perPage: { ...whole("Rows per page.", 1, 100), default: 25 },
};
const courseId = id("Course ID, from list_courses.");
const lessonId = id("Lesson ID, from get_course.");
const VISIBILITY = ["public", "link", "hidden"] as const;

function paging(input: Record<string, any>, total: number): Pagination {
	const perPage = input.perPage ?? 25;
	return {
		page: input.page ?? 1,
		perPage,
		total,
		pages: Math.max(1, Math.ceil(total / perPage)),
	};
}

function pageOf<T>(rows: T[], input: Record<string, any>): Result {
	const p = paging(input, rows.length);
	return { data: rows.slice((p.page - 1) * p.perPage, p.page * p.perPage), pagination: p };
}

const without = (input: Record<string, any>, ...keys: string[]) =>
	Object.fromEntries(Object.entries(input).filter(([k]) => !keys.includes(k)));

const iso = (v: number | Date | null | undefined) =>
	v === null || v === undefined ? null : new Date(v).toISOString();

// --- Checks --------------------------------------------------------------------------------------

async function needCourse(ctx: OperationContext, courseId: string) {
	const row = await ctx.db.select().from(courses).where(eq(courses.id, courseId)).get();
	if (!row) throw new OperationError(404, "not_found");
	if (!canReachCourse(ctx.user, courseId)) throw new OperationError(403, "not_your_course");
	return row;
}

async function needLesson(ctx: OperationContext, lessonId: string) {
	const row = await ctx.db.select().from(lessons).where(eq(lessons.id, lessonId)).get();
	if (!row) throw new OperationError(404, "not_found");
	if (!canReachCourse(ctx.user, row.courseId)) throw new OperationError(403, "not_your_course");
	return row;
}

/** The admin's share link and invite forms pick from a list; a key can send any ID. */
async function needAnyCourse(ctx: OperationContext, courseId: unknown) {
	if (!courseId) return;
	const row = await ctx.db
		.select({ id: courses.id })
		.from(courses)
		.where(eq(courses.id, String(courseId)))
		.get();
	if (!row) throw new OperationError(404, "course_not_found");
}

const answered = (res: Record<string, any>): Result => ({ data: without(res, "ok") });

// --- Operations ----------------------------------------------------------------------------------

const questionFields: Fields = {
	locale: locale("Language of the text. Default: the course's original language."),
	prompt: needed("The question.", 600),
	options: {
		type: "array",
		description: "The four answers, in order.",
		minItems: 4,
		maxItems: 4,
		items: needed("An answer.", 300),
	},
	correctOption: whole("Which answer is right: 0 for the first, 3 for the last.", 0, 3),
	explanation: text("Why it's right, shown after the exam.", 1000),
	lessonId: { ...id("Lesson to rewatch, in the same course."), nullable: true },
	chapterId: { ...id("Chapter of that lesson."), nullable: true },
};

const shareLinkFields: Fields = {
	name: needed("Name in the admin.", 80),
	slug: needed("Address after the academy's domain, such as webinar-dec.", 80),
	target: choice(["before_call", "course"], "What it opens."),
	courseId: id("The course it opens, when target is course."),
	locale: {
		...locale("Language it opens in. Null: the visitor's."),
		nullable: true,
	},
	requireEmail: flag("Ask visitors for their email first."),
	showTutor: flag("Show the AI tutor on the Before your call page."),
	expiresAt: {
		type: "string",
		description: "When it stops working, as an ISO 8601 date. Null: never.",
		pattern: "^\\d{4}-\\d{2}-\\d{2}([T ][0-9:.]+(Z|[+-]\\d{2}:?\\d{2})?)?$",
		nullable: true,
	},
	enabled: flag("Off: the link stops working."),
};

export const OPERATIONS: Operation[] = [
	{
		name: "get_academy",
		title: "Get the academy",
		description:
			"The academy's name, address, languages and learning paths, and what this API key may do. A good first call.",
		method: "GET",
		path: "/academy",
		access: "read",
		permission: "admin.access",
		input: {},
		async run({ env, db, user }) {
			const [site, paths] = await Promise.all([getSiteInfo(db), listPaths(db, "en")]);
			return {
				data: {
					name: site.academyName,
					url: siteOrigin(env),
					version: APP_VERSION,
					languages: site.locales,
					defaultLanguage: site.defaultLocale,
					learningPaths: paths,
					actingAs: { role: user.role, courseIds: courseScope(user) },
				},
			};
		},
	},

	// Courses
	{
		name: "list_courses",
		title: "List courses",
		description: "Courses with their visibility, number of lessons, length and languages.",
		method: "GET",
		path: "/courses",
		access: "read",
		permission: "courses.edit",
		input: { ...PAGES },
		async run({ db, user }, input) {
			return pageOf(
				inScope(user, await listCourses(db, "en"), (c) => c.id),
				input,
			);
		},
	},
	{
		name: "get_course",
		title: "Get a course",
		description:
			"One course: its texts and translations, and its lessons in the order learners see them.",
		method: "GET",
		path: "/courses/{courseId}",
		access: "read",
		permission: "courses.edit",
		input: { courseId },
		required: ["courseId"],
		async run(ctx, input) {
			await needCourse(ctx, input.courseId);
			const d = (await getCourse(ctx.db, { id: input.courseId }))!;
			return {
				data: {
					id: d.course.id,
					slug: d.course.slug,
					title: d.title,
					label: d.label,
					summary: d.summary,
					description: d.description,
					visibility: d.course.visibility,
					newestFirst: d.course.newestFirst,
					pathId: d.course.pathId,
					originalLocale: d.course.originalLocale,
					translations: d.translations.map((t) => without(t, "courseId")),
					lessons: d.lessons.map((l) => without(l, "posterKey", "uploadId", "position")),
				},
			};
		},
	},
	{
		name: "create_course",
		title: "Create a course",
		description:
			"Makes an empty, hidden course. Use update_course for its description and to show it to learners. Videos are uploaded in the admin.",
		method: "POST",
		path: "/courses",
		access: "write",
		permission: "courses.edit",
		input: {
			title: needed("Title, in the original language.", 120),
			originalLocale: locale("The language its videos are in. Default: en."),
		},
		required: ["title"],
		run: async (ctx, input) => answered(await ctx.admin("POST", "/courses", input)),
	},
	{
		name: "update_course",
		title: "Update a course",
		description:
			"Changes only the fields you send. Texts are in the course's original language; use translate_course for others.",
		method: "PATCH",
		path: "/courses/{courseId}",
		access: "write",
		permission: "courses.edit",
		input: {
			courseId,
			title: needed("Title.", 120),
			label: clearable("Short tag on the course card, such as Start here.", 40),
			summary: clearable("One or two sentences for the course card.", 300),
			description: clearable("Text on the course page.", 4000),
			visibility: choice(
				VISIBILITY,
				"public: listed. link: only with the address. hidden: team only.",
			),
			newestFirst: flag("Show the newest lesson first."),
			pathId: { ...id("Learning path ID, from get_academy."), nullable: true },
			slug: needed("Address of the course page. Old links stop working.", 80),
		},
		required: ["courseId"],
		async run(ctx, input) {
			await needCourse(ctx, input.courseId);
			return answered(
				await ctx.admin("PATCH", `/courses/${input.courseId}`, without(input, "courseId")),
			);
		},
	},
	{
		name: "translate_course",
		title: "Translate a course",
		description:
			"Sets a course's texts in one language. Fields you leave out stay as they are.",
		method: "PUT",
		path: "/courses/{courseId}/translations/{locale}",
		access: "write",
		permission: "languages.edit",
		input: {
			courseId,
			locale: locale("Language of the texts."),
			title: needed("Title.", 120),
			label: clearable("Short tag on the course card.", 40),
			description: clearable("Text on the course page.", 4000),
		},
		required: ["courseId", "locale"],
		async run(ctx, input) {
			await needCourse(ctx, input.courseId);
			const old = await ctx.db
				.select()
				.from(courseTranslations)
				.where(
					and(
						eq(courseTranslations.courseId, input.courseId),
						eq(courseTranslations.locale, input.locale),
					),
				)
				.get();
			const title = input.title ?? old?.title;
			if (!title) throw new OperationError(422, "title_required");
			const row = {
				id: input.courseId,
				title,
				label: input.label === undefined ? old?.label : input.label,
				description: input.description === undefined ? old?.description : input.description,
			};
			return answered(
				await ctx.admin("PUT", "/translations", { locale: input.locale, courses: [row] }),
			);
		},
	},
	{
		name: "reorder_lessons",
		title: "Reorder a course's lessons",
		description: "Sets the order learners see. Send every lesson of the course once.",
		method: "PUT",
		path: "/courses/{courseId}/order",
		access: "write",
		permission: "courses.edit",
		input: {
			courseId,
			lessonIds: {
				type: "array",
				description: "All the course's lesson IDs, first to last.",
				minItems: 1,
				maxItems: 1000,
				items: lessonId,
			},
		},
		required: ["courseId", "lessonIds"],
		async run(ctx, input) {
			if (new Set(input.lessonIds).size !== input.lessonIds.length)
				throw new OperationError(400, "order_mismatch");
			return answered(
				await ctx.admin("POST", `/courses/${input.courseId}/order`, {
					lessonIds: input.lessonIds,
				}),
			);
		},
	},
	{
		name: "delete_course",
		title: "Delete a course",
		description:
			"Deletes a course that has no lessons, with its exam and certificates. This can't be undone.",
		method: "DELETE",
		path: "/courses/{courseId}",
		access: "write",
		permission: "courses.edit",
		destructive: true,
		input: { courseId },
		required: ["courseId"],
		async run(ctx, input) {
			await needCourse(ctx, input.courseId);
			return answered(await ctx.admin("DELETE", `/courses/${input.courseId}`));
		},
	},

	// Lessons
	{
		name: "get_lesson",
		title: "Get a lesson",
		description:
			"One video lesson: status, texts in every language, chapters with start times, and which languages have audio and captions. The transcript is long, so ask for it when you need it.",
		method: "GET",
		path: "/lessons/{lessonId}",
		access: "read",
		permission: "courses.edit",
		input: {
			lessonId,
			transcript: locale("Also return the transcript in this language."),
		},
		required: ["lessonId"],
		async run(ctx, input) {
			const row = await needLesson(ctx, input.lessonId);
			const d = (await getLesson(ctx.db, input.lessonId, row.originalLocale))!;
			return {
				data: {
					id: row.id,
					courseId: row.courseId,
					slug: row.slug,
					status: row.status,
					title: d.title,
					description: d.description,
					originalLocale: row.originalLocale,
					durationSec: row.durationSec,
					publishedAt: iso(row.publishedAt),
					audio: Object.keys(d.audio),
					captions: Object.keys(d.captions),
					translations: d.translations.map((t) => ({
						locale: t.locale,
						title: t.title,
						description: t.description,
						questions: t.questions ?? [],
						hasTranscript: !!t.transcript?.length,
					})),
					chapters: d.chapters.map((ch) => ({
						id: ch.id,
						startSec: ch.startSec,
						titles: ch.titles,
					})),
					...(input.transcript
						? { transcript: d.transcripts[input.transcript] ?? null }
						: {}),
				},
			};
		},
	},
	{
		name: "update_lesson",
		title: "Update a lesson",
		description:
			"Changes a lesson's status, title or description, in its original language. Publishing a lesson for the first time emails learners who opted in to course news, when that email is on.",
		method: "PATCH",
		path: "/lessons/{lessonId}",
		access: "write",
		permission: "courses.edit",
		sendsEmail: true,
		input: {
			lessonId,
			status: choice(
				["draft", "review", "published"],
				"Only published lessons show to learners.",
			),
			title: needed("Title.", 140),
			description: clearable("Text under the video.", 4000),
		},
		required: ["lessonId"],
		async run(ctx, input) {
			await needLesson(ctx, input.lessonId);
			return answered(
				await ctx.admin("PATCH", `/lessons/${input.lessonId}`, without(input, "lessonId")),
			);
		},
	},
	{
		name: "translate_lesson",
		title: "Translate a lesson",
		description:
			"Sets a lesson's title, description and chapter titles in one language. What you leave out stays as it is.",
		method: "PUT",
		path: "/lessons/{lessonId}/translations/{locale}",
		access: "write",
		permission: "languages.edit",
		input: {
			lessonId,
			locale: locale("Language of the texts."),
			title: needed("Title.", 140),
			description: clearable("Text under the video.", 4000),
			chapters: {
				type: "array",
				description: "Chapter titles, by the chapter IDs from get_lesson.",
				maxItems: 200,
				items: {
					type: "object",
					properties: { id: id("Chapter ID."), title: needed("Title.", 120) },
					required: ["id", "title"],
				},
			},
		},
		required: ["lessonId", "locale"],
		async run(ctx, input) {
			await needLesson(ctx, input.lessonId);
			const wanted: string[] = (input.chapters ?? []).map((ch: { id: string }) => ch.id);
			const own = await inChunks(wanted, (chunk) =>
				ctx.db
					.select({ id: chapters.id })
					.from(chapters)
					.where(and(eq(chapters.lessonId, input.lessonId), inArray(chapters.id, chunk)))
					.all(),
			);
			if (own.length !== new Set(wanted).size)
				throw new OperationError(422, "chapter_not_found");
			const body: Record<string, unknown> = {
				locale: input.locale,
				chapters: input.chapters ?? [],
			};
			if (input.title !== undefined || input.description !== undefined) {
				const old = await ctx.db
					.select()
					.from(lessonTranslations)
					.where(
						and(
							eq(lessonTranslations.lessonId, input.lessonId),
							eq(lessonTranslations.locale, input.locale),
						),
					)
					.get();
				const title = input.title ?? old?.title;
				if (!title) throw new OperationError(422, "title_required");
				body.lessons = [
					{
						id: input.lessonId,
						title,
						description:
							input.description === undefined ? old?.description : input.description,
					},
				];
			}
			return answered(await ctx.admin("PUT", "/translations", body));
		},
	},
	{
		name: "delete_lesson",
		title: "Delete a lesson",
		description:
			"Deletes a lesson with its video files, captions and learners' progress in it. This can't be undone. To hide it instead, set its status to draft.",
		method: "DELETE",
		path: "/lessons/{lessonId}",
		access: "write",
		permission: "courses.edit",
		destructive: true,
		input: { lessonId },
		required: ["lessonId"],
		async run(ctx, input) {
			await needLesson(ctx, input.lessonId);
			return answered(await ctx.admin("DELETE", `/lessons/${input.lessonId}`));
		},
	},

	// Exams
	{
		name: "list_exams",
		title: "List exams",
		description:
			"Every course's exam: live, draft or none, questions in the bank, languages, pass rate and certificates issued.",
		method: "GET",
		path: "/exams",
		access: "read",
		permission: "admin.access",
		input: { ...PAGES },
		async run({ db, user }, input) {
			const all = await certificationOverview(db);
			return pageOf(
				inScope(user, all.courses, (c) => c.courseId),
				input,
			);
		},
	},
	{
		name: "get_exam",
		title: "Get a course's exam",
		description:
			"The exam's rules, every question with its right answer in every language, results, and what stops it from going live.",
		method: "GET",
		path: "/courses/{courseId}/exam",
		access: "read",
		permission: "admin.access",
		input: { courseId },
		required: ["courseId"],
		async run(ctx, input) {
			await needCourse(ctx, input.courseId);
			return { data: await courseExamDetail(ctx.db, input.courseId) };
		},
	},
	{
		name: "update_exam",
		title: "Update an exam",
		description:
			"Changes an exam's rules, or turns it on or off. It can go live only when the bank has enough complete questions.",
		method: "PATCH",
		path: "/courses/{courseId}/exam",
		access: "write",
		permission: "certification.edit",
		input: {
			courseId,
			enabled: flag("Whether learners can take it."),
			questionCount: whole("Questions in each attempt.", 1, 100),
			passMark: whole("Right answers needed to pass.", 1, 100),
			maxAttempts: whole("Tries per learner.", 1, 20),
			cooldownHours: whole("Hours between tries.", 0, 720),
			shuffle: flag("Shuffle questions and answers."),
			reviewAfterPass: flag("Show missed questions after passing."),
			answersAfterFail: flag("Show the right answers after failing."),
		},
		required: ["courseId"],
		async run(ctx, input) {
			await needCourse(ctx, input.courseId);
			return answered(
				await ctx.admin(
					"PUT",
					`/courses/${input.courseId}/exam`,
					without(input, "courseId"),
				),
			);
		},
	},
	{
		name: "add_exam_question",
		title: "Add an exam question",
		description:
			"Adds a question with four answers to a course's bank, in one language. Use update_exam_question to add other languages.",
		method: "POST",
		path: "/courses/{courseId}/exam/questions",
		access: "write",
		permission: "certification.edit",
		input: { courseId, ...questionFields },
		required: ["courseId", "prompt", "options", "correctOption"],
		async run(ctx, input) {
			await needCourse(ctx, input.courseId);
			return answered(
				await ctx.admin(
					"POST",
					`/courses/${input.courseId}/exam/questions`,
					without(input, "courseId"),
				),
			);
		},
	},
	{
		name: "update_exam_question",
		title: "Update an exam question",
		description:
			"Changes a question, or adds a language to it. What you leave out stays as it is. The right answer is the same in every language.",
		method: "PATCH",
		path: "/exam-questions/{questionId}",
		access: "write",
		permission: "certification.edit",
		input: { questionId: id("Question ID, from get_exam."), ...questionFields },
		required: ["questionId"],
		async run(ctx, input) {
			const found = await ctx.db
				.select({ q: examQuestions, courseId: exams.courseId })
				.from(examQuestions)
				.innerJoin(exams, eq(exams.id, examQuestions.examId))
				.where(eq(examQuestions.id, input.questionId))
				.get();
			if (!found) throw new OperationError(404, "not_found");
			const course = await needCourse(ctx, found.courseId);
			const body: Record<string, unknown> = without(
				input,
				"questionId",
				"locale",
				"prompt",
				"options",
				"explanation",
			);
			// The admin's form always sends a chapter with its lesson.
			if (body.chapterId !== undefined && body.lessonId === undefined)
				body.lessonId = found.q.lessonId;
			if (["prompt", "options", "explanation"].some((k) => input[k] !== undefined)) {
				const lang = input.locale ?? course.originalLocale;
				const old = await ctx.db
					.select()
					.from(examQuestionTranslations)
					.where(
						and(
							eq(examQuestionTranslations.questionId, input.questionId),
							eq(examQuestionTranslations.locale, lang),
						),
					)
					.get();
				const prompt = input.prompt ?? old?.prompt;
				const options = input.options ?? old?.options;
				if (!prompt || !options) throw new OperationError(422, "question_incomplete");
				Object.assign(body, {
					locale: lang,
					prompt,
					options,
					explanation: input.explanation ?? old?.explanation ?? "",
				});
			}
			return answered(await ctx.admin("PUT", `/exam-questions/${input.questionId}`, body));
		},
	},
	{
		name: "delete_exam_question",
		title: "Delete an exam question",
		description:
			"Deletes a question in every language. A live exam left with too few questions goes back to draft. This can't be undone.",
		method: "DELETE",
		path: "/exam-questions/{questionId}",
		access: "write",
		permission: "certification.edit",
		destructive: true,
		input: { questionId: id("Question ID, from get_exam.") },
		required: ["questionId"],
		run: async (ctx, input) =>
			answered(await ctx.admin("DELETE", `/exam-questions/${input.questionId}`)),
	},

	// Certificates
	{
		name: "list_certificates",
		title: "List certificates",
		description:
			"Issued certificates, newest first, with the learner, score and whether each is valid, expired or revoked.",
		method: "GET",
		path: "/certificates",
		access: "read",
		permission: "learners.view",
		input: {
			search: text("Part of a name, email or credential ID.", 100),
			courseId: id("Only this course."),
			...PAGES,
		},
		async run({ db, user }, input) {
			const course = input.courseId ?? null;
			const q = (input.search ?? "").trim();
			const scope = courseScope(user);
			const p = paging(input, await issuedCount(db, course, q, scope));
			const rows = await issuedRows(db, course, q, {
				scope,
				limit: p.perPage,
				offset: (p.page - 1) * p.perPage,
			});
			return {
				data: rows.map((r) => ({
					...r,
					status: certificateStatus(r),
					issuedAt: iso(r.issuedAt),
					expiresAt: iso(r.expiresAt),
					revokedAt: iso(r.revokedAt),
				})),
				pagination: p,
			};
		},
	},
	{
		name: "revoke_certificate",
		title: "Revoke a certificate",
		description:
			"Marks a certificate as revoked: its public page says so, and the learner is emailed when that email is on. restore_certificate undoes it.",
		method: "POST",
		path: "/certificates/{certificateId}/revoke",
		access: "write",
		permission: "certificates.revoke",
		destructive: true,
		sendsEmail: true,
		input: {
			certificateId: id("Credential ID, such as YGA-7K3M-92QD."),
			reason: text("Why.", 300),
		},
		required: ["certificateId"],
		async run(ctx, input) {
			const cert = await ctx.db
				.select({ id: certificates.id })
				.from(certificates)
				.where(eq(certificates.id, input.certificateId))
				.get();
			if (!cert) throw new OperationError(404, "not_found");
			return answered(
				await ctx.admin("POST", `/certificates/${cert.id}/revoke`, {
					reason: input.reason ?? "",
				}),
			);
		},
	},
	{
		name: "restore_certificate",
		title: "Restore a certificate",
		description: "Makes a revoked certificate valid again.",
		method: "POST",
		path: "/certificates/{certificateId}/restore",
		access: "write",
		permission: "certificates.revoke",
		input: { certificateId: id("Credential ID, such as YGA-7K3M-92QD.") },
		required: ["certificateId"],
		run: async (ctx, input) =>
			answered(await ctx.admin("POST", `/certificates/${input.certificateId}/restore`)),
	},

	// Learners
	{
		name: "list_learners",
		title: "List learners",
		description:
			"Learners, most recently active first, with the course they're on and how far they are. There is no separate enrolment: watching a course's first lesson starts it.",
		method: "GET",
		path: "/learners",
		access: "read",
		permission: "learners.view",
		input: {
			search: text("Part of a name or email.", 100),
			source: choice(["website", "call", "invite", "link"], "How they arrived."),
			language: locale("The language they watch in."),
			...PAGES,
		},
		async run({ db }, input) {
			const res = await learnerList(db, {
				q: input.search,
				source: input.source,
				lang: input.language,
				page: input.page,
				perPage: input.perPage ?? 25,
			});
			return {
				data: res.rows.map((r) => ({ ...r, lastActive: iso(r.lastActive) })),
				pagination: paging(input, res.matching),
			};
		},
	},
	{
		name: "get_learner",
		title: "Get a learner",
		description:
			"One learner: progress in each course, certificates, latest questions to the tutor, and their booked call.",
		method: "GET",
		path: "/learners/{learnerId}",
		access: "read",
		permission: "learners.view",
		input: { learnerId: id("Learner ID, from list_learners.") },
		required: ["learnerId"],
		async run({ env, db }, input) {
			const d = await learnerDetail(env, db, input.learnerId);
			if (!d) throw new OperationError(404, "not_found");
			return {
				data: {
					...without(d, "defaultLocale"),
					createdAt: iso(d.createdAt),
					lastActive: iso(d.lastActive),
					courses: d.courses.map((c) => ({ ...c, lastAt: iso(c.lastAt) })),
					// Their personal link and the meeting's links open without signing in.
					booking: d.booking
						? {
								meetingAt: iso(d.booking.meetingAt),
								title: d.booking.meeting?.title ?? null,
								opened: !!d.booking.openedAt,
								cancelled: !!d.booking.cancelledAt,
							}
						: null,
				},
			};
		},
	},
	{
		name: "invite_learners",
		title: "Invite learners",
		description:
			"Adds people as learners and emails each an invite, to a course or the home page. Inviting someone again emails them again.",
		method: "POST",
		path: "/learners/invite",
		access: "write",
		// The roles that may invite in the admin: Owner, Admin and Editor.
		permission: "courses.edit",
		sendsEmail: true,
		hourlyLimit: 20,
		input: {
			emails: {
				type: "array",
				description: "Up to 100 email addresses.",
				minItems: 1,
				maxItems: 100,
				items: needed("An email address.", 254),
			},
			courseId: id("Course the invite links to."),
		},
		required: ["emails"],
		async run(ctx, input) {
			await needAnyCourse(ctx, input.courseId);
			return answered(
				await ctx.admin("POST", "/learners/invite", {
					emails: input.emails.join("\n"),
					courseId: input.courseId,
				}),
			);
		},
	},

	// Growth
	{
		name: "get_analytics",
		title: "Get analytics",
		description:
			"The Overview's numbers for the last 7, 30 or 90 days: active learners, videos watched per day, course completion, languages, booked calls and top questions to the tutor.",
		method: "GET",
		path: "/analytics",
		access: "read",
		permission: "reports.view",
		input: {
			days: {
				type: "integer",
				enum: [7, 30, 90],
				description: "Period in days.",
				default: 30,
			},
		},
		run: async ({ db }, input) => ({ data: await overview(db, input.days ?? 30) }),
	},
	{
		name: "list_audiences",
		title: "List audiences",
		description:
			"Rule-based learner lists, with their rules, how many people match and how many can be emailed.",
		method: "GET",
		path: "/audiences",
		access: "read",
		permission: "audiences.manage",
		input: { ...PAGES },
		async run({ db }, input) {
			const facts = await learnerFacts(db);
			const rows = await db.select().from(audiences).orderBy(audiences.createdAt).all();
			const page = pageOf(rows, input);
			const data = [];
			for (const a of page.data as typeof rows) {
				const { people, emailable } = await members(db, a, facts);
				data.push({
					id: a.id,
					name: a.name,
					description: a.description,
					rules: rulesOf(a),
					// Its address and signing secret stay in the admin.
					destination: a.destination,
					enabled: a.enabled,
					people: people.length,
					emailable: emailable.length,
					lastSentAt: iso(a.lastSentAt),
				});
			}
			return { data, pagination: page.pagination };
		},
	},
	{
		name: "list_share_links",
		title: "List share links",
		description: "Short links to a course or the Before your call page, with their visits.",
		method: "GET",
		path: "/share-links",
		access: "read",
		permission: "share.manage",
		input: { ...PAGES },
		async run({ env, db }, input) {
			const rows = await shareLinkList(env, db);
			return pageOf(
				rows.map((l) => ({ ...l, expiresAt: iso(l.expiresAt) })),
				input,
			);
		},
	},
	{
		name: "create_share_link",
		title: "Create a share link",
		description: "Makes a short link on the academy's domain.",
		method: "POST",
		path: "/share-links",
		access: "write",
		permission: "share.manage",
		input: shareLinkFields,
		required: ["name", "target"],
		async run(ctx, input) {
			await needAnyCourse(ctx, input.courseId);
			return answered(await ctx.admin("POST", "/share-links", input));
		},
	},
	{
		name: "update_share_link",
		title: "Update a share link",
		description: "Changes only the fields you send. A new slug stops the old address.",
		method: "PATCH",
		path: "/share-links/{linkId}",
		access: "write",
		permission: "share.manage",
		input: { linkId: id("Share link ID, from list_share_links."), ...shareLinkFields },
		required: ["linkId"],
		async run(ctx, input) {
			await needAnyCourse(ctx, input.courseId);
			return answered(
				await ctx.admin("PUT", `/share-links/${input.linkId}`, without(input, "linkId")),
			);
		},
	},
	{
		name: "delete_share_link",
		title: "Delete a share link",
		description: "Deletes a share link and its visit count. This can't be undone.",
		method: "DELETE",
		path: "/share-links/{linkId}",
		access: "write",
		permission: "share.manage",
		destructive: true,
		input: { linkId: id("Share link ID, from list_share_links.") },
		required: ["linkId"],
		async run(ctx, input) {
			const row = await ctx.db
				.select({ id: shareLinks.id })
				.from(shareLinks)
				.where(eq(shareLinks.id, input.linkId))
				.get();
			if (!row) throw new OperationError(404, "not_found");
			return answered(await ctx.admin("DELETE", `/share-links/${row.id}`));
		},
	},

	// Settings
	{
		name: "get_settings",
		title: "Get general settings",
		description:
			"The academy's name, contact email, time zone, who can watch, and team notices.",
		method: "GET",
		path: "/settings",
		access: "read",
		permission: "settings.edit",
		input: {},
		async run({ db }) {
			const s = await getSettings(db, ["academy", "access.mode", "notifications"]);
			return {
				data: {
					...s.academy,
					accessMode: s["access.mode"],
					notifications: s.notifications,
				},
			};
		},
	},
	{
		name: "update_settings",
		title: "Update general settings",
		description:
			"Changes only the fields you send. They apply to the whole academy at once, and accessMode decides who can watch lessons.",
		method: "PATCH",
		path: "/settings",
		access: "write",
		permission: "settings.edit",
		destructive: true,
		input: {
			name: needed("The academy's name.", 80),
			contactEmail: text("Where team notices go. Empty: nowhere.", 254),
			timeZone: needed("IANA time zone, such as Europe/Madrid.", 64),
			accessMode: choice(
				["public", "email", "invite"],
				"public: everyone. email: after signing in. invite: only people you added.",
			),
			notifications: {
				type: "object",
				description: "Emails to the team.",
				properties: {
					upload: flag("A folder is ready for review."),
					missing: flag("A folder is missing a file."),
					handoff: flag("A learner asks for a person."),
					weekly: flag("The weekly summary."),
				},
			},
		},
		run: async (ctx, input) => answered(await ctx.admin("PUT", "/settings/general", input)),
	},
	{
		name: "list_emails",
		title: "List emails",
		description:
			"Every email the academy sends: the event behind it, whether it's on, and whether its template was edited.",
		method: "GET",
		path: "/emails",
		access: "read",
		permission: "emails.edit",
		input: {},
		async run({ db }) {
			const [on, edited] = await Promise.all([emailSwitches(db), editedEmails(db)]);
			return {
				data: (EMAILS as readonly EmailDef[]).map((e) => ({
					kind: e.id,
					name: e.name,
					event: e.event,
					group: e.group,
					enabled: on[e.id as EmailKind],
					alwaysOn: !!e.locked,
					edited: edited.has(e.id),
				})),
			};
		},
	},
	{
		name: "set_email_enabled",
		title: "Turn an email on or off",
		description: "Sign-in codes, test codes and team invites are always on.",
		method: "PATCH",
		path: "/emails/{kind}",
		access: "write",
		permission: "emails.edit",
		input: {
			kind: choice(
				EMAILS.map((e) => e.id),
				"Which email, from list_emails.",
			),
			enabled: flag("Whether it's sent."),
		},
		required: ["kind", "enabled"],
		run: async (ctx, input) =>
			answered(
				await ctx.admin("PUT", `/emails/${input.kind}/switch`, { enabled: input.enabled }),
			),
	},
];

export const OPERATION_BY_NAME = new Map(OPERATIONS.map((o) => [o.name, o]));

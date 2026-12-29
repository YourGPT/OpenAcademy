/** Regression tests for GitHub issues #29 to #33. */
import { env } from "cloudflare:workers";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { courseNotHere } from "../app/lib/moved-course";
import {
	courses,
	courseTranslations,
	emailSends,
	events,
	examAttempts,
	examQuestions,
	examQuestionTranslations,
	exams,
	lessons,
	lessonTranslations,
	progress,
	shareLinks,
	uploads,
	users,
} from "../db/schema";
import type { Locale } from "../locales";
import { getDb } from "../server/db";
import { CODE_MAX_ATTEMPTS } from "../server/lib/codes";
import { plainName } from "../server/lib/names";
import { defaultTheme, themeFile } from "../server/lib/theme";
import { cleanName } from "../server/services/certificates";
import { examState, startAttempt } from "../server/services/exams";
import { readTheme } from "../server/services/theme";
import { cleanUploads, unpublishedUploads } from "../server/services/upload-cleanup";
import { patchManifest, recentUploads, startUpload } from "../server/services/uploads";
import { call, json, lastCode, ORIGIN, signIn } from "./helpers";
import { member } from "./key-helpers";

const db = getDb(env.DB);
let admin = "";

beforeAll(async () => {
	admin = (await member("admin", "i29-admin@academy.test")).cookie;
});

const idOf = async (email: string) =>
	(await db.select({ id: users.id }).from(users).where(eq(users.email, email)).get())!.id;

async function makeCourse(slug: string) {
	const id = crypto.randomUUID();
	await db.insert(courses).values({ id, slug, visibility: "public" });
	await db.insert(courseTranslations).values({ courseId: id, locale: "en", title: slug });
	return id;
}

async function makeLesson(
	courseId: string,
	slug: string,
	values: Partial<typeof lessons.$inferInsert> = {},
) {
	const id = crypto.randomUUID();
	await db
		.insert(lessons)
		.values({ id, courseId, slug, status: "published", durationSec: 120, ...values });
	await db.insert(lessonTranslations).values({ lessonId: id, locale: "en", title: slug });
	return id;
}

/** A live exam. The first answer is always the right one. */
async function makeExam(
	courseId: string,
	questions: number,
	rules: Partial<typeof exams.$inferInsert> = {},
) {
	const id = crypto.randomUUID();
	await db.insert(exams).values({
		id,
		courseId,
		enabled: true,
		questionCount: 1,
		passMark: 1,
		maxAttempts: 3,
		cooldownHours: 0,
		shuffle: false,
		...rules,
	});
	for (let position = 0; position < questions; position++) {
		const questionId = crypto.randomUUID();
		await db
			.insert(examQuestions)
			.values({ id: questionId, examId: id, position, correctOption: 0 });
		await db.insert(examQuestionTranslations).values({
			questionId,
			locale: "en",
			prompt: `Question ${position + 1}?`,
			options: ["Right", "Wrong", "Worse", "Worst"],
		});
	}
	return id;
}

/** A learner who has watched the whole course. */
async function ready(email: string, courseId: string) {
	const cookie = await signIn(email);
	const userId = await idOf(email);
	await db.update(users).set({ name: "Ana" }).where(eq(users.id, userId));
	const all = await db.select().from(lessons).where(eq(lessons.courseId, courseId)).all();
	await db
		.insert(progress)
		.values(all.map((l) => ({ userId, lessonId: l.id, completedAt: new Date() })));
	return { cookie, userId };
}

describe("#29: the exam's attempt limit", () => {
	const slug = "limit-course";
	let courseId = "";
	let examId = "";
	const start = (cookie: string) => call(`/courses/${slug}/exam/start`, { cookie, body: {} });
	const submit = (cookie: string, id: string) =>
		call(`/exam-attempts/${id}/submit`, { cookie, body: {} });
	const attemptsOf = (userId: string) =>
		db
			.select()
			.from(examAttempts)
			.where(and(eq(examAttempts.examId, examId), eq(examAttempts.userId, userId)))
			.all();

	beforeAll(async () => {
		courseId = await makeCourse(slug);
		await makeLesson(courseId, "one");
		examId = await makeExam(courseId, 4);
	});

	/**
	 * Starts sent at the same moment: all have passed the check before the first one is saved.
	 * Sent to the API here, they'd take turns, because a local database answers at once.
	 */
	async function burst(userId: string, size: number) {
		const exam = (await db.select().from(exams).where(eq(exams.id, examId)).get())!;
		const state = await examState(db, courseId, userId);
		if (state.status !== "ready") return [];
		const started = await Promise.all(
			Array.from({ length: size }, () =>
				startAttempt(db, exam, userId, "en", state.attemptsUsed),
			),
		);
		return [...new Set(started)];
	}

	it("many starts at once make one attempt", async () => {
		const { cookie, userId } = await ready("i29-burst@academy.test", courseId);
		const [attemptId, ...others] = await burst(userId, 20);
		expect(others).toEqual([]);
		expect((await attemptsOf(userId)).map((a) => a.id)).toEqual([attemptId]);
		// Through the API too, which goes on with the open one.
		const more = await Promise.all(Array.from({ length: 5 }, () => start(cookie)));
		for (const res of more) expect(await json(res)).toEqual({ ok: true, attemptId });
	});

	it("a start that was checked before an attempt was handed in makes none", async () => {
		const { cookie, userId } = await ready("i29-stale@academy.test", courseId);
		const exam = (await db.select().from(exams).where(eq(exams.id, examId)).get())!;
		const before = await examState(db, courseId, userId);
		const { attemptId } = await json(await start(cookie));
		expect((await submit(cookie, attemptId)).status).toBe(200);
		expect(await startAttempt(db, exam, userId, "en", before.attemptsUsed)).toBeNull();
		expect(await attemptsOf(userId)).toHaveLength(1);
	});

	it("never counts more attempts than the limit, however they're sent", async () => {
		const { cookie, userId } = await ready("i29-limit@academy.test", courseId);
		for (let round = 0; round < 6; round++) {
			const ids = (await burst(userId, 8)) as string[];
			// Each one twice, all at once.
			await Promise.all([...ids, ...ids].map((id) => submit(cookie, id)));
		}
		const mine = await attemptsOf(userId);
		expect(mine).toHaveLength(3);
		expect(mine.every((a) => a.submittedAt)).toBe(true);
		const refused = await start(cookie);
		expect(refused.status).toBe(409);
		expect((await json(refused)).error).toBe("out-of-tries");
	});

	it("two submits at once count once, and both get the result", async () => {
		const { cookie, userId } = await ready("i29-twice@academy.test", courseId);
		const { attemptId } = await json(await start(cookie));
		const [attempt] = await attemptsOf(userId);
		await call(`/exam-attempts/${attemptId}/answer`, {
			method: "PUT",
			cookie,
			body: { questionId: attempt.questionIds[0], answer: 0 },
		});
		const both = await Promise.all([submit(cookie, attemptId), submit(cookie, attemptId)]);
		const results = await Promise.all(both.map((r) => json(r)));
		expect(results.map((r) => r.result.passed)).toEqual([true, true]);
		expect(results[0].result.certificateId).toBeTruthy();
		expect(results[1].result.certificateId).toBe(results[0].result.certificateId);
		const passes = await env.DB.prepare(
			"SELECT count(*) AS n FROM events WHERE type = 'exam_passed' AND user_id = ?",
		)
			.bind(userId)
			.first<{ n: number }>();
		expect(passes?.n).toBe(1);
	});

	it("refuses a submit past the limit, and says so instead of 'in progress'", async () => {
		const { cookie } = await ready("i29-lowered@academy.test", courseId);
		const first = await json(await start(cookie));
		await submit(cookie, first.attemptId);
		const second = await json(await start(cookie));
		await db.update(exams).set({ maxAttempts: 1 }).where(eq(exams.id, examId));
		try {
			const late = await submit(cookie, second.attemptId);
			expect(late.status).toBe(409);
			expect((await json(late)).error).toBe("out-of-tries");
			const { state } = await json(await call(`/courses/${slug}/exam`, { cookie }));
			expect(state).toMatchObject({ status: "out-of-tries", inProgressId: null });
		} finally {
			await db.update(exams).set({ maxAttempts: 3 }).where(eq(exams.id, examId));
		}
		expect((await submit(cookie, second.attemptId)).status).toBe(200);
	});

	it("the migration keeps the newest of several open attempts, and every submitted one", async () => {
		const migration = env.TEST_MIGRATIONS.find((m) => m.name.includes("one_open_attempt"))!;
		await env.DB.prepare("DROP INDEX exam_attempts_open_unique").run();
		const people = await Promise.all(
			["i29-old-a@academy.test", "i29-old-b@academy.test"].map((email) =>
				ready(email, courseId),
			),
		);
		const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute));
		const add = (userId: string, startedAt: Date, submittedAt: Date | null = null) =>
			db
				.insert(examAttempts)
				.values({ examId, userId, locale: "en", questionIds: [], startedAt, submittedAt })
				.returning()
				.then(([row]) => row.id);
		const [a, b] = people.map((p) => p.userId);
		const submitted = [await add(a, at(1), at(2)), await add(a, at(3), at(4))];
		await add(a, at(5));
		// Started in the same millisecond, as a burst does.
		await add(a, at(6));
		const newest = await add(a, at(6));
		const only = await add(b, at(1));

		for (const query of migration.queries) await env.DB.prepare(query).run();

		const open = await db
			.select({ id: examAttempts.id })
			.from(examAttempts)
			.where(and(eq(examAttempts.userId, a), isNull(examAttempts.submittedAt)))
			.all();
		expect(open).toEqual([{ id: newest }]);
		const done = await db
			.select({ id: examAttempts.id })
			.from(examAttempts)
			.where(and(eq(examAttempts.userId, a), isNotNull(examAttempts.submittedAt)))
			.all();
		expect(done.map((d) => d.id).sort()).toEqual([...submitted].sort());
		expect((await attemptsOf(b)).map((x) => x.id)).toEqual([only]);
		await expect(add(b, at(9))).rejects.toThrow();
	});
});

describe("#31: uploads nobody published", () => {
	const DAY = 86_400_000;
	let courseId = "";
	beforeAll(async () => {
		courseId = await makeCourse("cleanup-course");
	});

	async function makeUpload(
		status: "uploading" | "failed" | "ready" | "published",
		days: number,
		values: Partial<typeof uploads.$inferInsert> = {},
	) {
		const id = crypto.randomUUID();
		const at = new Date(Date.now() - days * DAY);
		await db.insert(uploads).values({
			id,
			courseId,
			status,
			folder: status,
			createdAt: at,
			updatedAt: at,
			...values,
		});
		await env.FILES.put(`uploads/${id}/talk.mp4`, "video");
		return id;
	}
	const left = async (id: string) => ({
		row: Boolean(await db.select().from(uploads).where(eq(uploads.id, id)).get()),
		file: Boolean(await env.FILES.head(`uploads/${id}/talk.mp4`)),
	});
	const gone = { row: false, file: false };
	const kept = { row: true, file: true };

	it("the hourly job deletes old ones with their files, and nothing a lesson plays", async () => {
		const stopped = await makeUpload("uploading", 8);
		const failed = await makeUpload("failed", 8);
		const running = await makeUpload("uploading", 6);
		const waiting = await makeUpload("ready", 29);
		const forgotten = await makeUpload("ready", 31);
		const replaced = await makeUpload("published", 8);
		const played = await makeUpload("published", 400);
		await makeLesson(courseId, "played", { uploadId: played });
		// Older lessons only have the file's address.
		const unlinked = await makeUpload("published", 400);
		await makeLesson(courseId, "unlinked", { videoKey: `uploads/${unlinked}/talk.mp4` });

		await cleanUploads(env, db);

		for (const id of [stopped, failed, forgotten, replaced])
			expect(await left(id)).toEqual(gone);
		for (const id of [running, waiting, played, unlinked]) expect(await left(id)).toEqual(kept);
	});

	it("working on an upload keeps it", async () => {
		const id = await makeUpload("ready", 31, { manifest: { files: [], captions: {} } });
		await patchManifest(db, id, { "$.noSpeech": true });
		await cleanUploads(env, db);
		expect(await left(id)).toEqual(kept);
	});

	it("what's left of a deleted lesson isn't listed, and can be deleted", async () => {
		const id = await makeUpload("published", 0);
		const lessonId = await makeLesson(courseId, "to-delete", { uploadId: id });
		await db.update(uploads).set({ lessonId }).where(eq(uploads.id, id));
		const listed = async () => (await recentUploads(db, null)).some((u) => u.id === id);
		expect(await listed()).toBe(true);
		const remove = () => call(`/admin/uploads/${id}`, { method: "DELETE", cookie: admin });
		expect((await remove()).status).toBe(409);
		await call(`/admin/lessons/${lessonId}`, { method: "DELETE", cookie: admin });
		expect(await listed()).toBe(false);
		expect((await remove()).status).toBe(200);
		expect((await left(id)).row).toBe(false);
	});

	it("a course lists its own that wait to be published, with the video they replace (#32)", async () => {
		const mine = await makeCourse("waiting-course");
		const lessonId = await makeLesson(mine, "old-video");
		const start = (replaceLessonId: string) =>
			startUpload(env, db, {
				courseId: mine,
				files: [{ path: "talk.mp4", size: 5 }],
				userId: null as never,
				replaceLessonId,
			});
		const ids: string[] = [];
		// The second one names a lesson that isn't in this course.
		for (const target of [lessonId, "someone-elses"]) {
			const started = await start(target);
			if (!started.ok) throw new Error(started.error);
			ids.push(started.uploadId);
		}
		expect(await unpublishedUploads(db, mine)).toEqual([]);
		await db.update(uploads).set({ status: "ready" }).where(inArray(uploads.id, ids));
		const list = await unpublishedUploads(db, mine);
		expect(Object.fromEntries(list.map((u) => [u.id, u.replaces]))).toEqual({
			[ids[0]]: lessonId,
			[ids[1]]: null,
		});
	});

	it("refuses files and folders over the limit, also when they turn out larger", async () => {
		const GB = 1000 ** 3;
		const send = (files: { path: string; size: number }[]) =>
			call("/admin/uploads", { cookie: admin, body: { courseId, files } });
		const large = await send([{ path: "talk.mp4", size: 1000 * GB }]);
		expect(large.status).toBe(422);
		const codes = (await json(large)).manifest.problems.map((p: { code: string }) => p.code);
		expect(codes).toEqual(expect.arrayContaining(["file_too_large", "folder_too_large"]));
		const many = await send([
			{ path: "talk.mp4", size: 25 * GB },
			{ path: "captions/en.vtt", size: 100 },
			{ path: "audio/es.m4a", size: 20 * GB },
		]);
		expect(many.status).toBe(422);

		const started = await json(await send([{ path: "talk.mp4", size: 5 }]));
		const key = `uploads/${started.uploadId}/talk.mp4`;
		await env.FILES.put(key, "more than five bytes");
		const done = await call(`/admin/uploads/${started.uploadId}/complete`, {
			cookie: admin,
			body: { durationSec: 10 },
		});
		expect(done.status).toBe(422);
		expect(await json(done)).toMatchObject({ error: "files_too_large", files: ["talk.mp4"] });
		expect(await env.FILES.head(key)).toBeNull();
	});

	it("one more file for a video has the same limit", async () => {
		const id = await makeUpload("ready", 0, {
			manifest: { files: [], captions: {}, audio: {}, chapters: [], poster: null },
		});
		const add = (size: number) =>
			call(`/admin/uploads/${id}/files`, {
				cookie: admin,
				body: { kind: "poster", name: "cover.png", size },
			});
		expect((await json(await add(31 * 1000 ** 3))).error).toBe("too_large");
		const { target } = await json(await add(4));
		await env.FILES.put(target.key, "more than four bytes");
		const done = await call(`/admin/uploads/${id}/files/done`, {
			cookie: admin,
			body: { path: target.path },
		});
		expect((await json(done)).error).toBe("too_large");
		expect(await env.FILES.head(target.key)).toBeNull();
	});

	it("refuses a chapter that starts when the video has ended", async () => {
		const id = await makeUpload("ready", 0, {
			durationSec: 6,
			manifest: {
				video: "talk.mp4",
				files: [{ path: "talk.mp4", size: 5 }],
				captions: {},
				audio: {},
				chapters: [],
				problems: [],
			},
		});
		const publish = (startSec: number) =>
			call(`/admin/uploads/${id}/publish`, {
				cookie: admin,
				body: {
					title: "Short",
					courseId,
					status: "draft",
					noSpeech: true,
					chapters: [{ startSec, titles: { en: "One" } }],
				},
			});
		for (const late of [6, 99_999]) {
			const res = await publish(late);
			expect(res.status).toBe(400);
			expect((await json(res)).error).toBe("chapter_after_end");
		}
		expect((await publish(5)).status).toBe(200);
	});
});

describe("#31: appearance, exam rules, names, data export and API errors", () => {
	it("doesn't take something else for a theme", async () => {
		const put = (theme: unknown) =>
			call("/admin/appearance", { method: "PUT", cookie: admin, body: { theme } });
		const mine = { ...defaultTheme(), css: ".mine { color: red }" };
		expect((await put(mine)).status).toBe(200);
		const css = async () => (await readTheme(db)).css;
		expect(await css()).toBe(mine.css);
		for (const wrong of [themeFile(mine), { nope: 1 }, [mine], "classic"]) {
			const res = await put(wrong);
			expect(res.status).toBe(422);
			expect((await json(res)).error).toBe("not_a_theme");
		}
		const imported = await call("/admin/appearance/import", {
			cookie: admin,
			body: { ...themeFile(mine), theme: themeFile(mine) },
		});
		expect(imported.status).toBe(422);
		expect(await css()).toBe(mine.css);
	});

	it("keeps a live exam's rules within its bank", async () => {
		const courseId = await makeCourse("rules-course");
		await makeExam(courseId, 2);
		const put = (body: Record<string, unknown>) =>
			call(`/admin/courses/${courseId}/exam`, { method: "PUT", cookie: admin, body });
		const refused = await put({ questionCount: 5 });
		expect(refused.status).toBe(422);
		expect(await json(refused)).toMatchObject({
			error: "cannot_enable",
			message: expect.stringContaining("at least 5 questions"),
		});
		expect((await put({ questionCount: 2 })).status).toBe(200);
		// Off, it's a draft: the rules can come before the questions.
		expect((await put({ questionCount: 5, enabled: false })).status).toBe(200);
		expect((await put({ cooldownHours: 1 })).status).toBe(200);
		expect((await put({ enabled: true })).status).toBe(422);
	});

	it("saves names without hidden characters, and keeps the joiners languages need", async () => {
		expect(plainName("Alex\u202eeoD")).toBe("AlexeoD");
		expect(plainName(" \u2066Ada\u2069\n Love\u200blace\u0007 ")).toBe("Ada Lovelace");
		expect(plainName("क्\u200dष")).toBe("क्\u200dष");
		expect(plainName("علی\u200cرضا")).toBe("علی\u200cرضا");
		expect(plainName("\u200d\u200c")).toBe("");
		expect(cleanName("\u202e\u202eA")).toBeNull();

		const cookie = await signIn("i31-name@academy.test");
		const res = await call("/me", {
			method: "PATCH",
			cookie,
			body: { name: "Alex\u202eeoD" },
		});
		expect((await json(res)).user.name).toBe("AlexeoD");
	});

	it("exports everything about the learner, and nothing about others", async () => {
		const courseId = await makeCourse("export-course");
		const lessonId = await makeLesson(courseId, "export-lesson");
		await makeExam(courseId, 1);
		const { cookie, userId } = await ready("i31-export@academy.test", courseId);
		const other = await ready("i31-other@academy.test", courseId);
		for (const who of [cookie, other.cookie]) {
			const { attemptId } = await json(
				await call("/courses/export-course/exam/start", { cookie: who, body: {} }),
			);
			await call(`/exam-attempts/${attemptId}/submit`, { cookie: who, body: {} });
		}
		await db.insert(events).values({ type: "test_event", userId, lessonId });
		await db.insert(emailSends).values({
			kind: "welcome",
			dedupeKey: "i31-export",
			email: "i31-export@academy.test",
			status: "sent",
		});
		await db.insert(shareLinks).values({
			slug: "i31-call",
			kind: "personal",
			userId,
			recipientName: "Ana",
			meeting: { title: "Demo", hostEmail: "host@academy.test" } as never,
		});
		const res = await call("/me/export", { cookie });
		expect(res.status).toBe(200);
		const text = await res.text();
		const data = JSON.parse(text);
		expect(data.examAttempts).toEqual([
			expect.objectContaining({ course: "export-course", score: 0, total: 1, passed: false }),
		]);
		expect(data.activity).toContainEqual(
			expect.objectContaining({
				type: "test_event",
				course: "export-course",
				lesson: "export-lesson",
			}),
		);
		expect(data.emails).toContainEqual(
			expect.objectContaining({ kind: "welcome", status: "sent" }),
		);
		expect(data.bookedCalls).toEqual([
			expect.objectContaining({ name: "Ana", meeting: { title: "Demo" } }),
		]);
		expect(text).not.toContain("i31-other@academy.test");
		expect(text).not.toContain("host@academy.test");
	});

	it("answers unknown API addresses with JSON", async () => {
		for (const [method, path] of [
			["GET", "/nope"],
			["POST", "/nope"],
			["PATCH", "/me/"],
			["GET", "/admin/nope"],
			["GET", ""],
		]) {
			const res = await call(path, { method, cookie: admin });
			expect([path, res.status]).toEqual([path, 404]);
			expect(await json(res)).toMatchObject({ ok: false, error: "not_found" });
		}
	});
});

describe("#32: sign-in codes and course addresses", () => {
	const ask = (email: string) => call("/auth/code", { body: { email } });

	it("sends a new code when the last one was used, and else says whether it still works", async () => {
		const email = "i32-again@academy.test";
		await signIn(email);
		expect((await ask(email)).status).toBe(200);
		const waiting = await ask(email);
		expect(waiting.status).toBe(429);
		expect(await json(waiting)).toMatchObject({ error: "cooldown", usable: true });
		const right = await lastCode(email);
		const wrong = right === "111111" ? "222222" : "111111";
		for (let i = 0; i < CODE_MAX_ATTEMPTS; i++)
			await call("/auth/verify", { body: { email, code: wrong } });
		const spent = await ask(email);
		expect(spent.status).toBe(429);
		expect(await json(spent)).toMatchObject({ error: "cooldown", usable: false });
	});

	const create = async (title: string) => {
		const res = await call("/admin/courses", { cookie: admin, body: { title } });
		expect(res.status).toBe(200);
		const { id } = await json(res);
		return (await db.select().from(courses).where(eq(courses.id, id)).get())!;
	};
	const patch = (id: string, body: Record<string, unknown>) =>
		call(`/admin/courses/${id}`, { method: "PATCH", cookie: admin, body });
	/** Where the course page sends a visitor: its status, and the address when it's a redirect. */
	const visit = async (slug: string, locale: Locale = "en", rest = "") => {
		const site = { defaultLocale: "en" as const } as never;
		const thrown = await courseNotHere(
			{ db, site },
			new Request(`${ORIGIN}/courses/${slug}?from=mail`),
			slug,
			locale,
			rest,
		);
		return thrown instanceof Response
			? { status: thrown.status, to: thrown.headers.get("location") }
			: { status: thrown.init?.status };
	};

	it("a title without a letter from a to z gets the address 'course'", async () => {
		const slugs = [];
		for (const title of ["हिंदी में ऑटोमेशन", "שיעור", "!!!"])
			slugs.push((await create(title)).slug);
		expect(slugs).toEqual(["course", "course-2", "course-3"]);
	});

	it("an address can change, and the old one opens the course", async () => {
		const course = await create("First name");
		await patch(course.id, { visibility: "public" });
		const saved = await patch(course.id, { slug: "Second Name" });
		expect(await json(saved)).toEqual({ ok: true, slug: "second-name" });
		expect(await visit("first-name")).toEqual({
			status: 302,
			to: "/courses/second-name?from=mail",
		});
		expect(await visit("first-name", "es", "/exam")).toEqual({
			status: 302,
			to: "/es/courses/second-name/exam?from=mail",
		});
		// Changed again, both old ones go to the last.
		await patch(course.id, { slug: "third-name" });
		for (const old of ["first-name", "second-name"])
			expect((await visit(old)).to).toBe("/courses/third-name?from=mail");
		// Back to the first: no loop.
		await patch(course.id, { slug: "first-name" });
		expect(await visit("first-name")).toEqual({ status: 404 });
		expect((await visit("third-name")).to).toBe("/courses/first-name?from=mail");
		// A new course can take an old address.
		const next = await create("Third name");
		expect(next.slug).toBe("third-name");
		expect(await visit("third-name")).toEqual({ status: 404 });
	});

	it("doesn't give away a hidden course, or take an address nobody could type", async () => {
		const course = await create("Secret one");
		await patch(course.id, { slug: "secret-two" });
		expect(await visit("secret-one")).toEqual({ status: 404 });
		expect(await visit("never-there")).toEqual({ status: 404 });
		expect(await visit("constructor")).toEqual({ status: 404 });
		const refused = await patch(course.id, { slug: "हिंदी" });
		expect(refused.status).toBe(400);
		expect((await json(refused)).error).toBe("address_required");
	});
});

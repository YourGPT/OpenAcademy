/**
 * Fixes from the review of PR #1: account deletion, publishing twice, D1's 100-value limit,
 * concurrent exam answers, what counts as watched, editors limited to some courses, and videos
 * on pages.
 */
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import {
	certificates,
	chapters,
	chapterTranslations,
	courses,
	courseTranslations,
	events,
	examAttempts,
	examQuestions,
	examQuestionTranslations,
	exams,
	lessons,
	lessonTranslations,
	loginCodes,
	progress,
	tutorQuestions,
	uploads,
	users,
} from "../db/schema";
import { getDb } from "../server/db";
import { newSection } from "../server/lib/page-model";
import { resolvePage } from "../server/lib/page-resolve";
import type { SessionUser } from "../server/lib/session";
import { setSetting } from "../server/lib/settings";
import { defaultTheme } from "../server/lib/theme";
import { getCourse, lessonProgress, listCourses } from "../server/services/catalog";
import { courseWatch, loadBank, saveAnswer } from "../server/services/exams";
import { pageExtras } from "../server/services/page-render";
import { translationTable } from "../server/services/translations";
import { publishUpload } from "../server/services/uploads";
import { call, json, signIn } from "./helpers";

const db = getDb(env.DB);

async function makeCourse(slug: string, visibility: "public" | "link" | "hidden" = "public") {
	const [course] = await db
		.insert(courses)
		.values({ slug, visibility, originalLocale: "en" })
		.returning();
	await db.insert(courseTranslations).values({ courseId: course.id, locale: "en", title: slug });
	return course.id;
}

async function makeLesson(courseId: string, slug: string, durationSec = 600) {
	const [lesson] = await db
		.insert(lessons)
		.values({
			courseId,
			slug,
			position: 1,
			status: "published",
			durationSec,
			originalLocale: "en",
			videoKey: `uploads/test/${slug}.mp4`,
		})
		.returning();
	return lesson.id;
}

describe("review fixes", () => {
	let owner = "";

	beforeAll(async () => {
		owner = await signIn("review-owner@academy.test");
		await db
			.update(users)
			.set({ role: "owner" })
			.where(eq(users.email, "review-owner@academy.test"));
	});

	it("deletes everything kept about an account, certificate files included", async () => {
		const email = "leaving@academy.test";
		const cookie = await signIn(email);
		const me = (await db.select().from(users).where(eq(users.email, email)).get())!;
		const courseId = await makeCourse("leaving-course");
		const lessonId = await makeLesson(courseId, "leaving-lesson");
		await call("/tutor/questions", {
			cookie,
			body: { lessonId, atSec: 1, locale: "en", question: "Something personal" },
		});
		await env.FILES.put("certificates/leaving.png", "png");
		await env.FILES.put("certificates/leaving-preview.png", "png");
		await env.FILES.put("certificates/leaving.pdf", "pdf");
		await db.insert(certificates).values({
			id: "YGA-LEAV-ING1",
			userId: me.id,
			courseId,
			nameOnCertificate: "Leaving Person",
			nameEditableUntil: new Date(),
			imageKey: "certificates/leaving.png",
			pdfKey: "certificates/leaving.pdf",
		});
		expect(
			(await db.select().from(events).where(eq(events.userId, me.id)).all()).length,
		).toBeGreaterThan(0);

		const res = await call("/me/delete", { cookie, body: { confirm: email } });
		expect(res.status).toBe(200);
		expect(await db.select().from(users).where(eq(users.id, me.id)).get()).toBeUndefined();
		expect(
			await db
				.select()
				.from(tutorQuestions)
				.where(eq(tutorQuestions.question, "Something personal"))
				.all(),
		).toHaveLength(0);
		expect(await db.select().from(events).where(eq(events.userId, me.id)).all()).toHaveLength(
			0,
		);
		expect(
			await db.select().from(loginCodes).where(eq(loginCodes.email, email)).all(),
		).toHaveLength(0);
		expect(await env.FILES.get("certificates/leaving.png")).toBeNull();
		expect(await env.FILES.get("certificates/leaving-preview.png")).toBeNull();
		expect(await env.FILES.get("certificates/leaving.pdf")).toBeNull();
	});

	it("publishing a folder again updates its lesson instead of making a copy", async () => {
		const courseId = await makeCourse("publish-twice");
		const manifest = {
			folder: "once",
			originalLocale: "en",
			video: "video.mp4",
			poster: null,
			storyboard: null,
			audio: {},
			captions: {},
			chapters: [],
			ignored: [],
			problems: [],
			fileCount: 1,
			totalBytes: 1,
			files: [{ path: "video.mp4", size: 1 }],
		};
		const [upload] = await db
			.insert(uploads)
			.values({ courseId, status: "ready", folder: "once", durationSec: 30, manifest })
			.returning();
		const input = {
			title: "Once",
			courseId,
			position: "last" as const,
			status: "published" as const,
			chapters: [],
			noSpeech: true,
		};
		// Two at once (a double click), then a retry.
		const [a, b] = await Promise.all([
			publishUpload(env, db, upload.id, input),
			publishUpload(env, db, upload.id, input),
		]);
		const again = await publishUpload(env, db, upload.id, { ...input, title: "Once more" });
		expect(a.ok && b.ok && again.ok).toBe(true);
		const made = await db.select().from(lessons).where(eq(lessons.uploadId, upload.id)).all();
		expect(made).toHaveLength(1);
		expect(again.ok && again.lessonId).toBe(made[0].id);

		// Another lesson can't take over a folder that already has one.
		const other = await makeLesson(courseId, "other");
		const taken = await publishUpload(env, db, upload.id, { ...input, replaceLessonId: other });
		expect(taken).toEqual({ ok: false, error: "upload_in_use" });
	});

	it("works with more lessons, chapters and questions than D1 takes values in a query", async () => {
		const courseId = await makeCourse("big-course");
		const learner = (await db
			.select()
			.from(users)
			.where(eq(users.email, "review-owner@academy.test"))
			.get())!;
		// Test data goes in 10 rows at a time: one insert of 120 rows passes the limit itself.
		const ids: string[] = [];
		for (let i = 0; i < 120; i += 10) {
			const rows = await db
				.insert(lessons)
				.values(
					Array.from({ length: 10 }, (_, j) => ({
						courseId,
						slug: `big-${i + j}`,
						position: i + j,
						status: "published" as const,
						durationSec: 60,
						originalLocale: "en",
					})),
				)
				.returning({ id: lessons.id });
			const slice = rows.map((r) => r.id);
			ids.push(...slice);
			await db
				.insert(lessonTranslations)
				.values(
					slice.map((lessonId, j) => ({ lessonId, locale: "en", title: `L${i + j}` })),
				);
			const chapterRows = await db
				.insert(chapters)
				.values(slice.map((lessonId) => ({ lessonId, position: 0, startSec: 0 })))
				.returning({ id: chapters.id });
			await db
				.insert(chapterTranslations)
				.values(
					chapterRows.map((c) => ({ chapterId: c.id, locale: "en", title: "Intro" })),
				);
			await db.insert(progress).values(
				slice.map((lessonId) => ({
					userId: learner.id,
					lessonId,
					watchedSec: 60,
					completedAt: new Date(),
				})),
			);
		}
		const [exam] = await db.insert(exams).values({ courseId }).returning();
		for (let i = 0; i < 120; i += 10) {
			const qs = await db
				.insert(examQuestions)
				.values(
					Array.from({ length: 10 }, (_, j) => ({
						examId: exam.id,
						position: i + j,
						correctOption: 0,
					})),
				)
				.returning({ id: examQuestions.id });
			await db.insert(examQuestionTranslations).values(
				qs.map((q) => ({
					questionId: q.id,
					locale: "en",
					prompt: "Q",
					options: ["a", "b", "c", "d"],
				})),
			);
		}

		const list = await listCourses(db, "en");
		expect(list.find((c) => c.id === courseId)?.publishedCount).toBe(120);
		expect((await getCourse(db, { id: courseId }, "en"))?.lessons).toHaveLength(120);
		const table = await translationTable(db);
		expect(table.find((c) => c.id === courseId)?.lessons).toHaveLength(120);
		expect((await lessonProgress(db, learner.id, ids)).size).toBe(120);
		expect(await courseWatch(db, courseId, learner.id)).toMatchObject({
			total: 120,
			watched: 120,
		});
		expect(await loadBank(db, exam.id)).toHaveLength(120);
		const exported = await call("/me/export", { cookie: owner });
		expect(exported.status).toBe(200);
		const overview = await call(`/admin/courses/${courseId}/exam`, { cookie: owner });
		expect(overview.status).toBe(200);
	});

	it("keeps every answer when two are saved at once", async () => {
		const courseId = await makeCourse("answers");
		const learner = (await db
			.select()
			.from(users)
			.where(eq(users.email, "review-owner@academy.test"))
			.get())!;
		const [exam] = await db.insert(exams).values({ courseId }).returning();
		const [attempt] = await db
			.insert(examAttempts)
			.values({
				examId: exam.id,
				userId: learner.id,
				locale: "en",
				questionIds: ["q1", "q2", "q3"],
				optionOrder: { q1: [0, 1, 2, 3], q2: [3, 2, 1, 0], q3: [0, 1, 2, 3] },
			})
			.returning();
		// Both requests read the attempt before either saved.
		await Promise.all([
			saveAnswer(db, attempt, "q1", 1, undefined),
			saveAnswer(db, attempt, "q2", 0, true),
			saveAnswer(db, attempt, "q3", 2, true),
		]);
		await saveAnswer(db, attempt, "q3", null, false);
		const row = (await db
			.select()
			.from(examAttempts)
			.where(eq(examAttempts.id, attempt.id))
			.get())!;
		expect(row.answers).toEqual({ q1: 1, q2: 3 });
		expect(row.flags).toEqual(["q2"]);
	});

	it("counts a video as watched only when 90% of it played", async () => {
		const courseId = await makeCourse("seeking");
		const lessonId = await makeLesson(courseId, "ten-minutes", 600);
		const cookie = await signIn("seeker@academy.test");
		// Two seconds of playing, then a seek to the end.
		const res = await call("/progress", {
			cookie,
			body: { lessonId, positionSec: 599, watchedSec: 2, locale: "en" },
		});
		expect(await json(res)).toMatchObject({ completed: false });
	});

	it("keeps editors limited to some courses out of other courses and academy-wide languages", async () => {
		const mine = await makeCourse("editor-mine");
		const theirs = await makeCourse("editor-theirs");
		await call("/admin/team/invite", {
			cookie: owner,
			body: { emails: "scoped@academy.test", role: "editor", courseAccess: [mine] },
		});
		const editor = await signIn("scoped@academy.test");
		const [upload] = await db
			.insert(uploads)
			.values({
				courseId: mine,
				status: "ready",
				folder: "mine",
				manifest: { video: "v.mp4", audio: {}, captions: {}, chapters: [], files: [] },
			})
			.returning();
		const into = await call(`/admin/uploads/${upload.id}/publish`, {
			cookie: editor,
			body: {
				title: "Moved",
				courseId: theirs,
				position: "last",
				status: "published",
				chapters: [],
			},
		});
		expect(into.status).toBe(403);
		const languages = await call("/admin/languages", {
			method: "PUT",
			cookie: editor,
			body: { enabled: ["en"], defaultLocale: "en" },
		});
		expect(languages.status).toBe(403);
		const settings = await call("/admin/languages/settings", {
			method: "PUT",
			cookie: editor,
			body: { fallback: "hide" },
		});
		expect(settings.status).toBe(403);
	});

	it("plays a page's video only where the lesson page would", async () => {
		const open = await makeCourse("page-video-open");
		const hidden = await makeCourse("page-video-hidden", "hidden");
		const openLesson = await makeLesson(open, "open-video");
		const hiddenLesson = await makeLesson(hidden, "hidden-video");
		const doc = {
			title: { en: "Videos" },
			description: {},
			sections: [
				newSection("video", { data: { lessonId: openLesson } }),
				newSection("video", { data: { lessonId: hiddenLesson } }),
			],
		};
		const sections = resolvePage(doc, "en", "en", {}).sections;
		const extras = (viewer: { user: SessionUser | null; staff: boolean }) =>
			pageExtras(env, db, {
				sections,
				locale: "en",
				locales: ["en"],
				theme: defaultTheme(),
				viewer,
			});

		const person: SessionUser = {
			id: "someone",
			email: "someone@academy.test",
			name: null,
			locale: "en",
			newsOptIn: false,
			role: null,
			courseAccess: null,
			invited: false,
		};
		await setSetting(db, "access.mode", "email", null);
		const visitor = await extras({ user: null, staff: false });
		expect(visitor.videos[openLesson]).toMatchObject({
			videoUrl: null,
			lessonSlug: "open-video",
		});
		expect(visitor.videos[hiddenLesson]).toBeUndefined();
		const learner = await extras({ user: person, staff: false });
		expect(learner.videos[openLesson]?.videoUrl).toBeTruthy();
		expect(learner.videos[hiddenLesson]).toBeUndefined();
		const team = await extras({ user: { ...person, role: "owner" }, staff: true });
		expect(team.videos[hiddenLesson]?.videoUrl).toBeTruthy();

		await setSetting(db, "access.mode", "invite", null);
		const stranger = await extras({ user: person, staff: false });
		expect(stranger.videos[openLesson]?.videoUrl).toBeNull();
		const invited = await extras({ user: { ...person, invited: true }, staff: false });
		expect(invited.videos[openLesson]?.videoUrl).toBeTruthy();

		await setSetting(db, "access.mode", "public", null);
		expect(
			(await extras({ user: null, staff: false })).videos[openLesson]?.videoUrl,
		).toBeTruthy();
	});
});

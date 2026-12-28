import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { LOCALES } from "../locales";
import { getDb } from "../server/db";
import { analyzeFolder, chapterTitleFromFile } from "../server/lib/folder";
import { serveObject, signMediaUrl, verifyMediaSignature } from "../server/lib/media";
import { parseVtt, transcriptFromCues } from "../server/lib/vtt";
import { getCourse, getLesson, resolveLanguages } from "../server/services/catalog";
import { call, json, ORIGIN, signIn, watch } from "./helpers";

const db = getDb(env.DB);

const VTT_EN = `WEBVTT

00:00:00.500 --> 00:00:04.000
Welcome to the <b>sample</b> lesson.

00:00:04.000 --> 00:00:09.500
This folder shows the upload format.

00:00:10.000 --> 00:00:15.000
Here is how it works.
`;
const VTT_ES = VTT_EN.replace("Welcome to the <b>sample</b> lesson.", "Te damos la bienvenida.")
	.replace("This folder shows the upload format.", "Esta carpeta muestra el formato.")
	.replace("Here is how it works.", "Así funciona.");

const FOLDER = {
	"sample/sample.mp4": new Uint8Array(4096).fill(7),
	"sample/poster.webp": new Uint8Array(64).fill(1),
	"sample/audio/es.m4a": new Uint8Array(2048).fill(3),
	"sample/captions/en.vtt": new TextEncoder().encode(VTT_EN),
	"sample/captions/es.vtt": new TextEncoder().encode(VTT_ES),
	"sample/chapters/01-intro.webp": new Uint8Array(32).fill(2),
	"sample/chapters/02-how-it-works.webp": new Uint8Array(32).fill(2),
	"sample/.DS_Store": new Uint8Array(8),
};

describe("folder format", () => {
	const supported = LOCALES;
	it("reads a complete folder", () => {
		const m = analyzeFolder(
			Object.entries(FOLDER).map(([path, bytes]) => ({ path, size: bytes.length })),
			{ originalLocale: "en", supportedLocales: supported },
		);
		expect(m.folder).toBe("sample");
		expect(m.video).toBe("sample.mp4");
		expect(m.poster).toBe("poster.webp");
		expect(m.audio).toEqual({ es: "audio/es.m4a" });
		expect(m.captions).toEqual({ en: "captions/en.vtt", es: "captions/es.vtt" });
		expect(m.chapters).toEqual(["chapters/01-intro.webp", "chapters/02-how-it-works.webp"]);
		expect(m.problems.filter((p) => p.level === "error")).toEqual([]);
		expect(m.files.some((f) => f.path.includes(".DS_Store"))).toBe(false);
	});

	it("needs one video, and makes the original captions when they're missing", () => {
		const none = analyzeFolder([{ path: "x/captions/es.vtt", size: 1 }], {
			originalLocale: "en",
			supportedLocales: supported,
		});
		expect(none.problems.map((p) => p.code)).toEqual(
			expect.arrayContaining(["missing_video", "missing_original_captions"]),
		);
		const plain = analyzeFolder([{ path: "What's new.mp4", size: 1 }], {
			originalLocale: "en",
			supportedLocales: supported,
		});
		expect(plain.folder).toBe("What's new");
		expect(plain.problems.map((p) => [p.level, p.code])).toEqual([
			["warning", "missing_original_captions"],
		]);
		const two = analyzeFolder(
			[
				{ path: "a.mp4", size: 1 },
				{ path: "b.mp4", size: 1 },
				{ path: "captions/en.vtt", size: 1 },
			],
			{ originalLocale: "en", supportedLocales: supported },
		);
		expect(two.problems.map((p) => p.code)).toContain("multiple_videos");
	});

	it("warns about audio without captions and unknown languages", () => {
		const m = analyzeFolder(
			[
				{ path: "v.mp4", size: 1 },
				{ path: "captions/en.vtt", size: 1 },
				{ path: "audio/hi.m4a", size: 1 },
				{ path: "audio/fr.m4a", size: 1 },
				{ path: "notes.txt", size: 1 },
			],
			{ originalLocale: "en", supportedLocales: supported },
		);
		const codes = m.problems.map((p) => p.code);
		expect(codes).toEqual(
			expect.arrayContaining([
				"audio_without_captions",
				"unsupported_language",
				"ignored_file",
			]),
		);
		expect(m.problems.every((p) => p.level === "warning")).toBe(true);
	});

	it("titles chapters from their file names", () => {
		expect(chapterTitleFromFile("chapters/02-how-it-works.webp")).toBe("How it works");
		expect(chapterTitleFromFile("chapters/live-now.webp")).toBe("Live now");
	});
});

describe("captions", () => {
	it("parses cues and builds a transcript", () => {
		const cues = parseVtt(VTT_EN);
		expect(cues).toHaveLength(3);
		expect(cues[0]).toEqual({ start: 0.5, end: 4, text: "Welcome to the sample lesson." });
		const lines = transcriptFromCues(cues);
		expect(lines[0].s).toBe(0.5);
		expect(lines.map((l) => l.t).join(" ")).toContain("Here is how it works.");
	});
});

describe("language fallback", () => {
	const lesson = {
		originalLocale: "en",
		languages: { audio: ["es"], captions: ["en", "es", "hi"] },
	};
	it("plays a language's own audio when the folder has it", () => {
		expect(resolveLanguages(lesson, "es", "captions")).toMatchObject({
			audio: "es",
			captions: "es",
			fallback: "none",
		});
	});
	it("otherwise plays the original with that language's captions", () => {
		expect(resolveLanguages(lesson, "hi", "captions")).toMatchObject({
			audio: "en",
			captions: "hi",
			fallback: "captions",
		});
	});
	it("with neither, plays the original language", () => {
		expect(resolveLanguages(lesson, "he", "captions")).toMatchObject({
			audio: "en",
			captions: "en",
			fallback: "original",
		});
		expect(resolveLanguages(lesson, "he", "hide").hidden).toBe(true);
	});
});

describe("upload, publish and watch", () => {
	let editor = "";
	let learner = "";
	let courseId = "";
	let lessonId = "";

	beforeAll(async () => {
		editor = await signIn("editor@academy.test");
		await env.DB.prepare(
			"UPDATE users SET role = 'editor' WHERE email = 'editor@academy.test'",
		).run();
		learner = await signIn("watcher@academy.test");
	});

	it("an editor creates a course and uploads a folder", async () => {
		const created = await call("/admin/courses", {
			cookie: editor,
			body: { title: "Product updates", originalLocale: "en" },
		});
		expect(created.status).toBe(200);
		courseId = (await json(created)).id;
		// A new course is hidden, so nobody could watch it.
		const shown = await call(`/admin/courses/${courseId}`, {
			method: "PATCH",
			cookie: editor,
			body: { visibility: "public" },
		});
		expect(shown.status).toBe(200);

		expect(
			(await call("/admin/uploads", { cookie: learner, body: { courseId, files: [] } }))
				.status,
		).toBe(403);

		const files = Object.entries(FOLDER).map(([path, bytes]) => ({ path, size: bytes.length }));
		const started = await call("/admin/uploads", {
			cookie: editor,
			body: { courseId, folder: "sample", files },
		});
		expect(started.status).toBe(200);
		const body = await json(started);
		expect(body.mode).toBe("worker");
		expect(body.targets).toHaveLength(7);

		for (const target of body.targets as { path: string; url: string }[]) {
			const bytes = FOLDER[`sample/${target.path}` as keyof typeof FOLDER];
			const res = await exports.default.fetch(
				new Request(`${ORIGIN}${target.url}`, {
					method: "PUT",
					body: bytes,
					headers: { cookie: editor, origin: ORIGIN },
				}),
			);
			expect(res.status, target.path).toBe(200);
		}
		const done = await call(`/admin/uploads/${body.uploadId}/complete`, {
			cookie: editor,
			body: { durationSec: 30 },
		});
		expect(done.status).toBe(200);

		const published = await call(`/admin/uploads/${body.uploadId}/publish`, {
			cookie: editor,
			body: {
				title: "What shipped in July",
				description: "Seven updates.",
				courseId,
				position: "last",
				status: "published",
				chapters: [
					{
						file: "chapters/01-intro.webp",
						startSec: 0,
						titles: { en: "Intro", es: "Introducción" },
					},
					{
						file: "chapters/02-how-it-works.webp",
						startSec: 10,
						titles: { en: "How it works" },
					},
				],
			},
		});
		expect(published.status).toBe(200);
		lessonId = (await json(published)).lessonId;
	});

	it("the lesson has its languages, chapters and transcripts", async () => {
		const lesson = await getLesson(db, lessonId, "es");
		expect(lesson?.title).toBe("What shipped in July");
		expect(Object.keys(lesson!.audio)).toEqual(["es"]);
		expect(Object.keys(lesson!.captions).sort()).toEqual(["en", "es"]);
		expect(lesson!.chapters.map((c) => c.title)).toEqual(["Introducción", "How it works"]);
		expect(lesson!.transcripts.es[0].t).toBe("Te damos la bienvenida.");
		expect(lesson!.lesson.durationSec).toBe(30);

		const course = await getCourse(db, { id: courseId }, "es");
		expect(course?.lessons[0]).toMatchObject({ status: "published", chapterCount: 2 });
	});

	it("serves signed media with range requests", async () => {
		const lesson = await getLesson(db, lessonId, "en");
		const key = lesson!.lesson.videoKey!;
		const url = new URL(await signMediaUrl(env, db, key), ORIGIN);
		expect(
			await verifyMediaSignature(
				env,
				db,
				key,
				url.searchParams.get("e"),
				url.searchParams.get("s"),
			),
		).toBe(true);
		expect(await verifyMediaSignature(env, db, key, url.searchParams.get("e"), "forged")).toBe(
			false,
		);
		const ranged = await serveObject(
			env.FILES,
			key,
			new Request(url, { headers: { range: "bytes=0-99" } }),
		);
		expect(ranged.status).toBe(206);
		expect(ranged.headers.get("content-range")).toBe("bytes 0-99/4096");
		expect((await ranged.arrayBuffer()).byteLength).toBe(100);
	});

	it("saves progress so the learner resumes, and completes at 90%", async () => {
		const first = await call("/progress", {
			cookie: learner,
			body: { lessonId, positionSec: 12, watchedSec: 12, locale: "es" },
		});
		expect(await json(first)).toMatchObject({ ok: true, completed: false });
		const row = await env.DB.prepare(
			"SELECT position_sec, watched_sec FROM progress WHERE lesson_id = ?",
		)
			.bind(lessonId)
			.first();
		expect(row).toMatchObject({ position_sec: 12, watched_sec: 12 });
		const later = await watch(learner, lessonId, 16, { positionSec: 28, locale: "es" });
		expect(await json(later)).toMatchObject({ completed: true });
		expect((await call("/progress", { body: { lessonId, positionSec: 1 } })).status).toBe(401);

		const exported = await call("/me/export", { cookie: learner });
		const data = await json(exported);
		expect(data.progress[0]).toMatchObject({ language: "es", completedAt: expect.any(String) });
	});

	it("records tutor questions and translates titles by hand", async () => {
		const asked = await call("/tutor/questions", {
			cookie: learner,
			body: { lessonId, atSec: 12, locale: "es", question: "¿Funciona en LINE?" },
		});
		expect(asked.status).toBe(200);
		expect(await env.DB.prepare("SELECT question FROM tutor_questions").first()).toMatchObject({
			question: "¿Funciona en LINE?",
		});

		const saved = await call("/admin/translations", {
			method: "PUT",
			cookie: editor,
			body: {
				locale: "es",
				courses: [{ id: courseId, title: "Novedades" }],
				lessons: [{ id: lessonId, title: "Lo nuevo de julio" }],
				chapters: [],
			},
		});
		expect(saved.status).toBe(200);
		expect((await getLesson(db, lessonId, "es"))?.title).toBe("Lo nuevo de julio");
		expect((await getCourse(db, { id: courseId }, "es"))?.title).toBe("Novedades");
		// The transcript survives a title change.
		expect((await getLesson(db, lessonId, "es"))?.transcripts.es.length).toBeGreaterThan(0);
	});

	it("edits original details without losing the translation, media, URL or published state", async () => {
		const path = `/admin/lessons/${lessonId}`;
		const before = await getLesson(db, lessonId, "en");
		const body = { title: "July updates", description: "First change\nSecond change" };
		expect((await call(path, { cookie: learner, method: "PATCH", body })).status).toBe(403);
		expect(
			(await call(path, { cookie: editor, method: "PATCH", body: { title: "   " } })).status,
		).toBe(400);
		expect((await call(path, { cookie: editor, method: "PATCH", body })).status).toBe(200);
		const course = await getCourse(db, { id: courseId });
		expect(course?.lessons[0]).toMatchObject({
			...body,
			status: "published",
			slug: before!.lesson.slug,
		});
		const after = await getLesson(db, lessonId, "es");
		expect(after?.title).toBe("Lo nuevo de julio");
		expect(after?.lesson.videoKey).toBe(before?.lesson.videoKey);
		expect(after?.transcripts).toEqual(before?.transcripts);
		expect(
			(await call(path, { cookie: editor, method: "PATCH", body: { description: null } }))
				.status,
		).toBe(200);
		expect((await getLesson(db, lessonId, "en"))?.description).toBeNull();
	});

	it("deleting a video removes its files", async () => {
		const lesson = await getLesson(db, lessonId, "en");
		const prefix = `uploads/${lesson!.lesson.uploadId}/`;
		expect((await env.FILES.list({ prefix })).objects.length).toBe(7);
		expect(
			(await call(`/admin/lessons/${lessonId}`, { method: "DELETE", cookie: editor })).status,
		).toBe(200);
		await new Promise((r) => setTimeout(r, 50));
		expect((await env.FILES.list({ prefix })).objects.length).toBe(0);
		expect(
			(await call(`/admin/courses/${courseId}`, { method: "DELETE", cookie: editor })).status,
		).toBe(200);
	});
});

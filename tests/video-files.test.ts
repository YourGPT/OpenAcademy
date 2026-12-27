import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import {
	chapters,
	courses,
	courseTranslations,
	examQuestions,
	exams,
	lessons,
	uploads,
} from "../db/schema";
import { getDb } from "../server/db";
import { getLesson } from "../server/services/catalog";
import { fileKey, finishUpload, getUpload, startUpload } from "../server/services/uploads";
import { call, json, ORIGIN, signIn } from "./helpers";

const db = getDb(env.DB);
const text = (value: string) => new TextEncoder().encode(value);
const vtt = (line: string) => text(`WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n${line}\n`);

describe("changing a video's files one at a time", () => {
	let courseId = "";
	let otherCourseId = "";
	let owner = "";

	beforeAll(async () => {
		owner = await signIn("files-admin@academy.test");
		await env.DB.prepare(
			"UPDATE users SET role = 'admin' WHERE email = 'files-admin@academy.test'",
		).run();
		const rows = await db
			.insert(courses)
			.values([
				{ slug: "files", originalLocale: "en", position: 91, visibility: "public" },
				{ slug: "files-other", originalLocale: "en", position: 92, visibility: "public" },
			])
			.returning();
		[courseId, otherCourseId] = rows.map((r) => r.id);
		await db.insert(courseTranslations).values({ courseId, locale: "en", title: "Files" });
	});

	const FOLDER = {
		"talk.mp4": new Uint8Array(100),
		"captions/en.vtt": vtt("Hello"),
		"captions/es.vtt": vtt("Hola"),
		"audio/es.m4a": new Uint8Array(20),
		"poster.webp": new Uint8Array(10),
		"lesson.json": text(
			JSON.stringify({
				title: { en: "Talk", es: "Charla", hi: "बात" },
				chapters: [{ start: 0, title: { en: "Intro", es: "Inicio" } }],
			}),
		),
	};

	async function upload(files: Record<string, Uint8Array> = FOLDER) {
		const started = await startUpload(env, db, {
			courseId,
			files: Object.entries(files).map(([path, b]) => ({ path, size: b.length })),
			userId: null as never,
		});
		if (!started.ok) throw new Error(started.error);
		for (const t of started.targets)
			await env.FILES.put(fileKey(started.uploadId, t.path), files[t.path]);
		await finishUpload(env, db, started.uploadId, { durationSec: 60 });
		return started.uploadId;
	}
	const manifest = async (id: string) => (await getUpload(db, id))!.manifest;
	const api = (method: string, id: string, path: string, body?: unknown) =>
		call(`/admin/uploads/${id}/${path}`, { method, cookie: owner, body });
	const publish = async (id: string, more: Record<string, unknown> = {}) => {
		const res = await api("POST", id, "publish", {
			title: "Talk",
			courseId,
			status: "published",
			chapters: [
				{ startSec: 0, titles: { en: "Intro", es: "Inicio" } },
				{ startSec: 30, titles: { en: "Second" } },
			],
			...more,
		});
		return { status: res.status, lessonId: (await json(res)).lessonId as string };
	};
	const lesson = async (id: string, locale = "en") => (await getLesson(db, id, locale))!;
	const stored = async (id: string) =>
		(await env.FILES.list({ prefix: `uploads/${id}/` })).objects
			.map((o) => o.key.slice(`uploads/${id}/`.length))
			.sort();
	const start = (id: string, input: Record<string, unknown>) => api("POST", id, "files", input);
	/** Sends one file the way the page does. */
	async function send(
		id: string,
		input: {
			kind: string;
			locale?: string;
			name: string;
			label?: string;
			durationSec?: number;
		},
	) {
		const bytes = new Uint8Array(33);
		const res = await start(id, { ...input, size: bytes.length });
		expect(res.status).toBe(200);
		const { target } = await json(res);
		const put = await (await import("cloudflare:workers")).exports.default.fetch(
			new Request(`${ORIGIN}${target.url}`, {
				method: "PUT",
				headers: { cookie: owner, origin: ORIGIN },
				body: bytes,
			}),
		);
		expect(put.status).toBe(200);
		const done = await api("POST", id, "files/done", { path: target.path });
		expect(done.status).toBe(200);
		return target.path as string;
	}

	it("adds, replaces and removes a published video's audio, for learners at once", async () => {
		const id = await upload();
		const { lessonId } = await publish(id);
		const added = await send(id, { kind: "audio", locale: "hi", name: "hindi.m4a" });
		expect(added).toMatch(/^audio\/hi-\w+\.m4a$/);
		expect((await lesson(lessonId)).audio).toEqual({
			es: fileKey(id, "audio/es.m4a"),
			hi: fileKey(id, added),
		});
		// The page shows which file is there by the name it had.
		expect((await manifest(id)).files.find((f) => f.path === added)?.name).toBe("hindi.m4a");

		const replaced = await send(id, {
			kind: "audio",
			locale: "hi",
			name: "again.m4a",
			label: "Hindi voice, take 2.wav",
			durationSec: 20.2,
		});
		expect(replaced).not.toBe(added);
		expect((await lesson(lessonId)).audio.hi).toBe(fileKey(id, replaced));
		expect(await stored(id)).not.toContain(added);
		let m = await manifest(id);
		expect(m.audio.hi).toBe(replaced);
		expect(m.files.filter((f) => f.path.startsWith("audio/hi"))).toEqual([
			{ path: replaced, size: 33, name: "Hindi voice, take 2.wav", durationSec: 20.2 },
		]);
		expect(m.fileCount).toBe(m.files.length);
		expect(m.totalBytes).toBe(m.files.reduce((sum, f) => sum + f.size, 0));
		expect(m.pending).toEqual({});

		expect((await api("DELETE", id, "audio/hi")).status).toBe(200);
		expect((await lesson(lessonId)).audio).toEqual({ es: fileKey(id, "audio/es.m4a") });
		m = await manifest(id);
		expect(m.audio).toEqual({ es: "audio/es.m4a" });
		expect(await stored(id)).not.toContain(replaced);
		expect((await api("DELETE", id, "audio/hi")).status).toBe(404);
	});

	it("a file that never arrives changes nothing", async () => {
		const id = await upload();
		const { lessonId } = await publish(id);
		const before = await manifest(id);
		const { target } = await json(
			await start(id, { kind: "audio", locale: "es", name: "new.m4a", size: 10 }),
		);
		const done = await api("POST", id, "files/done", { path: target.path });
		expect([done.status, (await json(done)).error]).toEqual([400, "files_missing"]);
		expect((await manifest(id)).audio).toEqual(before.audio);
		expect((await manifest(id)).files).toEqual(before.files);
		expect((await lesson(lessonId)).audio.es).toBe(fileKey(id, "audio/es.m4a"));
	});

	it("refuses files that don't belong", async () => {
		const id = await upload();
		const refused = async (input: Record<string, unknown>) =>
			(await json(await start(id, { size: 5, ...input }))).error;
		expect(await refused({ kind: "audio", locale: "en", name: "a.m4a" })).toBe(
			"original_language",
		);
		expect(await refused({ kind: "audio", locale: "xx", name: "a.m4a" })).toBe(
			"invalid_language",
		);
		expect(await refused({ kind: "audio", locale: "es", name: "a.exe" })).toBe("wrong_type");
		expect(await refused({ kind: "poster", name: "a.svg" })).toBe("wrong_type");
		expect(await refused({ kind: "video", name: "a.mp4" })).toBe("invalid_kind");
		expect(await refused({ kind: "poster", name: "a.webp", size: 0 })).toBe("empty_file");
		// Only a file that was announced can be sent or used.
		for (const path of ["talk.mp4", "constructor", "../x"]) {
			expect((await api("POST", id, "files/done", { path })).status).toBe(404);
			expect(
				(await api("PUT", id, `file?path=${encodeURIComponent(path)}`, "x")).status,
			).toBe(400);
		}
		const { path } = (
			await json(await start(id, { kind: "chapter", name: "../../A b'\"].png", size: 5 }))
		).target;
		expect(path).toMatch(/^chapters\/a-b-\w+\.png$/);
		// Nobody else may.
		const learner = await signIn("files-learner@academy.test");
		const res = await call(`/admin/uploads/${id}/audio/es`, {
			method: "DELETE",
			cookie: learner,
		});
		expect(res.status).toBe(403);
		expect((await manifest(id)).audio.es).toBeTruthy();
	});

	it("removes captions with their transcript, but never the original's", async () => {
		const id = await upload();
		const { lessonId } = await publish(id);
		expect(Object.keys((await lesson(lessonId)).transcripts).sort()).toEqual(["en", "es"]);
		expect((await api("DELETE", id, "captions/en")).status).toBe(400);
		expect((await api("DELETE", id, "captions/es")).status).toBe(200);
		const l = await lesson(lessonId, "es");
		expect([Object.keys(l.captions), Object.keys(l.transcripts)]).toEqual([["en"], ["en"]]);
		expect(l.title).toBe("Charla");
		// And back, written by hand.
		const cues = [{ start: 0, end: 2, text: "Hola otra vez" }];
		expect((await api("PUT", id, "captions/es", { cues })).status).toBe(200);
		expect((await lesson(lessonId)).transcripts.es[0].t).toBe("Hola otra vez");
	});

	it("removes a whole language, and saving afterwards doesn't bring it back", async () => {
		const id = await upload();
		const { lessonId } = await publish(id);
		expect((await api("DELETE", id, "languages/en")).status).toBe(400);
		expect((await api("DELETE", id, "languages/es")).status).toBe(200);
		const gone = async () => {
			const l = await lesson(lessonId, "es");
			expect(l.audio).toEqual({});
			expect(Object.keys(l.captions)).toEqual(["en"]);
			expect(l.translations.map((t) => t.locale).sort()).toEqual(["en", "hi"]);
			expect(l.chapters.map((ch) => Object.keys(ch.titles))).toEqual([["en"], ["en"]]);
		};
		await gone();
		expect((await stored(id)).filter((p) => /\/es[-.]/.test(p))).toEqual([]);
		await publish(id, {
			status: "same",
			translations: { hi: { title: "बात", description: "" } },
			chapters: [
				{ startSec: 0, titles: { en: "Intro" } },
				{ startSec: 30, titles: { en: "Second" } },
			],
		});
		await gone();
	});

	it("a language removed before publishing isn't taken from lesson.json", async () => {
		const id = await upload();
		expect((await api("DELETE", id, "languages/es")).status).toBe(200);
		const { lessonId } = await publish(id, { chapters: [] });
		expect((await lesson(lessonId)).translations.map((t) => t.locale).sort()).toEqual([
			"en",
			"hi",
		]);
	});

	it("changes and removes the cover, and takes a chapter picture", async () => {
		const id = await upload();
		const { lessonId } = await publish(id);
		const poster = await send(id, { kind: "poster", name: "Cover.webp" });
		expect((await lesson(lessonId)).lesson.posterKey).toBe(fileKey(id, poster));
		expect(await stored(id)).not.toContain("poster.webp");
		expect((await api("DELETE", id, "poster")).status).toBe(200);
		expect((await lesson(lessonId)).lesson.posterKey).toBeNull();
		expect((await manifest(id)).poster).toBeNull();

		const file = await send(id, { kind: "chapter", name: "Intro.jpg" });
		await publish(id, {
			status: "same",
			chapters: [{ file, startSec: 0, titles: { en: "Intro" } }],
		});
		expect((await lesson(lessonId)).chapters[0].imageKey).toBe(fileKey(id, file));
	});

	it("saving keeps the status, the texts typed, and chapters that exam questions point at", async () => {
		const id = await upload();
		const { lessonId } = await publish(id);
		const [first, second] = (await lesson(lessonId)).chapters;
		const [exam] = await db.insert(exams).values({ courseId }).returning();
		const [question] = await db
			.insert(examQuestions)
			.values({ examId: exam.id, correctOption: 0, lessonId, chapterId: second.id })
			.returning();

		const saved = await publish(id, {
			title: "New name",
			status: "same",
			translations: {
				es: { title: "Nombre nuevo", description: "Texto" },
				hi: { title: "", description: "" },
			},
			chapters: [
				{ id: second.id, startSec: 40, titles: { en: "Second, later" } },
				{ startSec: 10, titles: { en: "Added" } },
			],
		});
		expect(saved.status).toBe(200);
		const l = await lesson(lessonId, "es");
		expect(l.lesson.status).toBe("published");
		expect([l.title, l.description]).toEqual(["Nombre nuevo", "Texto"]);
		expect((await lesson(lessonId, "hi")).title).toBe("New name");
		expect(l.chapters.map((ch) => [ch.titles.en, ch.startSec])).toEqual([
			["Added", 10],
			["Second, later", 40],
		]);
		expect(l.chapters[1].id).toBe(second.id);
		expect(await db.select().from(chapters).where(eq(chapters.id, first.id)).all()).toEqual([]);
		const linked = await db
			.select()
			.from(examQuestions)
			.where(eq(examQuestions.id, question.id))
			.get();
		expect(linked?.chapterId).toBe(second.id);

		// A draft that's saved stays a draft.
		await db.update(lessons).set({ status: "draft" }).where(eq(lessons.id, lessonId));
		await publish(id, { status: "same" });
		expect((await lesson(lessonId)).lesson.status).toBe("draft");
	});

	it("an editor of another course can't touch it", async () => {
		const id = await upload();
		const editor = await signIn("files-editor@academy.test");
		await env.DB.prepare(
			"UPDATE users SET role = 'editor', course_access = ?1 WHERE email = 'files-editor@academy.test'",
		)
			.bind(JSON.stringify([otherCourseId]))
			.run();
		for (const [method, path] of [
			["POST", "files"],
			["DELETE", "audio/es"],
			["DELETE", "poster"],
			["DELETE", "languages/es"],
		]) {
			const res = await call(`/admin/uploads/${id}/${path}`, {
				method,
				cookie: editor,
				body: method === "POST" ? { kind: "poster", name: "a.webp", size: 1 } : undefined,
			});
			expect([path, res.status]).toEqual([path, 403]);
		}
		expect(await db.select().from(uploads).where(eq(uploads.id, id)).get()).toBeTruthy();
	});
});

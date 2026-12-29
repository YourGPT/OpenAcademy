/** Sending a video's files, and publishing or replacing the video they belong to. */
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sendFiles } from "../app/lib/upload-client";
import { loader as reviewPage } from "../app/routes/admin/review";
import { courses, courseTranslations, lessons, uploads } from "../db/schema";
import { getDb } from "../server/db";
import { getUpload, publishUpload, renewLink } from "../server/services/uploads";
import { call, json, ORIGIN, signIn } from "./helpers";
import { member } from "./key-helpers";

const db = getDb(env.DB);
let owner = "";
let courseId = "";

const manifest = (more: Record<string, unknown> = {}) => ({
	folder: "video",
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
	totalBytes: 5,
	files: [{ path: "video.mp4", size: 5 }],
	...more,
});

const video = (id: string) => env.FILES.head(`uploads/${id}/video.mp4`);

/** The database, where `act` happens just before the first statement that matches. */
function justBefore(match: RegExp, act: () => Promise<unknown>) {
	let acted = false;
	const wrap = (sql: string, stmt: D1PreparedStatement): D1PreparedStatement => {
		const after = async <T>(run: () => Promise<T>) => {
			if (!acted && match.test(sql)) {
				acted = true;
				await act();
			}
			return run();
		};
		return {
			bind: (...values: unknown[]) => wrap(sql, stmt.bind(...values)),
			run: () => after(() => stmt.run()),
			all: () => after(() => stmt.all()),
			raw: () => after(() => stmt.raw()),
		} as unknown as D1PreparedStatement;
	};
	return getDb({
		prepare: (sql: string) => wrap(sql, env.DB.prepare(sql)),
	} as unknown as D1Database);
}

/** A video that has arrived and waits for review. */
async function newUpload(values: Partial<typeof uploads.$inferInsert> = {}) {
	const [upload] = await db
		.insert(uploads)
		.values({ courseId, status: "ready", durationSec: 30, manifest: manifest(), ...values })
		.returning();
	await env.FILES.put(`uploads/${upload.id}/video.mp4`, "video");
	return upload.id;
}

const input = (more: Partial<Parameters<typeof publishUpload>[3]> = {}) => ({
	title: "A video",
	courseId,
	position: "last" as const,
	status: "published" as const,
	chapters: [],
	noSpeech: true,
	...more,
});

const publish = (id: string, more: Record<string, unknown> = {}) =>
	call(`/admin/uploads/${id}/publish`, { cookie: owner, body: input(more) });

beforeAll(async () => {
	owner = (await member("owner", "uploads-owner@academy.test")).cookie;
	courseId = crypto.randomUUID();
	await db.insert(courses).values({ id: courseId, slug: "sending", visibility: "public" });
	await db.insert(courseTranslations).values({ courseId, locale: "en", title: "Sending" });
});

describe("an old tab with a video that was replaced or deleted", () => {
	const lessonOf = (id: string) => db.select().from(lessons).where(eq(lessons.id, id)).get();

	it("can't bring back the old video, or delete the new one's files", async () => {
		const first = await newUpload();
		const { lessonId } = await json<{ lessonId: string }>(await publish(first));
		const second = await newUpload();
		expect((await publish(second, { replaceLessonId: lessonId })).status).toBe(200);
		expect(await video(first)).toBeNull();

		for (const more of [{ status: "same" }, { replaceLessonId: lessonId }]) {
			const res = await publish(first, more);
			expect(res.status).toBe(409);
			expect(await json(res)).toMatchObject({ error: "upload_replaced" });
		}
		expect((await lessonOf(lessonId))?.uploadId).toBe(second);
		expect(await video(second)).not.toBeNull();

		// Captions and files sent from there would be lost, so it says so.
		const captions = await call(`/admin/uploads/${first}/captions/en`, {
			method: "PUT",
			cookie: owner,
			body: { cues: [{ start: 0, end: 2, text: "Hello." }] },
		});
		expect(captions.status).toBe(409);
		expect((await env.FILES.list({ prefix: `uploads/${first}/` })).objects).toEqual([]);

		// The video the lesson has now can still be saved again.
		expect((await publish(second, { status: "same", title: "Better" })).status).toBe(200);
		expect(await video(second)).not.toBeNull();
	});

	it("can't publish a deleted video again, without its files", async () => {
		const id = await newUpload();
		const { lessonId } = await json<{ lessonId: string }>(await publish(id));
		const gone = await call(`/admin/lessons/${lessonId}`, {
			method: "DELETE",
			cookie: owner,
		});
		expect(gone.status).toBe(200);
		expect((await publish(id)).status).toBe(409);
		expect(await db.select().from(lessons).where(eq(lessons.uploadId, id)).all()).toEqual([]);
	});

	it("keeps the lesson's video when another tab replaces it halfway through", async () => {
		const first = await newUpload();
		const { lessonId } = await json<{ lessonId: string }>(await publish(first));
		const second = await newUpload();
		const replace = (id: string) => publish(id, { replaceLessonId: lessonId });

		// The old tab's save has read the lesson, and is about to change it.
		const old = await publishUpload(
			env,
			justBefore(/^update "lessons"/, () => replace(second)),
			first,
			input({ status: "same" }),
		);
		expect(old).toEqual({ ok: false, error: "upload_replaced" });
		expect((await lessonOf(lessonId))?.uploadId).toBe(second);
		expect(await video(second)).not.toBeNull();

		// Two tabs replace it: the one that comes last says so, and can try again.
		const [third, fourth] = [await newUpload(), await newUpload()];
		const late = await publishUpload(
			env,
			justBefore(/^update "lessons"/, () => replace(third)),
			fourth,
			input({ replaceLessonId: lessonId }),
		);
		expect(late).toEqual({ ok: false, error: "lesson_changed" });
		expect((await lessonOf(lessonId))?.uploadId).toBe(third);
		expect((await getUpload(db, fourth))?.status).toBe("ready");
		expect((await replace(fourth)).status).toBe(200);
		expect(await video(third)).toBeNull();
		expect(await video(fourth)).not.toBeNull();
	});

	it("opens the video the lesson has now from an old link", async () => {
		const first = await newUpload();
		const { lessonId } = await json<{ lessonId: string }>(await publish(first));
		const second = await newUpload();
		await publish(second, { replaceLessonId: lessonId });
		const open = (id: string) =>
			reviewPage({
				params: { uploadId: id },
				request: new Request(`${ORIGIN}/admin/uploads/${id}`),
				context: {
					get: () => ({ env, db, session: { user: { id: "someone", role: "owner" } } }),
				},
			} as never).catch((thrown: unknown) => thrown);
		const moved = (await open(first)) as Response;
		expect(moved.status).toBe(302);
		expect(moved.headers.get("location")).toBe(`/admin/uploads/${second}`);

		// With the lesson gone, there's nothing left to open.
		await call(`/admin/lessons/${lessonId}`, { method: "DELETE", cookie: owner });
		for (const id of [first, second])
			expect(await open(id)).toMatchObject({ init: { status: 404 } });
	});
});

describe("links for files on their way", () => {
	const keys = {
		...env,
		R2_ACCOUNT_ID: "acc123",
		R2_ACCESS_KEY_ID: "AKID",
		R2_SECRET_ACCESS_KEY: "SECRET",
	};

	it("are renewed for a file, a part, or an added file that's still expected", async () => {
		const id = await newUpload({
			status: "uploading",
			manifest: manifest({
				files: [
					{ path: "video.mp4", size: 100_000_000 },
					{ path: "poster.png", size: 5 },
				],
				multipart: { "video.mp4": "r2-upload" },
			}),
		});
		const upload = (await getUpload(db, id))!;
		const link = async (path: string, part: number | null) => {
			const url = await renewLink(keys, upload, path, part);
			return url ? new URL(url) : null;
		};
		const part = (await link("video.mp4", 3))!;
		expect(part.pathname).toBe(`/academy-test-files/uploads/${id}/video.mp4`);
		expect(part.searchParams.get("partNumber")).toBe("3");
		expect(part.searchParams.get("uploadId")).toBe("r2-upload");
		expect(part.searchParams.get("X-Amz-Expires")).toBe("900");
		expect((await link("poster.png", null))?.searchParams.has("partNumber")).toBe(false);

		// Nothing else can be written.
		for (const [path, n] of [
			["video.mp4", null],
			["video.mp4", 0],
			["video.mp4", 1.5],
			["video.mp4", 10_001],
			["poster.png", 1],
			["other.html", null],
			["../elsewhere/video.mp4", null],
			["toString", null],
		] as const)
			expect(await link(path, n)).toBeNull();

		// Once it has arrived, only files being added on the review page can be sent.
		const pending = {
			"audio/es-1.m4a": { kind: "audio", locale: "es", multipart: "r2-audio", at: 1 },
			"poster-2.png": { kind: "poster", locale: null, multipart: null, at: 1 },
		};
		const ready = {
			...upload,
			status: "ready" as const,
			manifest: { ...upload.manifest, pending } as typeof upload.manifest,
		};
		expect(await renewLink(keys, ready, "poster.png", null)).toBeNull();
		expect(await renewLink(keys, ready, "poster-2.png", null)).toContain("poster-2.png?");
		expect(await renewLink(keys, ready, "audio/es-1.m4a", 2)).toContain("uploadId=r2-audio");
	});

	it("are only for people who may publish", async () => {
		const id = await newUpload({ status: "uploading" });
		const body = { path: "video.mp4", part: null };
		const mine = await call(`/admin/uploads/${id}/link`, { cookie: owner, body });
		expect((await json(mine)).url).toContain(`/uploads/${id}/file?path=video.mp4`);
		const learner = await signIn("sending-learner@academy.test");
		const theirs = await call(`/admin/uploads/${id}/link`, { cookie: learner, body });
		expect(theirs.status).toBe(403);
		const unknown = await call(`/admin/uploads/${id}/link`, {
			cookie: owner,
			body: { path: "other.mp4" },
		});
		expect(unknown.status).toBe(400);
	});
});

describe("sending files from the browser", () => {
	const MIN = 60_000;
	/** Answers each PUT: a status, or 0 for no connection. May take a while. */
	let answer: (url: string, n: number) => number | Promise<number>;
	let puts: string[];
	let links: { path: string; part: number | null }[];

	class FakeRequest {
		status = 0;
		upload: { onprogress?: (e: { loaded: number }) => void } = {};
		onload = () => {};
		onerror = () => {};
		onabort = () => {};
		#url = "";
		#aborted = false;
		open(_method: string, url: string) {
			this.#url = url;
		}
		setRequestHeader() {}
		getResponseHeader = () => `"${this.#url}"`;
		async send(body: Blob) {
			puts.push(this.#url);
			this.upload.onprogress?.({ loaded: body.size });
			this.status = await answer(this.#url, puts.length);
			if (this.#aborted) return;
			if (this.status) this.onload();
			else this.onerror();
		}
		abort() {
			this.#aborted = true;
			this.onabort();
		}
	}

	const PART = 4;
	const big = (parts: number) => ({
		path: "video.mp4",
		size: parts * PART,
		contentType: "video/mp4",
		multipart: {
			uploadId: "r2-upload",
			partSize: PART,
			urls: Array.from({ length: parts }, (_, i) => `first/${i + 1}`),
		},
	});
	const start = (parts: number, signal = new AbortController().signal) => {
		const progress: number[] = [];
		const file = new Blob(["x".repeat(parts * PART)]);
		const done = sendFiles(
			"up-1",
			[big(parts)],
			() => file,
			(n) => progress.push(n),
			signal,
		);
		// Looked at later: until then, a failure isn't an unhandled one.
		done.catch(() => {});
		return { done, progress };
	};

	beforeEach(() => {
		puts = [];
		links = [];
		answer = () => 200;
		vi.useFakeTimers();
		vi.stubGlobal("XMLHttpRequest", FakeRequest);
		vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
			expect(url).toBe("/api/admin/uploads/up-1/link");
			const asked = JSON.parse(String(init.body));
			links.push(asked);
			return Response.json({ ok: true, url: `new/${asked.part}` });
		});
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("gets a new link for each part that starts after the first ones ran out", async () => {
		const made = Date.now();
		// Each part takes 6 minutes, four at a time. R2 refuses a link after 15.
		answer = async (url) => {
			if (url.startsWith("first") && Date.now() - made > 15 * MIN) return 403;
			await new Promise((r) => setTimeout(r, 6 * MIN));
			return 200;
		};
		const { done, progress } = start(16);
		await vi.advanceTimersByTimeAsync(60 * MIN);
		const parts = (await done)["video.mp4"];
		expect(parts.map((p) => p.partNumber).sort((a, b) => a - b)).toEqual(
			Array.from({ length: 16 }, (_, i) => i + 1),
		);
		expect(puts).toHaveLength(16);
		expect(links).toHaveLength(8);
		expect(progress.at(-1)).toBe(16 * PART);
	});

	it("sends a part again after the connection drops, without counting it twice", async () => {
		answer = (url) => (url === "first/3" ? 0 : url === "first/5" ? 503 : 200);
		const { done, progress } = start(6);
		await vi.advanceTimersByTimeAsync(MIN);
		const parts = (await done)["video.mp4"];
		expect(parts.find((p) => p.partNumber === 3)?.etag).toBe('"new/3"');
		expect(links.map((l) => l.part).sort()).toEqual([3, 5]);
		expect(Math.max(...progress)).toBe(6 * PART);
		expect(progress.at(-1)).toBe(6 * PART);
	});

	it("gives up in the end, and stops the other parts", async () => {
		answer = (url) => (url.endsWith("/2") ? 0 : 200);
		const { done } = start(3);
		await vi.advanceTimersByTimeAsync(5 * MIN);
		await expect(done).rejects.toThrow("The connection was lost. Try again.");
		expect(puts.filter((u) => u.endsWith("/2"))).toHaveLength(6);

		// Refused for good: no more tries.
		puts = [];
		answer = (url) => (url === "first/2" ? 400 : 200);
		const refused = start(12);
		await vi.advanceTimersByTimeAsync(5 * MIN);
		await expect(refused.done).rejects.toThrow("Upload failed (400)");
		expect(puts.filter((u) => u.endsWith("/2"))).toHaveLength(1);
		expect(puts.length).toBeLessThan(12);
	});

	it("says soon when the bucket refuses everything", async () => {
		answer = () => 0;
		const { done } = start(8);
		await vi.advanceTimersByTimeAsync(2000);
		await expect(done).rejects.toThrow("CORS rule");
	});

	it("can be cancelled, also while it waits to try again", async () => {
		const controller = new AbortController();
		answer = (url) => (url.endsWith("/1") ? 0 : 200);
		const { done } = start(3, controller.signal);
		await vi.advanceTimersByTimeAsync(5000);
		const before = puts.length;
		controller.abort();
		await expect(done).rejects.toMatchObject({ name: "AbortError" });
		await vi.advanceTimersByTimeAsync(5 * MIN);
		expect(puts).toHaveLength(before);
	});
});

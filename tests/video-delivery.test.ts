/**
 * Video delivery: R2 (default) or Cloudflare Stream. The Stream API is mocked; real playback
 * needs a real token.
 */
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { courses, courseTranslations, lessons, uploads, users } from "../db/schema";
import { getDb } from "../server/db";
import type { AppEnv } from "../server/env";
import { getSetting, setSetting } from "../server/lib/settings";
import { signPlaybackToken } from "../server/lib/stream";
import { publishUpload } from "../server/services/uploads";
import {
	checkStream,
	checkStreamCopy,
	deleteStreamCopy,
	lessonStreamUrl,
	sendExistingToStream,
	startStreamCopy,
	streamSummary,
} from "../server/services/video-delivery";
import { call, json, signIn } from "./helpers";

const db = getDb(env.DB);
const HLS = "https://customer-abc123.cloudflarestream.com";

/** The queue, as a list: tests read what was sent instead of running it. */
function fakeQueue() {
	const sent: { body: Record<string, unknown>; delaySeconds?: number }[] = [];
	return {
		sent,
		queue: {
			async send(body: Record<string, unknown>, opts?: { delaySeconds?: number }) {
				sent.push({ body, delaySeconds: opts?.delaySeconds });
			},
			async sendBatch(batch: { body: Record<string, unknown> }[]) {
				for (const m of batch) sent.push({ body: m.body });
			},
		},
	};
}

interface StreamApi {
	calls: { method: string; path: string; body: Record<string, unknown> | null }[];
	video: { readyToStream: boolean; status: { state: string; errorReasonText?: string } };
	deleteStatus: number;
}

/** A pretend Stream API on fetch, with an RSA key like the ones Stream makes. */
async function mockStream(jwk: JsonWebKey): Promise<StreamApi> {
	const api: StreamApi = {
		calls: [],
		video: { readyToStream: false, status: { state: "downloading" } },
		deleteStatus: 200,
	};
	const ok = (result: unknown, status = 200) =>
		new Response(JSON.stringify({ success: status < 400, errors: [], result }), { status });
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const url = new URL(String(input));
		const path = url.pathname.replace("/client/v4", "") + url.search;
		const method = init?.method ?? "GET";
		const body = init?.body ? JSON.parse(String(init.body)) : null;
		api.calls.push({ method, path, body });
		if (path.startsWith("/accounts?")) return ok([{ id: "acc1" }]);
		if (path === "/accounts/acc1/stream?limit=1") return ok([]);
		if (path === "/accounts/acc1/stream/keys")
			return ok({ id: "key1", jwk: btoa(JSON.stringify(jwk)) });
		if (path === "/accounts/acc1/stream/copy") return ok({ uid: "uid1" });
		if (path === "/accounts/acc1/stream/uid1" && method === "POST") return ok({});
		if (path === "/accounts/acc1/stream/uid1" && method === "DELETE")
			return api.deleteStatus === 200 ? ok({}) : ok(null, api.deleteStatus);
		if (path === "/accounts/acc1/stream/uid1")
			return ok({ ...api.video, playback: { hls: `${HLS}/uid1/manifest/video.m3u8` } });
		return ok(null, 404);
	});
	return api;
}

describe("video delivery", () => {
	let keys: CryptoKeyPair;
	let jwk: JsonWebKey;
	let ownerId = "";
	let ownerCookie = "";
	let courseId = "";
	let lessonId = "";
	let streamEnv: AppEnv;
	let jobs: ReturnType<typeof fakeQueue>;
	let stream: StreamApi;

	beforeAll(async () => {
		keys = (await crypto.subtle.generateKey(
			{
				name: "RSASSA-PKCS1-v1_5",
				modulusLength: 2048,
				publicExponent: new Uint8Array([1, 0, 1]),
				hash: "SHA-256",
			},
			true,
			["sign", "verify"],
		)) as CryptoKeyPair;
		jwk = (await crypto.subtle.exportKey("jwk", keys.privateKey)) as JsonWebKey;
		ownerCookie = await signIn("video-owner@academy.test");
		const owner = await db
			.update(users)
			.set({ role: "owner" })
			.where(eq(users.email, "video-owner@academy.test"))
			.returning()
			.get();
		ownerId = owner!.id;
		const [course] = await db
			.insert(courses)
			.values({ slug: "video-course", visibility: "public", originalLocale: "en" })
			.returning();
		courseId = course.id;
		await db
			.insert(courseTranslations)
			.values({ courseId, locale: "en", title: "Video course" });
		const [lesson] = await db
			.insert(lessons)
			.values({
				courseId,
				slug: "streamed",
				position: 1,
				status: "published",
				durationSec: 30,
				originalLocale: "en",
				videoKey: "uploads/one/video.mp4",
			})
			.returning();
		lessonId = lesson.id;
	});

	beforeEach(async () => {
		jobs = fakeQueue();
		streamEnv = {
			...env,
			STREAM_API_TOKEN: "test-token",
			JOBS: jobs.queue,
		} as unknown as AppEnv;
		stream = await mockStream(jwk);
	});

	afterEach(() => vi.restoreAllMocks());

	it("signs playback tokens Stream accepts: RS256, the key's id, at most 24 hours", async () => {
		const now = Date.UTC(2026, 11, 21);
		const token = await signPlaybackToken(
			{ keyId: "key1", jwk: btoa(JSON.stringify(jwk)) },
			"uid1",
			48 * 3600,
			now,
		);
		const [header, payload, signature] = token.split(".");
		const decode = (part: string) =>
			JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
		expect(decode(header)).toEqual({ alg: "RS256", kid: "key1" });
		expect(decode(payload)).toEqual({
			sub: "uid1",
			kid: "key1",
			exp: now / 1000 + 24 * 3600,
		});
		const sig = Uint8Array.from(atob(signature.replace(/-/g, "+").replace(/_/g, "/")), (ch) =>
			ch.charCodeAt(0),
		);
		const valid = await crypto.subtle.verify(
			"RSASSA-PKCS1-v1_5",
			keys.publicKey,
			sig,
			new TextEncoder().encode(`${header}.${payload}`),
		);
		expect(valid).toBe(true);
	});

	it("checks Stream once: finds the account and makes the signing key", async () => {
		const first = await checkStream(streamEnv, db, ownerId);
		expect(first).toMatchObject({ ok: true, accountId: "acc1", keyId: "key1", error: null });
		await checkStream(streamEnv, db, ownerId);
		expect(stream.calls.filter((c) => c.path.endsWith("/stream/keys"))).toHaveLength(1);
		// The private key never leaves the server.
		const exported = await call("/admin/system/export/settings", { cookie: ownerCookie });
		expect(JSON.stringify(await json(exported))).not.toContain("video.stream");
	});

	it("copies a published video to Stream, checks until it's ready, then plays it signed", async () => {
		await setSetting(db, "video.delivery", "stream", ownerId);
		// Before it's ready, the lesson plays from R2.
		const lesson = () => db.select().from(lessons).where(eq(lessons.id, lessonId)).get();
		expect(await lessonStreamUrl(streamEnv, db, (await lesson())!)).toBeNull();

		const started = await startStreamCopy(streamEnv, db, {
			lessonId,
			origin: "https://academy.test",
		});
		expect(started).toContain("uid1");
		const copy = stream.calls.find((c) => c.path === "/accounts/acc1/stream/copy")!;
		expect(String(copy.body?.url)).toMatch(
			/^https:\/\/academy\.test\/media\/uploads\/one\/video\.mp4\?e=\d+&s=/,
		);
		expect(copy.body?.requireSignedURLs).toBe(true);
		expect(
			stream.calls.find((c) => c.method === "POST" && c.path === "/accounts/acc1/stream/uid1")
				?.body,
		).toEqual({ requireSignedURLs: true });
		expect(await lesson()).toMatchObject({
			streamUid: "uid1",
			streamStatus: "copying",
			streamKey: "uploads/one/video.mp4",
		});
		expect(jobs.sent.at(-1)).toMatchObject({
			body: { kind: "stream-check", lessonId, checks: 0 },
			delaySeconds: 60,
		});

		// Still encoding: checks again later.
		expect(await checkStreamCopy(streamEnv, db, { lessonId, checks: 0 })).toContain("again");
		expect(jobs.sent.at(-1)).toMatchObject({
			body: { kind: "stream-check", checks: 1 },
			delaySeconds: 120,
		});
		stream.video = { readyToStream: true, status: { state: "ready" } };
		expect(await checkStreamCopy(streamEnv, db, { lessonId, checks: 1 })).toBe(
			"Ready on Stream.",
		);
		expect((await getSetting(db, "video.stream")).customerHost).toBe(
			"customer-abc123.cloudflarestream.com",
		);

		const url = await lessonStreamUrl(streamEnv, db, (await lesson())!);
		expect(url).toMatch(
			/^https:\/\/customer-abc123\.cloudflarestream\.com\/[\w-]+\.[\w-]+\.[\w-]+\/manifest\/video\.m3u8$/,
		);
		expect(await streamSummary(db)).toMatchObject({ ready: 1, copying: 0, failed: [] });

		// Back on R2, the same lesson plays from R2.
		await setSetting(db, "video.delivery", "r2", ownerId);
		expect(await lessonStreamUrl(streamEnv, db, (await lesson())!)).toBeNull();
		await setSetting(db, "video.delivery", "stream", ownerId);
		// A replaced video plays from R2 until it's copied again.
		expect(
			await lessonStreamUrl(streamEnv, db, {
				...(await lesson())!,
				videoKey: "uploads/two/video.mp4",
			}),
		).toBeNull();
	});

	it("marks a copy failed when Stream can't encode it", async () => {
		await db
			.update(lessons)
			.set({ streamUid: "uid1", streamStatus: "copying", streamKey: "uploads/one/video.mp4" })
			.where(eq(lessons.id, lessonId));
		stream.video = {
			readyToStream: false,
			status: { state: "error", errorReasonText: "Unsupported codec" },
		};
		expect(await checkStreamCopy(streamEnv, db, { lessonId, checks: 3 })).toContain(
			"Unsupported codec",
		);
		const row = await db.select().from(lessons).where(eq(lessons.id, lessonId)).get();
		expect(row).toMatchObject({ streamStatus: "failed", streamError: "Unsupported codec" });
		// "Send existing videos to Stream" picks failed and missing videos up again.
		expect(await sendExistingToStream(streamEnv, db, "https://academy.test")).toBe(1);
		expect(jobs.sent.at(-1)?.body).toMatchObject({ kind: "stream-copy", lessonId });
	});

	it("deletes the Stream copy when the video is replaced or deleted", async () => {
		await db
			.update(lessons)
			.set({ streamUid: "uid1", streamStatus: "ready", streamKey: "uploads/one/video.mp4" })
			.where(eq(lessons.id, lessonId));
		const manifest = {
			folder: "new",
			originalLocale: "en",
			video: "video.mp4",
			poster: null,
			storyboard: null,
			audio: {},
			captions: {},
			chapters: [],
			files: [{ path: "video.mp4", size: 1 }],
		};
		const [upload] = await db
			.insert(uploads)
			.values({ courseId, status: "ready", folder: "new", manifest })
			.returning();
		const replaced = await publishUpload(streamEnv, db, upload.id, {
			title: "Replaced",
			courseId,
			position: "last",
			status: "published",
			chapters: [],
			replaceLessonId: lessonId,
		});
		expect(replaced.ok).toBe(true);
		expect(jobs.sent).toContainEqual({
			body: expect.objectContaining({ kind: "stream-delete", streamUid: "uid1" }),
			delaySeconds: undefined,
		});
		expect(await db.select().from(lessons).where(eq(lessons.id, lessonId)).get()).toMatchObject(
			{
				streamUid: null,
				streamStatus: null,
			},
		);

		expect(await deleteStreamCopy(streamEnv, db, { streamUid: "uid1" })).toContain("Deleted");
		expect(stream.calls.at(-1)).toMatchObject({
			method: "DELETE",
			path: "/accounts/acc1/stream/uid1",
		});
		// Already gone on Stream counts as deleted.
		stream.deleteStatus = 404;
		expect(await deleteStreamCopy(streamEnv, db, { streamUid: "uid1" })).toContain("Deleted");
	});

	it("only the Owner chooses Stream, and only with a token", async () => {
		const owner = ownerCookie;
		await setSetting(db, "video.delivery", "r2", ownerId);
		const refused = await call("/admin/system/video-delivery", {
			method: "PUT",
			cookie: owner,
			body: { delivery: "stream" },
		});
		expect(refused.status).toBe(409);
		expect(await json(refused)).toMatchObject({ error: "no_stream_token" });
		expect(
			(
				await call("/admin/system/video-delivery", {
					method: "PUT",
					cookie: owner,
					body: { delivery: "r2" },
				})
			).status,
		).toBe(200);
		const admin = await signIn("video-admin@academy.test");
		await db
			.update(users)
			.set({ role: "admin" })
			.where(eq(users.email, "video-admin@academy.test"));
		expect(
			(
				await call("/admin/system/video-delivery", {
					method: "PUT",
					cookie: admin,
					body: { delivery: "r2" },
				})
			).status,
		).toBe(403);
	});
});

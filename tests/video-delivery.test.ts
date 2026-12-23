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
import { deleteVideo, signPlaybackToken } from "../server/lib/stream";
import { publishUpload } from "../server/services/uploads";
import {
	checkStream,
	checkStreamCopy,
	deleteStreamCopy,
	lessonStreamUrl,
	sendExistingToStream,
	startStreamCopy,
	streamSummary,
	syncStreamCopies,
} from "../server/services/video-delivery";
import { call, json, signIn } from "./helpers";

const db = getDb(env.DB);
const HLS = "https://customer-abc123.cloudflarestream.com";
const VIDEO = "uploads/one/video.mp4";
const ORIGIN = "https://academy.test";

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

type VideoState = { readyToStream: boolean; status: { state: string; errorReasonText?: string } };

interface StreamApi {
	calls: { method: string; path: string; body: Record<string, unknown> | null }[];
	/** Each video's state, by UID. New copies start downloading. */
	videos: Record<string, VideoState>;
	/** UIDs deleted on Stream: they answer 404. */
	gone: Set<string>;
	/** How many of the next copy calls, or signed-URL calls, fail with a 500. */
	failCopy: number;
	failSigned: number;
	/** DELETE answers 200 with no body, as Stream can. */
	emptyDelete: boolean;
	copies: () => number;
}

/** A pretend Stream API on fetch, in accounts acc1 and acc2, with a key like Stream's. */
async function mockStream(jwk: JsonWebKey): Promise<StreamApi> {
	let n = 0;
	const api: StreamApi = {
		calls: [],
		videos: {},
		gone: new Set(),
		failCopy: 0,
		failSigned: 0,
		emptyDelete: false,
		copies: () =>
			api.calls.filter((c) => c.method === "POST" && c.path.endsWith("/stream/copy")).length,
	};
	const reply = (result: unknown, status = 200) =>
		new Response(JSON.stringify({ success: status < 400, errors: [], result }), { status });
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const url = new URL(String(input));
		const path = url.pathname.replace("/client/v4", "") + url.search;
		const method = init?.method ?? "GET";
		const body = init?.body ? JSON.parse(String(init.body)) : null;
		api.calls.push({ method, path, body });
		if (path.startsWith("/accounts?")) return reply([{ id: "acc1" }]);
		const m = /^\/accounts\/(acc[12])\/stream(?:\/([^/?]+))?(\?.*)?$/.exec(path);
		if (!m) return reply(null, 404);
		const [, , item] = m;
		if (!item) return reply([]);
		if (item === "keys") return reply({ id: "key1", jwk: btoa(JSON.stringify(jwk)) });
		if (item === "copy") {
			if (api.failCopy > 0) {
				api.failCopy--;
				return reply(null, 500);
			}
			const uid = `uid${++n}`;
			api.videos[uid] = { readyToStream: false, status: { state: "downloading" } };
			return reply({ uid });
		}
		if (api.gone.has(item)) return reply(null, 404);
		if (method === "DELETE") {
			api.gone.add(item);
			return api.emptyDelete ? new Response("", { status: 200 }) : reply({});
		}
		if (method === "POST") {
			if (api.failSigned > 0) {
				api.failSigned--;
				return reply(null, 500);
			}
			return reply({});
		}
		return reply({
			...(api.videos[item] ?? { readyToStream: false, status: { state: "queued" } }),
			playback: { hls: `${HLS}/${item}/manifest/video.m3u8` },
		});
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

	const lesson = async () =>
		(await db.select().from(lessons).where(eq(lessons.id, lessonId)).get())!;
	/** The lesson with no Stream copy, and Stream chosen and checked in acc1. */
	async function fresh() {
		await db
			.update(lessons)
			.set({
				videoKey: VIDEO,
				streamUid: null,
				streamStatus: null,
				streamError: null,
				streamKey: null,
				streamAccount: null,
				streamClaim: null,
				streamClaimedAt: null,
				streamCheckedAt: null,
			})
			.where(eq(lessons.id, lessonId));
		await checkStream(streamEnv, db, ownerId);
		await setSetting(db, "video.delivery", "stream", ownerId);
	}
	/** Copies the lesson and has Stream say it's ready. */
	async function readyCopy(): Promise<string> {
		await startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "ready-run" });
		const uid = (await lesson()).streamUid!;
		stream.videos[uid] = { readyToStream: true, status: { state: "ready" } };
		await checkStreamCopy(streamEnv, db, { lessonId, streamUid: uid, checks: 0 });
		return uid;
	}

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
		const [row] = await db
			.insert(lessons)
			.values({
				courseId,
				slug: "streamed",
				position: 1,
				status: "published",
				durationSec: 30,
				originalLocale: "en",
				videoKey: VIDEO,
			})
			.returning();
		lessonId = row.id;
	});

	beforeEach(async () => {
		jobs = fakeQueue();
		streamEnv = {
			...env,
			R2_ACCOUNT_ID: "",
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
		expect(decode(payload)).toEqual({ sub: "uid1", kid: "key1", exp: now / 1000 + 24 * 3600 });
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

	it("checks Stream once, and the signing key never leaves the server", async () => {
		const first = await checkStream(streamEnv, db, ownerId);
		expect(first).toMatchObject({ ok: true, accountId: "acc1", keyId: "key1", error: null });
		await checkStream(streamEnv, db, ownerId);
		expect(stream.calls.filter((c) => c.path.endsWith("/stream/keys"))).toHaveLength(1);
		const settingsJson = await call("/admin/system/export/settings", { cookie: ownerCookie });
		expect(JSON.stringify(await json(settingsJson))).not.toContain("video.stream");
		// The SQL download keeps the row (account, host) but not the key.
		const sqlDump = await (
			await call("/admin/system/export/database", { cookie: ownerCookie })
		).text();
		expect(sqlDump).toContain("'video.stream'");
		expect(sqlDump).toContain('"keyId":null');
		expect(sqlDump).not.toContain(btoa(JSON.stringify(jwk)));
		expect(sqlDump).not.toContain(String(jwk.d));
	});

	it("copies a published video, checks until it's ready, then plays it signed", async () => {
		await fresh();
		expect(await lessonStreamUrl(streamEnv, db, await lesson())).toBeNull();
		expect(
			await startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "run-a" }),
		).toContain("uid1");
		const copy = stream.calls.find((c) => c.path === "/accounts/acc1/stream/copy")!;
		expect(String(copy.body?.url)).toMatch(
			/^https:\/\/academy\.test\/media\/uploads\/one\/video\.mp4\?e=\d+&s=/,
		);
		expect(copy.body?.requireSignedURLs).toBe(true);
		expect(await lesson()).toMatchObject({
			streamUid: "uid1",
			streamStatus: "copying",
			streamKey: VIDEO,
			streamAccount: "acc1",
		});
		expect(jobs.sent.at(-1)).toMatchObject({
			body: { kind: "stream-check", lessonId, streamUid: "uid1", checks: 0 },
			delaySeconds: 60,
		});

		// Still encoding: checks again later, about the same copy.
		await checkStreamCopy(streamEnv, db, { lessonId, streamUid: "uid1", checks: 0 });
		expect(jobs.sent.at(-1)).toMatchObject({
			body: { kind: "stream-check", streamUid: "uid1", checks: 1 },
			delaySeconds: 120,
		});
		stream.videos.uid1 = { readyToStream: true, status: { state: "ready" } };
		expect(
			await checkStreamCopy(streamEnv, db, { lessonId, streamUid: "uid1", checks: 1 }),
		).toBe("Ready on Stream.");
		expect((await getSetting(db, "video.stream")).customerHost).toBe(
			"customer-abc123.cloudflarestream.com",
		);
		expect(await lessonStreamUrl(streamEnv, db, await lesson())).toMatch(
			/^https:\/\/customer-abc123\.cloudflarestream\.com\/[\w-]+\.[\w-]+\.[\w-]+\/manifest\/video\.m3u8$/,
		);
		expect(await streamSummary(db)).toMatchObject({ ready: 1, copying: 0, failed: [] });

		// Back on R2, the same lesson plays from R2; a replaced video too, until it's copied.
		await setSetting(db, "video.delivery", "r2", ownerId);
		expect(await lessonStreamUrl(streamEnv, db, await lesson())).toBeNull();
		await setSetting(db, "video.delivery", "stream", ownerId);
		expect(
			await lessonStreamUrl(streamEnv, db, {
				...(await lesson()),
				videoKey: "uploads/two/v.mp4",
			}),
		).toBeNull();
	});

	it("never copies one video twice when jobs run at once", async () => {
		await fresh();
		const results = await Promise.all([
			startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "run-1" }),
			startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "run-2" }),
		]);
		expect(stream.copies()).toBe(1);
		expect(results.filter((r) => r === "Another job is copying it.")).toHaveLength(1);
		// A copy already under way is followed, not repeated.
		await startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "run-3" });
		expect(stream.copies()).toBe(1);
	});

	it("keeps the UID when a later step fails, so the retry doesn't upload again", async () => {
		await fresh();
		stream.failSigned = 1;
		await expect(
			startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "run-x" }),
		).rejects.toThrow();
		expect(await lesson()).toMatchObject({ streamUid: "uid1", streamStatus: "copying" });
		// The queue retries the same message (same run ID).
		await startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "run-x" });
		expect(stream.copies()).toBe(1);
		expect(jobs.sent.at(-1)?.body).toMatchObject({ kind: "stream-check", streamUid: "uid1" });

		// When the copy call itself fails, the claim waits for that job's retry.
		await fresh();
		stream.failCopy = 1;
		await expect(
			startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "run-y" }),
		).rejects.toThrow();
		expect(
			await startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "run-z" }),
		).toBe("Another job is copying it.");
		await startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "run-y" });
		expect(stream.copies()).toBe(3); // 1 above, then 1 failed and 1 made here
		expect((await lesson()).streamUid).toBe("uid2");
	});

	it("ignores checks about a copy that's since been replaced", async () => {
		await fresh();
		await startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "old" });
		// The video is replaced and copied again: uid2 now.
		await db
			.update(lessons)
			.set({ videoKey: "uploads/two/video.mp4" })
			.where(eq(lessons.id, lessonId));
		await startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "new" });
		expect((await lesson()).streamUid).toBe("uid2");
		stream.videos.uid1 = { readyToStream: true, status: { state: "ready" } };
		expect(
			await checkStreamCopy(streamEnv, db, { lessonId, streamUid: "uid1", checks: 3 }),
		).toMatch(/Nothing to check/);
		stream.videos.uid1 = { readyToStream: false, status: { state: "error" } };
		await checkStreamCopy(streamEnv, db, { lessonId, streamUid: "uid1", checks: 3 });
		expect(await lesson()).toMatchObject({ streamUid: "uid2", streamStatus: "copying" });
		// The old copy was queued for deletion.
		expect(jobs.sent.map((m) => m.body)).toContainEqual(
			expect.objectContaining({
				kind: "stream-delete",
				streamUid: "uid1",
				accountId: "acc1",
			}),
		);
	});

	it("recovers copies that disappear from Stream, and stuck claims", async () => {
		await fresh();
		await startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "gone-run" });
		stream.gone.add("uid1");
		await checkStreamCopy(streamEnv, db, { lessonId, streamUid: "uid1", checks: 0 });
		expect(await lesson()).toMatchObject({ streamUid: null, streamStatus: "failed" });
		expect(await sendExistingToStream(streamEnv, db, ORIGIN)).toBe(1);

		// A ready copy deleted in the Stream dashboard: the hourly job finds it.
		await fresh();
		const uid = await readyCopy();
		stream.gone.add(uid);
		await syncStreamCopies(streamEnv, db);
		expect(await lesson()).toMatchObject({ streamUid: null, streamStatus: "failed" });
		expect(await lessonStreamUrl(streamEnv, db, await lesson())).toBeNull();

		// A job that died after claiming, before Stream gave a UID.
		await db
			.update(lessons)
			.set({
				streamUid: null,
				streamStatus: "copying",
				streamKey: VIDEO,
				streamAccount: "acc1",
				streamClaim: "dead-job",
				streamClaimedAt: new Date(Date.now() - 20 * 60_000),
			})
			.where(eq(lessons.id, lessonId));
		await syncStreamCopies(streamEnv, db);
		expect(await lesson()).toMatchObject({ streamStatus: "failed", streamClaim: null });
	});

	it("stops counting copies from another Stream account", async () => {
		await fresh();
		await readyCopy();
		expect(await lessonStreamUrl(streamEnv, db, await lesson())).not.toBeNull();
		const otherAccount = { ...streamEnv, R2_ACCOUNT_ID: "acc2" } as AppEnv;
		expect(await checkStream(otherAccount, db, ownerId)).toMatchObject({ accountId: "acc2" });
		expect(await lessonStreamUrl(otherAccount, db, await lesson())).toBeNull();
		expect(await streamSummary(db)).toMatchObject({ ready: 0 });
		expect(await sendExistingToStream(otherAccount, db, ORIGIN)).toBe(1);
	});

	it("deletes the Stream copy when the video is replaced or deleted", async () => {
		await fresh();
		await readyCopy();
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
		expect(jobs.sent.map((m) => m.body)).toContainEqual(
			expect.objectContaining({
				kind: "stream-delete",
				streamUid: "uid1",
				accountId: "acc1",
			}),
		);
		expect(await lesson()).toMatchObject({ streamUid: null, streamStatus: null });

		expect(
			await deleteStreamCopy(streamEnv, db, { streamUid: "uid1", accountId: "acc1" }),
		).toContain("Deleted");
		expect(stream.calls.at(-1)).toMatchObject({
			method: "DELETE",
			path: "/accounts/acc1/stream/uid1",
		});
		// Already gone counts as deleted, and so does a 200 with no body.
		expect(
			await deleteStreamCopy(streamEnv, db, { streamUid: "uid1", accountId: "acc1" }),
		).toContain("Deleted");
		stream.emptyDelete = true;
		stream.videos.uid9 = { readyToStream: true, status: { state: "ready" } };
		await expect(deleteVideo(streamEnv, "acc1", "uid9")).resolves.toBeUndefined();
	});

	it("only the Owner chooses Stream, and only with a token", async () => {
		await setSetting(db, "video.delivery", "r2", ownerId);
		const refused = await call("/admin/system/video-delivery", {
			method: "PUT",
			cookie: ownerCookie,
			body: { delivery: "stream" },
		});
		expect(refused.status).toBe(409);
		expect(await json(refused)).toMatchObject({ error: "no_stream_token" });
		expect(
			(
				await call("/admin/system/video-delivery", {
					method: "PUT",
					cookie: ownerCookie,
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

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
	/** How many of the next copy calls, or signed-URL calls, fail (with failStatus, or a 500). */
	failCopy: number;
	failStatus: number;
	failSigned: number;
	/** How many of the next DELETE calls are rate-limited (429). */
	limitDelete: number;
	/** Runs while Stream is accepting a copy, before it answers. */
	onCopy: (() => Promise<void>) | null;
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
		failStatus: 500,
		failSigned: 0,
		limitDelete: 0,
		onCopy: null,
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
		const [, account, item] = m;
		if (!item) return reply([]);
		if (item === "keys")
			return reply({
				id: account === "acc1" ? "key1" : "key2",
				jwk: btoa(JSON.stringify(jwk)),
			});
		if (item === "copy") {
			if (api.failCopy > 0) {
				api.failCopy--;
				return reply(null, api.failStatus);
			}
			await api.onCopy?.();
			const uid = `uid${++n}`;
			api.videos[uid] = { readyToStream: false, status: { state: "downloading" } };
			return reply({ uid });
		}
		if (api.gone.has(item)) return reply(null, 404);
		if (method === "DELETE") {
			if (api.limitDelete > 0) {
				api.limitDelete--;
				return reply(null, 429);
			}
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
				status: "published",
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
		expect(results.filter((r) => r.startsWith("Another job is copying it"))).toHaveLength(1);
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
			noSpeech: true,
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

	it("leaves copies in the old account when the account changes", async () => {
		await fresh();
		const old = await readyCopy();
		const otherAccount = { ...streamEnv, R2_ACCOUNT_ID: "acc2" } as AppEnv;
		await checkStream(otherAccount, db, ownerId);
		await startStreamCopy(otherAccount, db, { lessonId, origin: ORIGIN, runId: "acc2-run" });
		expect(await lesson()).toMatchObject({ streamAccount: "acc2", streamStatus: "copying" });
		expect(jobs.sent.map((m) => m.body)).not.toContainEqual(
			expect.objectContaining({ kind: "stream-delete", streamUid: old }),
		);
		expect(stream.calls.some((c) => c.method === "DELETE")).toBe(false);

		// A failed copy in the account in use does go when the lesson is copied again.
		const failedUid = (await lesson()).streamUid!;
		await db
			.update(lessons)
			.set({ streamStatus: "failed", streamClaim: null })
			.where(eq(lessons.id, lessonId));
		await startStreamCopy(otherAccount, db, { lessonId, origin: ORIGIN, runId: "acc2-again" });
		expect(jobs.sent.map((m) => m.body)).toContainEqual(
			expect.objectContaining({
				kind: "stream-delete",
				streamUid: failedUid,
				accountId: "acc2",
			}),
		);
	});

	it("an old check can't bring back the previous account or key", async () => {
		await fresh();
		await startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "before" });
		const uid = (await lesson()).streamUid!;
		const otherAccount = { ...streamEnv, R2_ACCOUNT_ID: "acc2" } as AppEnv;
		await checkStream(otherAccount, db, ownerId);
		// The check queued in acc1 runs after the switch, and finds its copy ready.
		stream.videos[uid] = { readyToStream: true, status: { state: "ready" } };
		await checkStreamCopy(streamEnv, db, { lessonId, streamUid: uid, checks: 0 });
		expect(await getSetting(db, "video.stream")).toMatchObject({
			accountId: "acc2",
			keyId: "key2",
			customerHost: null,
		});

		// The playback host, if lost while a copy became ready, comes back with the hourly job.
		await fresh();
		await readyCopy();
		const s = await getSetting(db, "video.stream");
		await setSetting(db, "video.stream", { ...s, customerHost: null }, ownerId);
		await syncStreamCopies(streamEnv, db);
		expect(await getSetting(db, "video.stream")).toMatchObject({
			accountId: "acc1",
			keyId: "key1",
			customerHost: "customer-abc123.cloudflarestream.com",
		});
	});

	it("tries again when Stream rate-limits a copy or a delete", async () => {
		await fresh();
		stream.failCopy = 1;
		stream.failStatus = 429;
		await expect(
			startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "limited" }),
		).rejects.toThrow();
		// Not marked failed: the same job carries on when the queue retries it.
		expect(await lesson()).toMatchObject({ streamStatus: "copying", streamClaim: "limited" });
		await startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "limited" });
		expect(await lesson()).toMatchObject({ streamStatus: "copying" });
		expect((await lesson()).streamUid).toMatch(/^uid\d+$/);

		stream.videos.uid50 = { readyToStream: true, status: { state: "ready" } };
		stream.limitDelete = 1;
		await expect(
			deleteStreamCopy(streamEnv, db, { streamUid: "uid50", accountId: "acc1" }),
		).rejects.toThrow();
		expect(stream.gone.has("uid50")).toBe(false);
		expect(
			await deleteStreamCopy(streamEnv, db, { streamUid: "uid50", accountId: "acc1" }),
		).toContain("Deleted");
	});

	it("a copy retried after an account switch is recorded in the new account", async () => {
		await fresh();
		stream.failCopy = 1;
		stream.failStatus = 429;
		await expect(
			startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "switched" }),
		).rejects.toThrow();
		expect(await lesson()).toMatchObject({ streamAccount: "acc1", streamClaim: "switched" });
		// The owner switches accounts before the queue retries the job.
		const otherAccount = { ...streamEnv, R2_ACCOUNT_ID: "acc2" } as AppEnv;
		await checkStream(otherAccount, db, ownerId);
		await startStreamCopy(otherAccount, db, { lessonId, origin: ORIGIN, runId: "switched" });
		const copied = stream.calls.filter((c) => c.path.endsWith("/stream/copy"));
		expect(copied.at(-1)?.path).toBe("/accounts/acc2/stream/copy");
		const uid = (await lesson()).streamUid!;
		expect(await lesson()).toMatchObject({ streamAccount: "acc2", streamStatus: "copying" });
		// Its check looks in acc2, where the copy is, and finds it.
		stream.videos[uid] = { readyToStream: true, status: { state: "ready" } };
		expect(
			await checkStreamCopy(otherAccount, db, { lessonId, streamUid: uid, checks: 0 }),
		).toBe("Ready on Stream.");
		expect(stream.calls.at(-1)?.path).toBe(`/accounts/acc2/stream/${uid}`);
	});

	it("drops a copy whose video was replaced while Stream was accepting it", async () => {
		// The lesson's video changes between the claim and Stream's answer.
		await fresh();
		stream.onCopy = async () => {
			stream.onCopy = null;
			await db
				.update(lessons)
				.set({ videoKey: "uploads/race/video.mp4" })
				.where(eq(lessons.id, lessonId));
		};
		expect(
			await startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "race" }),
		).toMatch(/changed while copying/);
		const dropped = jobs.sent.at(-1)?.body;
		expect(dropped).toMatchObject({ kind: "stream-delete", accountId: "acc1" });
		expect((await lesson()).streamUid).toBeNull();

		// Replaced by a draft upload while copying: publishing forgets the claim.
		await fresh();
		const [upload] = await db
			.insert(uploads)
			.values({
				courseId,
				status: "ready",
				folder: "draft",
				manifest: {
					folder: "draft",
					originalLocale: "en",
					video: "video.mp4",
					poster: null,
					storyboard: null,
					audio: {},
					captions: {},
					chapters: [],
					files: [{ path: "video.mp4", size: 1 }],
				},
			})
			.returning();
		stream.onCopy = async () => {
			stream.onCopy = null;
			const replaced = await publishUpload(streamEnv, db, upload.id, {
				title: "Draft",
				courseId,
				position: "last",
				status: "draft",
				chapters: [],
				replaceLessonId: lessonId,
				noSpeech: true,
			});
			expect(replaced.ok).toBe(true);
		};
		await startStreamCopy(streamEnv, db, { lessonId, origin: ORIGIN, runId: "draft-race" });
		const after = await lesson();
		expect(after).toMatchObject({ status: "draft", streamUid: null, streamStatus: null });
		const uid = `uid${stream.copies()}`;
		expect(jobs.sent.map((m) => m.body)).toContainEqual(
			expect.objectContaining({ kind: "stream-delete", streamUid: uid }),
		);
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

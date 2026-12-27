import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { coanimatorPrompt, folderName } from "../app/lib/coanimator-prompt";
import { courses, courseTranslations, lessonTranslations, uploads } from "../db/schema";
import { LOCALES } from "../locales";
import { checkFolder } from "../public/tools/check-video-folder.mjs";
import { getDb } from "../server/db";
import type { AppEnv } from "../server/env";
import type { JobMessage } from "../server/jobs";
import { analyzeFolder } from "../server/lib/folder";
import { parseLessonDetails } from "../server/lib/lesson-details";
import { cuesFromWords, joinPieces, type SpeechResult } from "../server/lib/speech";
import { cleanCues, formatVtt, parseVtt } from "../server/lib/vtt";
import { captionProgress, makeCaptions, queueCaptions } from "../server/services/captions";
import { getLesson } from "../server/services/catalog";
import {
	fileKey,
	finishUpload,
	getUpload,
	lessonsWithoutSpeech,
	patchManifest,
	publishUpload,
	startUpload,
} from "../server/services/uploads";
import { call, json, signIn } from "./helpers";

const db = getDb(env.DB);
const text = (value: string) => new TextEncoder().encode(value);

/** Words one second apart, as the model answers them. */
const heard = (words: string[], start = 0): SpeechResult => ({
	segments: [
		{
			start,
			end: start + words.length,
			text: words.map((w) => ` ${w}`).join(""),
			words: words.map((w, i) => ({
				word: ` ${w}`,
				start: start + i,
				end: start + i + 0.7,
			})),
		},
	],
});

describe("captions from speech", () => {
	it("joins overlapping pieces without losing or repeating a word", () => {
		const pieces = [
			{ path: "speech/000.m4a", size: 1, start: 0, from: 0, to: 10 },
			{ path: "speech/001.m4a", size: 1, start: 8, from: 10, to: 20 },
		];
		const all = Array.from({ length: 20 }, (_, i) => `word${i}`);
		const words = joinPieces(pieces, [heard(all.slice(0, 12)), heard(all.slice(8))]);
		expect(words.map((w) => w.text.trim())).toEqual(all);
		expect(words.at(-1)?.start).toBe(19);
	});

	it("breaks lines at sentences and pauses, in time order", () => {
		const cues = cuesFromWords([
			{ text: " Welcome", start: 0, end: 0.4 },
			{ text: " to", start: 0.4, end: 0.6 },
			{ text: " the", start: 0.6, end: 0.8 },
			{ text: " academy", start: 0.8, end: 1.3 },
			{ text: " today.", start: 1.3, end: 1.8 },
			{ text: " First", start: 1.9, end: 2.2 },
			{ text: " topic", start: 2.2, end: 2.6 },
			{ text: " Next", start: 5, end: 5.3 },
		]);
		expect(cues.map((c) => c.text)).toEqual([
			"Welcome to the academy today.",
			"First topic",
			"Next",
		]);
		for (const [i, c] of cues.entries()) {
			expect(c.end).toBeGreaterThan(c.start);
			if (i) expect(c.start).toBeGreaterThanOrEqual(cues[i - 1].end);
		}
	});

	it("ignores words made up for silence", () => {
		const piece = { path: "speech/000.m4a", size: 1, start: 0, from: 0, to: 10 };
		const made = heard(["Thank", "you."]);
		made.segments![0].no_speech_prob = 0.9;
		made.segments![0].avg_logprob = -1.4;
		expect(joinPieces([piece], [made])).toEqual([]);
	});

	it("writes captions that read back the same, whatever is typed", () => {
		const cues = cleanCues([
			{ start: 3, end: 5, text: " second <b>&amp;</b> --> line " },
			{ start: 0, end: 2, text: "first\n\nwith a gap" },
			{ start: 6, end: 7, text: "   " },
			{ start: "x", end: 7, text: "no time" },
			null,
		]);
		expect(cues.map((c) => c.start)).toEqual([0, 3]);
		const back = parseVtt(formatVtt(cues));
		expect(back).toHaveLength(2);
		expect(back.map((c) => [c.start, c.end])).toEqual([
			[0, 2],
			[3, 5],
		]);
		expect(back[1].text).toContain("<b>&amp;</b>");
	});
});

describe("lesson.json", () => {
	it("reads titles and chapters, and leaves out what it can't use", () => {
		const d = parseLessonDetails(
			JSON.stringify({
				title: { en: "News", ES: "Novedades", xx: "?" },
				chapters: [
					{ start: 9, title: { en: "Later" } },
					{ start: 0, image: "chapters/a.webp", title: { en: "Intro", es: "Inicio" } },
					{ start: "soon", title: { en: "Bad" } },
				],
			}),
			LOCALES,
		);
		expect(d?.title).toEqual({ en: "News", es: "Novedades" });
		expect(d?.chapters.map((c) => [c.startSec, c.image])).toEqual([
			[0, "chapters/a.webp"],
			[9, null],
		]);
		expect(parseLessonDetails("not json", LOCALES)).toBeNull();
		expect(parseLessonDetails("[]", LOCALES)).toBeNull();
	});
});

describe("CoAnimator prompt and folder check", () => {
	const VTT = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello\n";
	const mp4 = text("\0\0\0\x20ftypisom");
	const webp = text("RIFF0000WEBP");
	const folder = () =>
		new Map<string, Uint8Array>([
			["news.mp4", mp4],
			["captions/en.vtt", text(VTT)],
			["captions/es.vtt", text(VTT.replace("Hello", "Hola"))],
			["audio/es.m4a", mp4],
			["chapters/01-intro.webp", webp],
			["poster.webp", webp],
			["storyboard.webp", webp],
			[
				"lesson.json",
				text(
					JSON.stringify({
						title: { en: "News", es: "Novedades" },
						chapters: [
							{
								start: 0,
								image: "chapters/01-intro.webp",
								title: { en: "Intro", es: "Inicio" },
							},
						],
					}),
				),
			],
		]);
	const languages = ["en", "es"];
	const check = (files: Map<string, Uint8Array>) =>
		checkFolder(files, { original: "en", languages }) as { errors: string[] };
	const academy = (files: Map<string, Uint8Array>) =>
		analyzeFolder(
			[...files].map(([path, bytes]) => ({ path: `news/${path}`, size: bytes.length })),
			{ originalLocale: "en", supportedLocales: LOCALES },
		);

	it("accepts a folder that the academy accepts", () => {
		expect(check(folder()).errors).toEqual([]);
		expect(academy(folder()).problems).toEqual([]);
		expect(academy(folder()).ignored).toEqual([]);
	});

	it.each([
		["a wrong name", (f: Map<string, Uint8Array>) => f.set("subtitles/en.vtt", text(VTT))],
		["no video", (f: Map<string, Uint8Array>) => f.delete("news.mp4")],
		["a second video", (f: Map<string, Uint8Array>) => f.set("again.mp4", mp4)],
		["an empty file", (f: Map<string, Uint8Array>) => f.set("poster.webp", new Uint8Array())],
		["a missing language", (f: Map<string, Uint8Array>) => f.delete("captions/es.vtt")],
		[
			"a missing line",
			(f: Map<string, Uint8Array>) => f.set("captions/es.vtt", text("WEBVTT")),
		],
		[
			"a missing chapter picture",
			(f: Map<string, Uint8Array>) => f.delete("chapters/01-intro.webp"),
		],
		["broken JSON", (f: Map<string, Uint8Array>) => f.set("lesson.json", text("{"))],
		["a video that isn't one", (f: Map<string, Uint8Array>) => f.set("news.mp4", webp)],
	])("finds %s", (_name, change) => {
		const files = folder();
		change(files);
		expect(check(files).errors.length).toBeGreaterThan(0);
	});

	it("the prompt names every file, link and language, and avoids paid voices", () => {
		const input = {
			title: "What's new: July",
			folder: "What's new",
			durationSec: 75,
			original: "en",
			languages: ["es", "hi"],
			voices: false,
			videoUrl: "https://a.test/media/v.mp4?sig=1",
			captions: { en: "https://a.test/media/en.vtt?sig=2" },
			audio: {},
			titles: {},
			chapters: [],
			expiresAt: Date.UTC(2026, 11, 27, 10, 0),
			checkerUrl: "https://a.test/tools/check-video-folder.mjs",
			reviewUrl: "https://a.test/admin/uploads/u",
		};
		const prompt = coanimatorPrompt(input);
		for (const part of [
			input.videoUrl,
			input.captions.en,
			input.checkerUrl,
			input.reviewUrl,
			"what-s-new/",
			"captions/hi.vtt",
			"--original en --languages en,es,hi",
			"27 December 2026",
			"Don't make translated voices",
		])
			expect(prompt).toContain(part);
		expect(prompt).not.toContain("audio/es.m4a");
		expect(coanimatorPrompt({ ...input, voices: true })).toContain("audio/es.m4a");
		// What it has already goes along, or the new folder would come back without it.
		const more = coanimatorPrompt({
			...input,
			audio: { he: "https://a.test/media/he.m4a?sig=3" },
			titles: { he: "מה חדש" },
		});
		for (const part of ["he.m4a?sig=3", "audio/he.m4a", "Hebrew title: מה חדש", "en,he,es,hi"])
			expect(more).toContain(part);
		expect(folderName("../../Año nuevo?")).toBe("ano-nuevo");
		expect(folderName("???")).toBe("video");
	});
});

describe("captions made after an upload", () => {
	let courseId = "";
	let owner = "";
	let sent: JobMessage[] = [];
	let asked: Record<string, unknown>[] = [];
	let answer: (n: number) => SpeechResult | Error = () => heard(["Hello", "there."]);

	const fake = {
		...env,
		JOBS: { send: async (m: JobMessage) => void sent.push(m) },
		AI: {
			run: async (_model: string, input: Record<string, unknown>) => {
				asked.push(input);
				const r = answer(asked.length - 1);
				if (r instanceof Error) throw r;
				return r;
			},
		},
	} as unknown as AppEnv;

	beforeAll(async () => {
		owner = await signIn("captions-admin@academy.test");
		await env.DB.prepare(
			"UPDATE users SET role = 'admin' WHERE email = 'captions-admin@academy.test'",
		).run();
		const [course] = await db
			.insert(courses)
			.values({ slug: "captions", originalLocale: "en", position: 90, visibility: "public" })
			.returning();
		courseId = course.id;
		await db
			.insert(courseTranslations)
			.values({ courseId, locale: "en", title: "Captions course" });
	});

	/** An uploaded MP4, with its sound in `count` pieces of 10 seconds. */
	async function upload(count: number, extra: Record<string, Uint8Array> = {}) {
		sent = [];
		asked = [];
		const files = { "talk.mp4": new Uint8Array(100), ...extra };
		const started = await startUpload(fake, db, {
			courseId,
			files: Object.entries(files).map(([path, b]) => ({ path, size: b.length })),
			userId: null as never,
			speech: {
				problem: count ? null : "no_sound",
				pieces: Array.from({ length: count }, (_, i) => ({
					size: 50,
					start: Math.max(0, i * 10 - 2),
					from: i * 10,
					to: i * 10 + 10,
				})),
			},
		});
		if (!started.ok) throw new Error(started.error);
		const id = started.uploadId;
		for (const t of started.targets)
			await env.FILES.put(
				fileKey(id, t.path),
				files[t.path as keyof typeof files] ?? new Uint8Array(50),
			);
		const done = await finishUpload(fake, db, id, { durationSec: count * 10 });
		if (!done.ok) throw new Error("missing files");
		return id;
	}
	const get = async (id: string) => (await getUpload(db, id))!;
	const progress = async (id: string) => captionProgress((await get(id)).manifest);
	const publish = (id: string, more = {}) =>
		publishUpload(fake, db, id, {
			title: "Talk",
			courseId,
			position: "last",
			status: "published",
			chapters: [],
			...more,
		});

	it("writes down every piece, a few per run, then cleans up", async () => {
		const id = await upload(4);
		await queueCaptions(fake, db, id);
		expect(sent).toHaveLength(1);
		expect(await publish(id)).toEqual({ ok: false, error: "captions_in_progress" });
		answer = (n) => heard([`part${n}.`], n ? 4 : 1);

		await makeCaptions(fake, db, id);
		expect(await progress(id)).toMatchObject({ status: "working", done: 3, total: 4 });
		expect(sent).toHaveLength(2);
		await makeCaptions(fake, db, id);
		expect(await progress(id)).toMatchObject({ status: "done", done: 4 });
		expect(asked).toHaveLength(4);
		expect(asked[0]).toMatchObject({ language: "en", condition_on_previous_text: true });
		expect(String(asked[0].initial_prompt)).toContain("Captions course");

		const m = (await get(id)).manifest;
		expect(m.captions).toEqual({ en: "captions/en.vtt" });
		expect(m.files.map((f) => f.path)).toEqual(["talk.mp4", "captions/en.vtt"]);
		const vtt = await (await env.FILES.get(fileKey(id, "captions/en.vtt")))!.text();
		expect(parseVtt(vtt).map((c) => c.text)).toEqual(["part0.", "part1.", "part2.", "part3."]);
		const left = await env.FILES.list({ prefix: fileKey(id, "speech/") });
		expect(left.objects).toEqual([]);
		// The same message again changes nothing.
		expect(await makeCaptions(fake, db, id)).toBe("No captions to make.");
		expect((await publish(id)).ok).toBe(true);
	});

	it("listens again when the model gets stuck on one line", async () => {
		const id = await upload(1);
		await queueCaptions(fake, db, id);
		const line = heard(["Thanks", "for", "watching."]).segments![0];
		answer = (n) => (n ? heard(["Real", "words."]) : { segments: [line, line, line] });
		await makeCaptions(fake, db, id);
		expect(asked.map((a) => a.condition_on_previous_text)).toEqual([true, false]);
		const vtt = await (await env.FILES.get(fileKey(id, "captions/en.vtt")))!.text();
		expect(parseVtt(vtt).map((c) => c.text)).toEqual(["Real words."]);
	});

	it("continues where it stopped when the model fails once", async () => {
		const id = await upload(2);
		await queueCaptions(fake, db, id);
		answer = (n) => (n === 1 ? new Error("3043: Internal server error") : heard(["Fine."], 3));
		await expect(makeCaptions(fake, db, id, 1)).rejects.toThrow("3043");
		expect(await progress(id)).toMatchObject({ status: "working", done: 1, canRetry: false });
		await makeCaptions(fake, db, id, 2);
		expect(asked).toHaveLength(3);
		expect((await progress(id)).status).toBe("done");
	});

	it("says why it can't, and can be tried again", async () => {
		const id = await upload(1);
		await queueCaptions(fake, db, id);
		answer = () => new Error("4006: you have used up your daily free allocation of neurons");
		await makeCaptions(fake, db, id, 1);
		expect(await progress(id)).toMatchObject({ status: "failed", canRetry: true });
		expect((await progress(id)).error).toContain("Try again tomorrow");
		expect(await publish(id)).toEqual({ ok: false, error: "captions_needed" });

		await queueCaptions(fake, db, id);
		answer = () => new Error("timeout");
		await expect(makeCaptions(fake, db, id, 4)).rejects.toThrow("timeout");
		expect((await progress(id)).status).toBe("failed");
		answer = () => heard(["Now", "it", "works."]);
		await queueCaptions(fake, db, id);
		await makeCaptions(fake, db, id, 1);
		expect((await progress(id)).status).toBe("done");
	});

	it("explains that captions are off in local development", async () => {
		const id = await upload(1);
		await queueCaptions(fake, db, id);
		await makeCaptions({ ...env, JOBS: fake.JOBS } as AppEnv, db, id, 1);
		expect((await progress(id)).error).toContain("ACADEMY_AI=1");
	});

	it("can be started again after going quiet, and leaves captions written meanwhile", async () => {
		const id = await upload(1);
		await queueCaptions(fake, db, id);
		const url = `/admin/uploads/${id}/captions`;
		const mine = { cues: [{ start: 0, end: 2, text: "Mine" }] };
		const early = await call(`${url}/en`, { method: "PUT", cookie: owner, body: mine });
		expect(early.status).toBe(409);
		await patchManifest(db, id, { "$.speech.at": Date.now() - 11 * 60_000 });
		expect(await json(await call(url, { cookie: owner }))).toMatchObject({
			status: "failed",
			canRetry: true,
		});
		const saved = await call(`${url}/en`, { method: "PUT", cookie: owner, body: mine });
		expect(saved.status).toBe(200);
		expect(await makeCaptions(fake, db, id)).toBe("No captions to make.");
		const kept = await json(await call(`${url}/en`, { cookie: owner }));
		expect(kept.cues.map((c: { text: string }) => c.text)).toEqual(["Mine"]);
	});

	it("a video where nobody speaks can go without captions, but only if someone says so", async () => {
		const id = await upload(1);
		await queueCaptions(fake, db, id);
		answer = () => ({ segments: [] });
		await makeCaptions(fake, db, id);
		expect((await progress(id)).status).toBe("silent");
		expect(await publish(id, { status: "draft" })).toEqual({
			ok: false,
			error: "captions_needed",
		});
		const done = await publish(id, { noSpeech: true });
		expect(done.ok && (await lessonsWithoutSpeech(db))).toContain(done.ok && done.lessonId);

		const mute = await upload(0);
		expect(await progress(mute)).toMatchObject({
			status: "none",
			error: "This video has no sound.",
			canRetry: false,
		});
	});

	it("an edit reaches the published lesson at once", async () => {
		const id = await upload(1);
		await queueCaptions(fake, db, id);
		answer = () => heard(["Welcome", "to", "your", "GBT."]);
		await makeCaptions(fake, db, id);
		const done = await publish(id);
		if (!done.ok) throw new Error(done.error);
		const url = `/admin/uploads/${id}/captions/en`;
		const { cues } = await json(await call(url, { cookie: owner }));
		cues[0].text = "Welcome to YourGPT.";

		const learner = await signIn("captions-learner@academy.test");
		const refused = await call(url, { method: "PUT", cookie: learner, body: { cues } });
		expect(refused.status).toBe(403);
		expect((await call(url, { method: "PUT", cookie: owner, body: { cues } })).status).toBe(
			200,
		);
		const lesson = await getLesson(db, done.lessonId, "en");
		expect(lesson?.transcripts.en[0].t).toBe("Welcome to YourGPT.");
		expect(lesson?.title).toBe("Talk");

		const empty = await call(url, { method: "PUT", cookie: owner, body: { cues: [] } });
		expect(empty.status).toBe(400);
		const odd = await call(url.replace("/en", "/xx"), {
			method: "PUT",
			cookie: owner,
			body: { cues },
		});
		expect(odd.status).toBe(400);
	});

	it("lesson.json gives the other languages their titles, once", async () => {
		const id = await upload(0, {
			"captions/en.vtt": text("WEBVTT\n\n00:00.000 --> 00:02.000\nHi\n"),
			"lesson.json": text(JSON.stringify({ title: { en: "x", es: "Charla" } })),
		});
		expect((await progress(id)).status).toBe("given");
		const done = await publish(id);
		if (!done.ok) throw new Error(done.error);
		const spanish = () =>
			db
				.select()
				.from(lessonTranslations)
				.where(
					and(
						eq(lessonTranslations.lessonId, done.lessonId),
						eq(lessonTranslations.locale, "es"),
					),
				)
				.get();
		expect((await spanish())?.title).toBe("Charla");
		await db
			.update(lessonTranslations)
			.set({ title: "La charla" })
			.where(eq(lessonTranslations.locale, "es"));
		expect((await publish(id)).ok).toBe(true);
		expect((await spanish())?.title).toBe("La charla");
	});

	it("refuses sound that can't be right", async () => {
		const start = (pieces: unknown[]) =>
			call("/admin/uploads", {
				cookie: owner,
				body: {
					courseId,
					folder: "talk",
					files: [{ path: "talk.mp4", size: 10 }],
					speech: { pieces },
				},
			});
		const good = { size: 10, start: 0, from: 0, to: 5 };
		for (const pieces of [
			[{ ...good, size: 50 * 1024 * 1024 }],
			[{ ...good, to: -1 }],
			Array.from({ length: 500 }, () => good),
			[null],
		]) {
			const res = await start(pieces);
			expect(res.status).toBe(200);
			const { uploadId, targets } = await json(res);
			expect(targets).toHaveLength(1);
			expect((await progress(uploadId)).status).toBe("none");
			await db.delete(uploads).where(eq(uploads.id, uploadId));
		}
	});
});

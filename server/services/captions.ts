/**
 * Captions made from a video's own sound, and edited by hand.
 *
 * When a video comes without captions, the browser sends its sound along in pieces of a few
 * minutes. A queue job has Workers AI write down each piece, joins them into
 * captions/<original>.vtt, and deletes the pieces. The tutor, search and transcript read that
 * file like any other captions. Nothing is translated here.
 */
import { eq } from "drizzle-orm";
import { lessons, lessonTranslations } from "../../db/schema";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { toBase64 } from "../lib/crypto";
import { getSetting } from "../lib/settings";
import {
	cuesFromWords,
	isStuck,
	joinPieces,
	type SpeechPiece,
	type SpeechResult,
} from "../lib/speech";
import { type Cue, formatVtt, parseVtt, transcriptFromCues } from "../lib/vtt";
import { courseTitle, uploadReady } from "./email-events";
import {
	deleteSpeech,
	fileKey,
	getUpload,
	isLost,
	isMaking,
	patchManifest,
	type SpeechState,
	type StoredManifest,
	setLessonMedia,
} from "./uploads";

const MODEL = "@cf/openai/whisper-large-v3-turbo";
/** Pieces per run: a long video takes several short runs, so other jobs aren't kept waiting. */
const AT_ONCE = 3;
/** The queue tries a message 4 times in all (max_retries in wrangler.jsonc). */
const LAST_ATTEMPT = 4;

type Upload = NonNullable<Awaited<ReturnType<typeof getUpload>>>;

const resultKey = (id: string, piece: SpeechPiece) =>
	fileKey(id, piece.path.replace(/\.\w+$/, ".json"));

/** Problems that trying again won't fix, in words for the admin. Null: worth another try. */
export function lastingProblem(error: unknown): string | null {
	const text = error instanceof Error ? error.message : String(error);
	if (/\b(3036|4006)\b|daily free allocation|neurons/i.test(text))
		return "Your Cloudflare account has used up today's free Workers AI allowance. Try again tomorrow, or use the Workers Paid plan.";
	if (/run remotely|remote bindings?|not supported.*local/i.test(text))
		return "Captions are made on Cloudflare, so they're off in local development. Sign in with `npx wrangler login` and start with `ACADEMY_AI=1 npm run dev`.";
	return null;
}

export interface CaptionProgress {
	status: SpeechState["status"];
	done: number;
	total: number;
	error: string | null;
	/** Another try can be started. */
	canRetry: boolean;
}

export function captionProgress(m: StoredManifest): CaptionProgress {
	const s = m.speech;
	const lost = isLost(m);
	return {
		status: lost ? "failed" : (s?.status ?? "given"),
		done: s?.done ?? 0,
		total: s?.pieces.length ?? 0,
		error: lost ? "Cloudflare didn't answer for 10 minutes." : (s?.error ?? null),
		canRetry: Boolean(s?.pieces.length) && (lost || s?.status === "failed"),
	};
}

/** Puts the captions job in the queue, for a new upload or for another try. */
export async function queueCaptions(env: AppEnv, db: Db, uploadId: string): Promise<void> {
	await patchManifest(db, uploadId, {
		"$.speech.status": "waiting",
		"$.speech.error": null,
		"$.speech.at": Date.now(),
	});
	await env.JOBS.send({
		kind: "captions-make",
		uploadId,
		runId: crypto.randomUUID(),
		queuedAt: Date.now(),
	});
}

async function transcribe(
	env: AppEnv,
	upload: Upload,
	piece: SpeechPiece,
	names: string,
): Promise<void> {
	const sound = await env.FILES.get(fileKey(upload.id, piece.path));
	if (!sound) throw new Error(`${piece.path} is missing.`);
	const audio = toBase64(await sound.arrayBuffer());
	const listen = (keepContext: boolean) =>
		env.AI.run(MODEL, {
			audio,
			language: upload.originalLocale,
			// Skips music and silence, where the model makes up words.
			vad_filter: true,
			// Without what came before, it drops punctuation for minutes at a time and forgets names.
			condition_on_previous_text: keepContext,
			// Names it should spell right.
			initial_prompt: names,
		} as never) as Promise<SpeechResult>;
	let heard = await listen(true);
	// What came before is also what it gets stuck on.
	if (isStuck(heard)) heard = await listen(false);
	await env.FILES.put(
		resultKey(upload.id, piece),
		JSON.stringify({ segments: heard?.segments ?? [] }),
	);
}

/** The queue job. Handles a few pieces, then queues itself again until every piece is done. */
export async function makeCaptions(
	env: AppEnv,
	db: Db,
	uploadId: string,
	attempt = 1,
): Promise<string> {
	const upload = await getUpload(db, uploadId);
	const speech = upload?.manifest.speech;
	if (!upload || !speech || !isMaking(upload.manifest)) return "No captions to make.";
	const { pieces } = speech;
	const finish = async (status: "done" | "silent" | "failed", error: string | null = null) => {
		await patchManifest(db, uploadId, {
			"$.speech.status": status,
			"$.speech.error": error,
			"$.speech.at": Date.now(),
		});
		await uploadReady(env, db, upload);
	};
	try {
		const list = await env.FILES.list({ prefix: fileKey(uploadId, "speech/") });
		const have = new Set(list.objects.map((o) => o.key));
		const todo = pieces.filter((p) => !have.has(resultKey(uploadId, p)));
		if (todo.length) {
			const now = todo.slice(0, AT_ONCE);
			await patchManifest(db, uploadId, {
				"$.speech.status": "working",
				"$.speech.at": Date.now(),
			});
			const academy = await getSetting(db, "academy");
			const course = upload.courseId
				? await courseTitle(db, upload.courseId, upload.originalLocale)
				: "";
			const names = [academy.name, course, upload.folder.replace(/[-_]+/g, " ")]
				.filter(Boolean)
				.join(". ")
				.slice(0, 400);
			const tried = await Promise.allSettled(
				now.map((p) => transcribe(env, upload, p, names)),
			);
			const failed = tried.find((t) => t.status === "rejected");
			const done =
				pieces.length - todo.length + tried.filter((t) => t.status === "fulfilled").length;
			await patchManifest(db, uploadId, {
				"$.speech.done": done,
				"$.speech.at": Date.now(),
			});
			if (failed) throw failed.reason;
			if (done < pieces.length) {
				await env.JOBS.send({
					kind: "captions-make",
					uploadId,
					runId: crypto.randomUUID(),
					queuedAt: Date.now(),
				});
				return `Wrote down ${done} of ${pieces.length} parts.`;
			}
		}
		const results: SpeechResult[] = [];
		for (const p of pieces) {
			const saved = await env.FILES.get(resultKey(uploadId, p));
			if (!saved) throw new Error(`The text of ${p.path} is missing.`);
			results.push(await saved.json<SpeechResult>());
		}
		const cues = cuesFromWords(joinPieces(pieces, results));
		// A message can arrive twice: the other run may have finished, and the admin started editing.
		const fresh = await getUpload(db, uploadId);
		if (!fresh || !isMaking(fresh.manifest)) return "Already made.";
		if (!cues.length) {
			await finish("silent");
			return "No speech found.";
		}
		await saveCaptions(env, db, fresh, upload.originalLocale, cues);
		await finish("done");
		await deleteSpeech(env, uploadId);
		return `Made ${cues.length} caption lines.`;
	} catch (error) {
		const lasting = env.AI
			? lastingProblem(error)
			: "Workers AI isn't connected. Deploy the academy again to add it.";
		if (lasting || attempt >= LAST_ATTEMPT) {
			await finish("failed", lasting ?? "Cloudflare's speech to text didn't answer.");
			if (lasting) return lasting;
		} else {
			await patchManifest(db, uploadId, {
				"$.speech.error": "Cloudflare's speech to text didn't answer. Trying again.",
				"$.speech.at": Date.now(),
			});
		}
		throw error;
	}
}

export async function readCaptions(env: AppEnv, upload: Upload, locale: string): Promise<Cue[]> {
	const path = upload.manifest.captions[locale];
	const file = path ? await env.FILES.get(fileKey(upload.id, path)) : null;
	return file ? parseVtt(await file.text()) : [];
}

/** Writes one language's captions, for the review page and for the lesson if there is one. */
export async function saveCaptions(
	env: AppEnv,
	db: Db,
	upload: Upload,
	locale: string,
	cues: Cue[],
): Promise<void> {
	const m = upload.manifest;
	const path = m.captions[locale] ?? `captions/${locale}.vtt`;
	const key = fileKey(upload.id, path);
	const file = new TextEncoder().encode(formatVtt(cues));
	await env.FILES.put(key, file, { httpMetadata: { contentType: "text/vtt; charset=utf-8" } });
	const index = m.files.findIndex((f) => f.path === path);
	await patchManifest(db, upload.id, {
		[`$.captions.${locale}`]: path,
		...(index >= 0
			? { [`$.files[${index}].size`]: file.byteLength }
			: {
					"$.files[#]": { path, size: file.byteLength },
					"$.fileCount": m.fileCount + 1,
				}),
		// Written by hand after the job failed: if it still comes back, it leaves these alone.
		...(locale === upload.originalLocale && m.speech && m.speech.status !== "done"
			? { "$.speech.status": "given", "$.speech.error": null }
			: {}),
	});

	const lesson = await db
		.select({ id: lessons.id })
		.from(lessons)
		.where(eq(lessons.uploadId, upload.id))
		.get();
	if (!lesson) return;
	const transcript = transcriptFromCues(cues);
	await db
		.insert(lessonTranslations)
		.values({ lessonId: lesson.id, locale, title: "", transcript })
		.onConflictDoUpdate({
			target: [lessonTranslations.lessonId, lessonTranslations.locale],
			set: { transcript },
		});
	await setLessonMedia(db, lesson.id, "captions", locale, key, file.byteLength);
}

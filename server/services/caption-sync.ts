/**
 * Sends each published video's captions to the YourGPT chatbot's knowledge, as training text,
 * so the tutor answers from them. Needs YOURGPT_API_KEY and the chatbot's project UID.
 * API: POST https://api.yourgpt.ai/chatbot/v1/createProjectText (updateProjectText to refresh).
 */
import { and, eq } from "drizzle-orm";
import { captionSyncs, lessonMedia, lessons, lessonTranslations } from "../../db/schema";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { getSetting } from "../lib/settings";
import { parseVtt, plainText } from "../lib/vtt";

const API = "https://api.yourgpt.ai/chatbot/v1";

async function call(env: AppEnv, path: string, body: Record<string, unknown>) {
	const res = await fetch(`${API}${path}`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${env.YOURGPT_API_KEY}`,
			"content-type": "application/json",
		},
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(20_000),
	});
	const data = (await res.json().catch(() => ({}))) as {
		type?: string;
		message?: string;
		data?: { id?: number };
	};
	if (!res.ok || (data.type && data.type !== "RXSUCCESS")) {
		throw new Error(`YourGPT ${path} answered ${res.status}: ${data.message ?? "no message"}`);
	}
	return data;
}

/** Syncs one lesson's captions in every language. Returns how many languages were sent. */
export async function syncLessonCaptions(env: AppEnv, db: Db, lessonId: string): Promise<number> {
	const tutor = await getSetting(db, "tutor");
	if (!env.YOURGPT_API_KEY || !tutor.projectUid) return 0;
	const lesson = await db.select().from(lessons).where(eq(lessons.id, lessonId)).get();
	if (lesson?.status !== "published") return 0;
	const captions = await db
		.select()
		.from(lessonMedia)
		.where(and(eq(lessonMedia.lessonId, lessonId), eq(lessonMedia.kind, "captions")))
		.all();
	const titles = await db
		.select()
		.from(lessonTranslations)
		.where(eq(lessonTranslations.lessonId, lessonId))
		.all();
	const baseTitle = titles.find((t) => t.locale === lesson.originalLocale)?.title || lesson.slug;
	let sent = 0;
	for (const cap of captions) {
		const locale = cap.locale ?? lesson.originalLocale;
		const obj = await env.FILES.get(cap.key);
		if (!obj) continue;
		const text = plainText(parseVtt(await obj.text()));
		const title = titles.find((t) => t.locale === locale)?.title || baseTitle;
		const shortText = `${title} (${locale}, video captions)`;
		const existing = await db
			.select()
			.from(captionSyncs)
			.where(and(eq(captionSyncs.lessonId, lessonId), eq(captionSyncs.locale, locale)))
			.get();
		try {
			let externalId = existing?.externalId ?? null;
			if (externalId) {
				await call(env, "/updateProjectText", {
					project_uid: tutor.projectUid,
					id: Number(externalId),
					short_text: shortText,
					detail: text,
					tags: `academy,${locale}`,
				});
			} else {
				const res = await call(env, "/createProjectText", {
					project_uid: tutor.projectUid,
					type: "text",
					short_text: shortText,
					detail: text,
					tags: `academy,${locale}`,
				});
				externalId = res.data?.id ? String(res.data.id) : null;
			}
			await db
				.insert(captionSyncs)
				.values({
					lessonId,
					locale,
					status: "synced",
					externalId,
					error: null,
					syncedAt: new Date(),
				})
				.onConflictDoUpdate({
					target: [captionSyncs.lessonId, captionSyncs.locale],
					set: {
						status: "synced",
						externalId,
						error: null,
						syncedAt: new Date(),
						updatedAt: new Date(),
					},
				});
			sent++;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			await db
				.insert(captionSyncs)
				.values({ lessonId, locale, status: "failed", error: message })
				.onConflictDoUpdate({
					target: [captionSyncs.lessonId, captionSyncs.locale],
					set: { status: "failed", error: message, updatedAt: new Date() },
				});
			throw error;
		}
	}
	return sent;
}

/** Uploads nobody published: listing them on their course, and deleting them once they're old. */
import { and, desc, eq } from "drizzle-orm";
import { uploads } from "../../db/schema";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { abortMultipartUpload, r2KeyPresence } from "../lib/r2";
import { deleteUploadFiles, fileKey, type StoredManifest } from "./uploads";

const DAY = 24 * 60 * 60 * 1000;
/** An upload that stopped halfway can't be continued. */
const UNFINISHED_DAYS = 7;
/** One that arrived waits for someone to review it. Counted from its last change. */
export const UNPUBLISHED_DAYS = 30;
/** Uploads the hourly job deletes at a time. */
const PER_RUN = 50;

/** A course's videos that arrived but were never saved as a lesson, newest first. */
export async function unpublishedUploads(db: Db, courseId: string) {
	const rows = await db
		.select({
			id: uploads.id,
			folder: uploads.folder,
			manifest: uploads.manifest,
			createdAt: uploads.createdAt,
		})
		.from(uploads)
		.where(and(eq(uploads.courseId, courseId), eq(uploads.status, "ready")))
		.orderBy(desc(uploads.createdAt))
		.all();
	return rows.map(({ manifest, ...row }) => ({
		...row,
		/** The lesson whose video it's meant to replace. */
		replaces: (manifest as unknown as StoredManifest | null)?.replaces ?? null,
	}));
}

/** Tells R2 to drop the parts of large files that never became whole. */
export async function abortUnfinished(
	env: AppEnv,
	upload: { id: string; manifest: StoredManifest | null },
): Promise<void> {
	if (!r2KeyPresence(env).all) return;
	const { multipart = {}, pending = {} } = upload.manifest ?? {};
	const open = Object.entries(multipart);
	for (const [path, file] of Object.entries(pending))
		if (file.multipart) open.push([path, file.multipart]);
	for (const [path, uploadId] of open) {
		try {
			await abortMultipartUpload(env, fileKey(upload.id, path), uploadId);
		} catch (error) {
			// R2 drops them by itself in the end, so this doesn't hold up the rest.
			console.warn("[uploads] Couldn't stop an unfinished upload", error);
		}
	}
}

/** Whether a lesson plays this upload's files. Older lessons only have the file's address. */
const PLAYED = `EXISTS (
	SELECT 1 FROM lessons l
	WHERE l.upload_id = u.id OR l.video_key LIKE 'uploads/' || u.id || '/%'
)`;

export async function isPlayed(db: Db, id: string): Promise<boolean> {
	const row = await db.$client
		.prepare(`SELECT u.id FROM uploads u WHERE u.id = ?1 AND ${PLAYED}`)
		.bind(id)
		.first();
	return Boolean(row);
}

/**
 * Hourly: deletes uploads that were never published, with their files, and what's left of those
 * whose video was replaced or deleted. Never one whose files a lesson plays.
 */
export async function cleanUploads(env: AppEnv, db: Db, now = Date.now()): Promise<number> {
	// "failed" first, so nobody can publish one whose files are going. It's tried again next time
	// if its files can't be deleted now.
	const old = await db.$client
		.prepare(
			`UPDATE uploads SET status = 'failed' WHERE id IN (
				SELECT u.id FROM uploads u
				WHERE (
					(u.status <> 'ready' AND u.updated_at <= ?1)
					OR (u.status = 'ready' AND u.updated_at <= ?2)
				) AND NOT ${PLAYED}
				ORDER BY u.updated_at LIMIT ?3
			) RETURNING id, manifest`,
		)
		.bind(now - UNFINISHED_DAYS * DAY, now - UNPUBLISHED_DAYS * DAY, PER_RUN)
		.all<{ id: string; manifest: string | null }>();
	let deleted = 0;
	for (const row of old.results) {
		try {
			const manifest = row.manifest ? (JSON.parse(row.manifest) as StoredManifest) : null;
			await abortUnfinished(env, { id: row.id, manifest });
			await deleteUploadFiles(env, row.id);
			await db.delete(uploads).where(eq(uploads.id, row.id));
			deleted++;
		} catch (error) {
			console.error(`[uploads] Couldn't delete the old upload ${row.id}`, error);
		}
	}
	return deleted;
}

/**
 * A course's own cover, in R2. Pages show it through a signed link, as they do a video's cover, so
 * a hidden course's stays private. Without one, the course card shows its first video's cover.
 */
import { eq } from "drizzle-orm";
import { courses } from "../../db/schema";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { ASSET_LIMITS, ASSET_TYPES, detectType } from "../lib/asset-model";
import { audit } from "./accounts";
import { AssetError } from "./assets";

export const COVER_TYPES = ["image/webp", "image/png", "image/jpeg"];

/** The picture's type, or why it can't be a cover. Read from the file itself. */
export function coverType(bytes: Uint8Array): string {
	const type = detectType(bytes);
	if (!type || !COVER_TYPES.includes(type)) throw new AssetError("unsupported_type");
	if (bytes.byteLength > ASSET_LIMITS.image)
		throw new AssetError("file_too_large", { maxBytes: ASSET_LIMITS.image });
	return type;
}

/**
 * Gives a course a new cover, or none, and deletes the old file. A new one always gets a new name,
 * so nobody sees the old picture from their browser's cache. False when the course is gone.
 */
export async function setCourseCover(
	env: AppEnv,
	db: Db,
	courseId: string,
	picture: Uint8Array | null,
	actorId: string,
): Promise<boolean> {
	let key: string | null = null;
	if (picture) {
		const type = coverType(picture);
		const name = `cover-${crypto.randomUUID().slice(0, 8)}.${ASSET_TYPES[type].ext}`;
		key = `courses/${courseId}/${name}`;
		await env.FILES.put(key, picture, { httpMetadata: { contentType: type } });
	}
	// Together, so two people changing it at once each delete the one they replaced.
	const [[course]] = await db.batch([
		db.select({ coverKey: courses.coverKey }).from(courses).where(eq(courses.id, courseId)),
		db.update(courses).set({ coverKey: key }).where(eq(courses.id, courseId)),
	]);
	const unused = course ? course.coverKey : key;
	if (unused) await env.FILES.delete(unused);
	if (course && (key || course.coverKey))
		await audit(db, actorId, key ? "course.cover" : "course.cover_remove", courseId);
	return Boolean(course);
}

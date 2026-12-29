/**
 * A course's cover, for an API key. It's sent as an address, so update_course takes no files: a
 * picture that has no public address goes into the asset library first.
 */
import { siteOrigin } from "../../env";
import { ASSET_LIMITS, assetKeysIn, formatBytes } from "../../lib/asset-model";
import { signMediaUrl } from "../../lib/media";
import { AssetError } from "../../services/assets";
import { coverType } from "../../services/course-cover";
import { changeFile, download } from "./assets";
import { type OperationContext, OperationError } from "./kit";

type Course = { coverKey: string | null };

/** Where the cover can be seen for the next hours, or null without one. */
export const coverUrl = async ({ env, db }: OperationContext, { coverKey }: Course) =>
	coverKey ? `${siteOrigin(env)}${await signMediaUrl(env, db, coverKey)}` : null;

const REFUSED: Record<string, string> = {
	bad_address:
		"coverUrl has to be a public https address, or the url of a file in the asset library.",
	download_failed: "The picture couldn't be downloaded from coverUrl.",
	unsupported_type: "A cover has to be a WebP, PNG or JPEG image.",
	file_too_large: `A cover can be ${formatBytes(ASSET_LIMITS.image)} at most.`,
};

/** The picture at an address, or null when it's the cover the course has. */
export async function coverFrom(
	ctx: OperationContext,
	course: Course,
	address: string,
): Promise<Uint8Array | null> {
	try {
		return await changeFile(async () => {
			const picture = await pictureAt(ctx, course, address);
			if (picture) coverType(picture);
			return picture;
		});
	} catch (error) {
		if (!(error instanceof OperationError)) throw error;
		const { status, code, extra } = error;
		throw new OperationError(status, code, { message: REFUSED[code], ...extra });
	}
}

async function pictureAt(
	{ env }: OperationContext,
	{ coverKey }: Course,
	address: string,
): Promise<Uint8Array | null> {
	const origin = siteOrigin(env);
	const url = URL.canParse(address, origin) ? new URL(address, origin) : null;
	if (url?.origin !== origin) return (await download(address, ASSET_LIMITS.image)).bytes;
	// The academy's own files are read from R2: a Worker can't download from itself.
	if (coverKey && url.pathname === `/media/${coverKey}`) return null;
	const [key] = assetKeysIn(url.pathname);
	if (!key) throw new AssetError("bad_address");
	const file = await env.FILES.get(key);
	if (!file) throw new AssetError("download_failed");
	return new Uint8Array(await file.arrayBuffer());
}

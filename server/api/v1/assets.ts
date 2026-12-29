/**
 * The asset library, for an API key: images, PDFs and fonts. What may be uploaded, and how it's
 * served, is the same as in the admin (server/lib/asset-model.ts).
 */
import {
	ASSET_KINDS,
	ASSET_LIMITS,
	type AssetInfo,
	type AssetUse,
	formatBytes,
	MAX_ASSET_BYTES,
	nameFromFile,
} from "../../lib/asset-model";
import {
	AssetError,
	createAsset,
	deleteAsset,
	getAsset,
	listAssets,
	toAsset,
} from "../../services/assets";
import {
	choice,
	flag,
	id,
	iso,
	type Operation,
	OperationError,
	PAGES,
	pageOf,
	perLocale,
	refuse,
	text,
	without,
} from "./kit";

/** A file in the body is a third larger as Base64. */
const MAX_DATA = Math.ceil((ASSET_LIMITS.image * 4) / 3) + 4;
const REDIRECTS = 3;

const assetData = ({ createdAt, variable, uploadedBy: _, ...a }: AssetInfo) => ({
	...a,
	...(a.kind === "font" ? { variable } : {}),
	uploadedAt: iso(createdAt),
});

const placeData = (u: AssetUse) => without(u, "to", "needs", "courseId");

/** Runs a change to a file, with its refusals as the API's. */
export async function changeFile<T>(change: () => Promise<T>): Promise<T> {
	try {
		return await change();
	} catch (error) {
		if (!(error instanceof AssetError)) throw error;
		const code = error.code === "in_use" ? "file_in_use" : error.code;
		const extra = error.extra.uses
			? { uses: (error.extra.uses as AssetUse[]).map(placeData) }
			: error.extra;
		throw new OperationError(code === "file_in_use" ? 409 : 422, code, extra);
	}
}

/** Public https addresses only: names, not IP addresses, and no other port. */
function publicUrl(address: string, base?: string): URL {
	const url = URL.canParse(address, base) ? new URL(address, base) : null;
	const named = url && /\.[a-z][a-z0-9-]*\.?$/i.test(url.hostname);
	const inside = url && /\.(local|localhost|internal|home\.arpa)\.?$/i.test(url.hostname);
	if (url?.protocol !== "https:" || !named || inside || url.port || url.username)
		throw new AssetError("bad_address");
	return url;
}

/** Downloads a file, up to the library's largest size. */
export async function download(
	address: string,
	maxBytes = MAX_ASSET_BYTES,
): Promise<{ bytes: Uint8Array; name: string }> {
	let url = publicUrl(address);
	const signal = AbortSignal.timeout(20_000);
	try {
		for (let i = 0; i <= REDIRECTS; i++) {
			const res = await fetch(url, { redirect: "manual", signal });
			const next = res.status >= 300 && res.status < 400 && res.headers.get("location");
			if (next) {
				await res.body?.cancel();
				// Checked again, so a public address can't lead to a private one.
				url = publicUrl(next, url.href);
				continue;
			}
			if (!res.ok || !res.body) {
				await res.body?.cancel();
				throw new AssetError("download_failed", { status: res.status });
			}
			const parts: Uint8Array<ArrayBuffer>[] = [];
			let size = 0;
			for await (const part of res.body) {
				size += part.byteLength;
				// Leaving the loop stops the download.
				if (size > maxBytes) throw new AssetError("file_too_large", { maxBytes });
				parts.push(part);
			}
			const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
			const file = url.pathname.split("/").at(-1) ?? "";
			return { bytes, name: nameFromFile(decodeSafely(file)) };
		}
	} catch (error) {
		if (error instanceof AssetError) throw error;
	}
	throw new AssetError("download_failed");
}

function decodeSafely(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function fromBase64(data: string): Uint8Array {
	try {
		return Uint8Array.from(atob(data.replace(/^data:[^,]*,/, "")), (ch) => ch.charCodeAt(0));
	} catch {
		throw new AssetError("invalid_data");
	}
}

export const ASSET_OPERATIONS: Operation[] = [
	{
		name: "list_assets",
		title: "List files",
		description:
			"The asset library, newest first: images, documents (PDF) and fonts, with where each one is used. Put a file's url in an image field, a link or HTML. For update_appearance's fonts, use its ID.",
		method: "GET",
		path: "/assets",
		access: "read",
		permission: "assets.edit",
		input: {
			kind: choice(ASSET_KINDS, "Only this kind."),
			search: text("Part of the name.", 120),
			unused: flag("Only files that nothing uses."),
			...PAGES,
		},
		async run({ env, db }, input) {
			const search = input.search?.trim().toLowerCase() ?? "";
			const rows = (await listAssets(env, db)).filter(
				(a) =>
					(!input.kind || a.kind === input.kind) &&
					a.name.toLowerCase().includes(search) &&
					(!input.unused || !a.uses.length),
			);
			return pageOf(
				rows.map(({ uses, ...a }) => ({ ...assetData(a), uses: uses.map(placeData) })),
				input,
			);
		},
	},
	{
		name: "upload_asset",
		title: "Upload a file",
		description: `Adds an image (PNG, JPEG, WebP, GIF, SVG or ICO), a PDF or a font (WOFF2, WOFF, TTF or OTF) to the asset library. Send one of url, svg or data. At most ${formatBytes(ASSET_LIMITS.image)}, or ${formatBytes(ASSET_LIMITS.document)} for a PDF. Anyone who has its address can open it. Its url then goes in an image field, a link or HTML.`,
		method: "POST",
		path: "/assets",
		access: "write",
		permission: "assets.edit",
		hourlyLimit: 200,
		maxBody: MAX_DATA + 64 * 1024,
		input: {
			name: text("Its name in the library. Default: the address's file name.", 120),
			url: text("A public https address to copy the file from.", 2000),
			svg: text("An SVG's code. Scripts in it never run.", 1_000_000),
			data: text(
				"The file itself, in Base64. For anything but a small file, send url.",
				MAX_DATA,
			),
			alt: perLocale(
				"Images: what it shows, for people who can't see it. Used wherever the image has no description of its own.",
				text("Description.", 300),
			),
		},
		async run({ env, db, user }, input) {
			if (["url", "svg", "data"].filter((k) => input[k]).length !== 1)
				refuse(["Send exactly one of url, svg and data."]);
			return changeFile(async () => {
				const file = input.url
					? await download(input.url)
					: {
							bytes: input.svg
								? new TextEncoder().encode(input.svg)
								: fromBase64(input.data),
							name: "",
						};
				const name = input.name?.trim() || file.name;
				const row = await createAsset(env, db, { ...file, name, alt: input.alt }, user.id);
				return { data: assetData(toAsset(row)) };
			});
		},
	},
	{
		name: "delete_asset",
		title: "Delete a file",
		description:
			"Deletes a file from the asset library for good. It's refused while a page, component, email, course or the appearance uses the file. Other websites that link to it lose it. Check with the person first.",
		method: "DELETE",
		path: "/assets/{assetId}",
		access: "write",
		permission: "assets.edit",
		destructive: true,
		input: { assetId: id("File ID, from list_assets.") },
		async run({ env, db, user }, input) {
			const row = await getAsset(db, input.assetId);
			if (!row) throw new OperationError(404, "not_found");
			await changeFile(() => deleteAsset(env, db, row, user.id));
			return { data: { id: row.id, deleted: true } };
		},
	},
];

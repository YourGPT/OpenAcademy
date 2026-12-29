/**
 * Settings › Assets, and the pickers in the editors: images, PDFs and fonts. Mounted at /api/admin.
 */
import { Hono } from "hono";
import { ASSET_KINDS, ASSET_TYPES, MAX_ASSET_BYTES, nameFromFile } from "../lib/asset-model";
import {
	AssetError,
	createAsset,
	deleteAsset,
	getAsset,
	listAssets,
	replaceAsset,
	toAsset,
	updateAsset,
} from "../services/assets";
import { type ApiContext, apiError, type HonoEnv, readJson, requirePermission } from "./types";

export const assetsAdmin = new Hono<HonoEnv>();

const mayEdit = requirePermission("assets.edit");

/** The form's file. A form that is far too large is refused before it's read. */
export async function sentFile(c: ApiContext) {
	if (Number(c.req.header("content-length") ?? 0) > MAX_ASSET_BYTES + 100_000)
		throw new AssetError("file_too_large", { maxBytes: MAX_ASSET_BYTES });
	const form = await c.req.formData().catch(() => null);
	const file = form?.get("file");
	if (!file || typeof file === "string" || !file.size) throw new AssetError("file_required");
	/** What the field it's for takes, or undefined for anything. */
	const limit = <T extends string>(name: string, all: readonly T[]) => {
		const sent = String(form?.get(name) ?? "").split(",");
		const known = all.filter((x) => sent.includes(x));
		return known.length ? known : undefined;
	};
	return {
		name: nameFromFile(file.name),
		bytes: new Uint8Array(await file.arrayBuffer()),
		kinds: limit("kinds", ASSET_KINDS),
		types: limit("types", Object.keys(ASSET_TYPES)),
	};
}

/** Answers with what `run` returns, or with why it refused. */
export async function answer(c: ApiContext, run: () => Promise<Record<string, unknown> | null>) {
	try {
		const found = await run();
		return found ? c.json({ ok: true, ...found }) : apiError(c, 404, "not_found");
	} catch (error) {
		if (!(error instanceof AssetError)) throw error;
		const status = { in_use: 409, not_allowed_there: 403 } as const;
		return apiError(
			c,
			status[error.code as keyof typeof status] ?? 422,
			error.code,
			error.extra,
		);
	}
}

const actorOf = (c: ApiContext) => c.get("session")!.user.id;

assetsAdmin.get("/assets", mayEdit, (c) =>
	answer(c, async () => ({ assets: await listAssets(c.env, c.get("db")) })),
);

/**
 * A new file, as form data. `kinds` limits what it may be, such as "image" for an image field, and
 * `types` limits it more, such as "image/png,image/jpeg" for one in an email.
 */
assetsAdmin.post("/assets", mayEdit, (c) =>
	answer(c, async () => {
		const row = await createAsset(c.env, c.get("db"), await sentFile(c), actorOf(c));
		return { asset: { ...toAsset(row), uses: [] } };
	}),
);

assetsAdmin.patch("/assets/:id", mayEdit, (c) =>
	answer(c, async () => {
		const row = await getAsset(c.get("db"), c.req.param("id") ?? "");
		if (!row) return null;
		const body = (await readJson<{ name: unknown; alt: unknown }>(c)) ?? {};
		return { asset: toAsset(await updateAsset(c.env, c.get("db"), row, body, actorOf(c))) };
	}),
);

/** Replaces the file. Its places keep it. */
assetsAdmin.put("/assets/:id/file", mayEdit, (c) =>
	answer(c, async () => {
		const row = await getAsset(c.get("db"), c.req.param("id") ?? "");
		if (!row) return null;
		const { bytes } = await sentFile(c);
		return {
			asset: toAsset(
				await replaceAsset(c.env, c.get("db"), row, bytes, c.get("session")!.user),
			),
		};
	}),
);

assetsAdmin.delete("/assets/:id", mayEdit, (c) =>
	answer(c, async () => {
		const row = await getAsset(c.get("db"), c.req.param("id") ?? "");
		if (!row) return null;
		await deleteAsset(c.env, c.get("db"), row, actorOf(c));
		return {};
	}),
);

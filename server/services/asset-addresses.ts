/**
 * Library files' addresses in something that's about to be saved. Apart from services/assets.ts,
 * which needs the services that save.
 */
import { inArray } from "drizzle-orm";
import { assets } from "../../db/schema";
import type { Db } from "../db";
import { assetKeysIn, assetUrl, updateAddresses } from "../lib/asset-model";
import { inChunks } from "../lib/chunks";

/**
 * `value` with each library file at its current address. An editor that was open while a file was
 * replaced, or a script, still has the old one, which browsers may have kept with the old file.
 */
export async function withCurrentAddresses<T>(db: Db, value: T): Promise<T> {
	const text = JSON.stringify(value) ?? "";
	const rows = await inChunks(assetKeysIn(text), (keys) =>
		db
			.select({ key: assets.key, fileName: assets.fileName, version: assets.version })
			.from(assets)
			.where(inArray(assets.key, keys))
			.all(),
	);
	if (!rows.length) return value;
	return JSON.parse(updateAddresses(text, new Map(rows.map((r) => [r.key, assetUrl(r)]))));
}

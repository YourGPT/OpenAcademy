/**
 * The asset library: files in R2 with a row each in D1, where they're used, and what happens to
 * those places when a file changes. See server/lib/asset-model.ts for types, limits and addresses.
 */
import { desc, eq, or, type SQL, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import {
	assets,
	components,
	courseTranslations,
	emailTemplates,
	lessons,
	lessonTranslations,
	pageContents,
	pages,
	settings,
	users,
} from "../../db/schema";
import { LOCALES } from "../../locales";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import {
	ASSET_LIMITS,
	ASSET_TYPES,
	type AssetInfo,
	type AssetKind,
	type AssetUse,
	type AssetWithUses,
	addressesOf,
	assetKeysIn,
	assetUrl,
	detectType,
	EMAIL_IMAGE_TYPES,
	fileNameFor,
	isVariableFont,
} from "../lib/asset-model";
import { type CourseScoped, canReachCourse } from "../lib/course-access";
import { EMAILS } from "../lib/email-model";
import { builtinName, type SectionDoc, sectionType } from "../lib/page-model";
import { can } from "../lib/permissions";
import { setSetting } from "../lib/settings";
import type { Text } from "../lib/theme";
import { audit } from "./accounts";
import { docOf, refreshPages } from "./pages";
import { clearThemeCache, readTheme, withLibraryFonts } from "./theme";

export type AssetRow = typeof assets.$inferSelect;

/** Why a file or a change was refused. */
export class AssetError extends Error {
	constructor(
		public code:
			| "file_required"
			| "file_too_large"
			| "unsupported_type"
			| "wrong_kind"
			| "not_for_email"
			| "not_allowed_there"
			| "invalid_data"
			| "bad_address"
			| "download_failed"
			| "in_use",
		public extra: Record<string, unknown> = {},
	) {
		super(code);
	}
}

const newVersion = () => crypto.randomUUID().slice(0, 8);

export function toAsset(row: AssetRow, uploadedBy: string | null = null): AssetInfo {
	return {
		id: row.id,
		kind: row.kind,
		name: row.name,
		type: row.type,
		bytes: row.bytes,
		url: assetUrl(row),
		alt: row.alt,
		variable: row.variable,
		uploadedBy,
		createdAt: row.createdAt.getTime(),
	};
}

export const cleanAssetName = (v: unknown): string =>
	typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, 120) : "";

export function cleanAlt(raw: unknown): Text {
	const sent = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
	return Object.fromEntries(
		LOCALES.map((l) => [l, sent[l]] as const)
			.map(([l, v]) => [l, typeof v === "string" ? v.trim().slice(0, 300) : ""])
			.filter(([, v]) => v),
	);
}

// --- Images from before the library ----------------------------------------------------------------

/**
 * Lists the images uploaded for pages before the library existed. Runs once, when the library is
 * first opened: everything uploaded since has a row from the start.
 */
async function importPageImages(env: AppEnv, db: Db) {
	let cursor: string | undefined;
	do {
		const list = await env.FILES.list({ prefix: "pages/", cursor, include: ["httpMetadata"] });
		const found = list.objects.flatMap((o) => {
			const sent = o.httpMetadata?.contentType ?? "";
			const type = sent === "image/vnd.microsoft.icon" ? "image/x-icon" : sent;
			if (!Object.hasOwn(ASSET_TYPES, type) || !assetKeysIn(`/files/${o.key}`).length)
				return [];
			return {
				id: crypto.randomUUID(),
				kind: ASSET_TYPES[type].kind,
				key: o.key,
				fileName: o.key.slice("pages/".length),
				name: `Image from ${o.uploaded.toISOString().slice(0, 10)}`,
				type,
				bytes: o.size,
				at: o.uploaded.getTime(),
			};
		});
		// One value for the whole list: D1 takes 100 per query.
		if (found.length)
			await db.run(sql`
				INSERT OR IGNORE INTO ${assets}
					(id, kind, key, version, file_name, name, type, bytes, alt, variable, created_at, updated_at)
				SELECT value->>'id', value->>'kind', value->>'key', '', value->>'fileName', value->>'name',
					value->>'type', value->>'bytes', '{}', 0, value->>'at', value->>'at'
				FROM json_each(${JSON.stringify(found)})
			`);
		cursor = list.truncated ? list.cursor : undefined;
	} while (cursor);
	await setSetting(db, "assets.importedAt", Date.now());
}

// --- Where files are used --------------------------------------------------------------------------

const has = (column: SQLiteColumn, text: string) => sql`instr(${column}, ${text}) > 0`;

/** The queries for every place that can hold a file's address, for the rows that hold `text`. */
const placeQueries = (db: Db, text: string) =>
	[
		db
			.select({
				id: pages.id,
				slug: pages.slug,
				name: pages.name,
				draft: pages.draft,
				published: pages.published,
			})
			.from(pages)
			.where(or(has(pages.draft, text), has(pages.published, text))),
		db
			.select({
				id: components.id,
				name: components.name,
				type: components.kind,
				section: components.section,
				html: components.html,
				css: components.css,
			})
			.from(components)
			.where(
				or(
					has(components.section, text),
					has(components.html, text),
					has(components.css, text),
				),
			),
		db
			.select({ kind: emailTemplates.kind, doc: emailTemplates.doc })
			.from(emailTemplates)
			.where(has(emailTemplates.doc, text)),
		db
			.select({ key: settings.key, value: settings.value })
			.from(settings)
			.where(has(settings.value, text)),
		db
			.select({
				id: courseTranslations.courseId,
				title: courseTranslations.title,
				summary: courseTranslations.summary,
				description: courseTranslations.description,
			})
			.from(courseTranslations)
			.where(
				or(
					has(courseTranslations.summary, text),
					has(courseTranslations.description, text),
				),
			),
		db
			.select({
				id: lessonTranslations.lessonId,
				courseId: lessons.courseId,
				title: lessonTranslations.title,
				description: lessonTranslations.description,
			})
			.from(lessonTranslations)
			.innerJoin(lessons, eq(lessons.id, lessonTranslations.lessonId))
			.where(has(lessonTranslations.description, text)),
	] as const;

type Rows<T> = { readonly [K in keyof T]: Awaited<T[K]> };
type PlaceRows = Rows<ReturnType<typeof placeQueries>>;

const SETTING_PLACES: Record<string, Omit<AssetUse, "id" | "live">> = {
	"appearance.theme": {
		kind: "appearance",
		name: "Appearance",
		to: "/admin/appearance",
		needs: "settings.edit",
	},
	"emails.brand": {
		kind: "email",
		name: "Email footer",
		to: "/admin/settings/emails",
		needs: "emails.edit",
	},
	beforeCall: {
		kind: "settings",
		name: "Before your call",
		to: "/admin/share",
		needs: "share.manage",
	},
};

/** The sections only someone who may write code can change: custom HTML. */
const codeSections = (sections: SectionDoc[]) =>
	sections.filter((s) => sectionType(s.type)?.codeOnly);

/** The places each file is used, by the file's key. */
function usesByKey([p, c, e, s, courses, videos]: PlaceRows): Map<string, AssetUse[]> {
	const out = new Map<string, AssetUse[]>();
	/** `code`: the part of the place that takes "components.edit" to change. */
	const add = (value: unknown, use: AssetUse, code: SectionDoc[] = []) => {
		const inCode = assetKeysIn(JSON.stringify(code));
		for (const key of assetKeysIn(JSON.stringify(value) ?? "")) {
			const uses = out.get(key) ?? [];
			// A course or video says it once, however many languages do.
			if (!uses.some((u) => u.kind === use.kind && u.id === use.id))
				uses.push(inCode.includes(key) ? { ...use, needs: "components.edit" } : use);
			out.set(key, uses);
		}
	};
	for (const { id, slug, name, draft, published } of p) {
		const page = {
			kind: "page" as const,
			id,
			name: slug.startsWith("@") ? builtinName(slug) : name || slug,
			to: `/admin/pages/${id}`,
			needs: "pages.edit" as const,
		};
		const code = codeSections([...docOf(published).sections, ...docOf(draft).sections]);
		add(published, { ...page, live: true }, code);
		add(draft, { ...page, live: false }, code);
	}
	for (const { id, name, type, ...rest } of c)
		add(
			rest,
			{
				kind: "component",
				id,
				name,
				to: `/admin/components/${id}`,
				live: true,
				needs: type === "code" ? "components.edit" : "pages.edit",
			},
			rest.section ? codeSections([rest.section as SectionDoc]) : [],
		);
	for (const { kind, doc } of e) {
		const name = EMAILS.find((m) => m.id === kind)?.name ?? kind;
		add(doc, {
			kind: "email",
			id: kind,
			name,
			to: `/admin/emails/${kind}`,
			live: true,
			needs: "emails.edit",
		});
	}
	for (const { key, value } of s) {
		const place = SETTING_PLACES[key] ?? {
			kind: "settings",
			name: "Settings",
			to: "/admin/settings",
			needs: "settings.edit",
		};
		add(value, { ...place, id: key, live: true });
	}
	for (const { id, title, ...rest } of courses)
		add(rest, {
			kind: "course",
			id,
			name: title,
			to: `/admin/courses/${id}`,
			live: true,
			needs: "courses.edit",
			courseId: id,
		});
	for (const { id, courseId, title, ...rest } of videos)
		add(rest, {
			kind: "lesson",
			id,
			name: title,
			to: `/admin/courses/${courseId}`,
			live: true,
			needs: "courses.edit",
			courseId,
		});
	return out;
}

const placesOf = (db: Db, key: string): Promise<PlaceRows> =>
	db.batch(placeQueries(db, `/files/${key}`));

/** Whether an email shows this file as an image. A link in an email can open any file. */
const shownInEmail = ([, , emails]: PlaceRows, key: string) =>
	emails.some(({ doc }) =>
		doc?.blocks.some(({ data }) => assetKeysIn(data?.src ?? "").includes(key)),
	);

// --- Reading ---------------------------------------------------------------------------------------

/** The library, newest first, and where each file is used. One trip to the database. */
export async function listAssets(env: AppEnv, db: Db): Promise<AssetWithUses[]> {
	const read = () =>
		db.batch([
			db
				.select({
					asset: assets,
					// A batch tells columns apart by name only, and files have one called "name" too.
					who: sql<string | null>`${users.name}`.as("who"),
					email: users.email,
				})
				.from(assets)
				.leftJoin(users, eq(users.id, assets.uploadedBy))
				.orderBy(desc(assets.createdAt), assets.id),
			db.select().from(settings).where(eq(settings.key, "assets.importedAt")),
			...placeQueries(db, "/files/"),
		]);
	let found = await read();
	if (!found[1].length) {
		await importPageImages(env, db);
		found = await read();
	}
	const [rows, , ...places] = found;
	const uses = usesByKey(places);
	return rows.map(({ asset, who, email }) => ({
		...toAsset(asset, who ?? email),
		uses: uses.get(asset.key) ?? [],
	}));
}

export async function getAsset(db: Db, id: string): Promise<AssetRow | undefined> {
	return db.select().from(assets).where(eq(assets.id, id)).get();
}

/** Uploaded fonts, for the Appearance editor. */
export async function listFonts(db: Db): Promise<AssetInfo[]> {
	const rows = await db
		.select()
		.from(assets)
		.where(eq(assets.kind, "font"))
		.orderBy(assets.name)
		.all();
	return rows.map((row) => toAsset(row));
}

// --- Changing --------------------------------------------------------------------------------------

/** What a field can hold. */
interface Limits {
	kinds?: readonly AssetKind[];
	/** Only these file types, such as the ones email apps show. */
	types?: readonly string[];
}

function checkFile(bytes: Uint8Array, { kinds, types }: Limits = {}) {
	const type = detectType(bytes);
	if (
		!type ||
		(kinds && !kinds.includes(ASSET_TYPES[type].kind)) ||
		(types && !types.includes(type))
	)
		throw new AssetError("unsupported_type");
	const { kind } = ASSET_TYPES[type];
	if (bytes.byteLength > ASSET_LIMITS[kind])
		throw new AssetError("file_too_large", { maxBytes: ASSET_LIMITS[kind] });
	return {
		type,
		kind,
		bytes: bytes.byteLength,
		variable: kind === "font" && isVariableFont(bytes),
	};
}

const store = (env: AppEnv, key: string, bytes: Uint8Array, contentType: string, version: string) =>
	env.FILES.put(key, bytes, { httpMetadata: { contentType }, customMetadata: { version } });

export async function createAsset(
	env: AppEnv,
	db: Db,
	file: { bytes: Uint8Array; name: string; alt?: unknown } & Limits,
	actorId: string,
): Promise<AssetRow> {
	const checked = checkFile(file.bytes, file);
	const id = crypto.randomUUID();
	const key = `assets/${id}`;
	const version = newVersion();
	const name = cleanAssetName(file.name) || "Untitled";
	await store(env, key, file.bytes, checked.type, version);
	let row: AssetRow;
	try {
		row = (await db
			.insert(assets)
			.values({
				...checked,
				id,
				key,
				version,
				fileName: fileNameFor(name, checked.type),
				name,
				alt: checked.kind === "image" ? cleanAlt(file.alt) : {},
				uploadedBy: actorId,
			})
			.returning()
			.get())!;
	} catch (error) {
		await env.FILES.delete(key);
		throw error;
	}
	await audit(db, actorId, "asset.create", id, { text: `uploaded the file “${name}”` });
	return row;
}

/** The published pages that show this file, also through a component. */
async function pagesShowing(db: Db, key: string): Promise<string[]> {
	const rows = await db
		.selectDistinct({ id: pageContents.pageId })
		.from(pageContents)
		.where(has(pageContents.sections, `/files/${key}`))
		.all();
	return rows.map((r) => r.id);
}

/** The theme keeps its fonts' addresses, names and weights: gives it the library's again. */
async function refreshThemeFonts(env: AppEnv, db: Db) {
	const theme = await readTheme(db);
	const next = await withLibraryFonts(db, theme);
	if (JSON.stringify(next.fonts) === JSON.stringify(theme.fonts)) return;
	await setSetting(db, "appearance.theme", next);
	await clearThemeCache(env);
}

export async function updateAsset(
	env: AppEnv,
	db: Db,
	row: AssetRow,
	change: { name?: unknown; alt?: unknown },
	actorId: string,
): Promise<AssetRow> {
	const name = cleanAssetName(change.name) || row.name;
	const alt = change.alt === undefined || row.kind !== "image" ? row.alt : cleanAlt(change.alt);
	const next = (await db
		.update(assets)
		.set({ name, alt })
		.where(eq(assets.id, row.id))
		.returning()
		.get())!;
	if (JSON.stringify(alt) !== JSON.stringify(row.alt))
		await refreshPages(env, db, await pagesShowing(db, row.key));
	if (row.kind === "font" && name !== row.name) await refreshThemeFonts(env, db);
	await audit(db, actorId, "asset.update", row.id, {
		text:
			name === row.name
				? `edited the file “${name}”`
				: `renamed the file “${row.name}” to “${name}”`,
	});
	return next;
}

/** The changes that put a file's new address in place of the others these places have. */
function addressChanges(db: Db, places: PlaceRows, { id, key }: AssetRow, to: string) {
	const found = addressesOf(key, JSON.stringify(places));
	if (found.every((address) => address === to)) return [];
	// By way of a mark, the longest first: one address can be the start of another.
	const mark = `{asset ${id}}`;
	found.sort((a, b) => b.length - a.length);
	return [...found.flatMap((from) => swapText(db, from, mark)), ...swapText(db, mark, to)];
}

/** Puts one text in place of another in everything that can hold a file's address. */
function swapText(db: Db, from: string, to: string) {
	const swap = (column: SQLiteColumn): SQL => sql`replace(${column}, ${from}, ${to})`;
	// It's the same page as before, so it keeps the time of its last edit.
	const same = (column: SQLiteColumn): SQL => sql`${column}`;
	return [
		db
			.update(pages)
			.set({
				draft: swap(pages.draft),
				published: swap(pages.published),
				updatedAt: same(pages.updatedAt),
			})
			.where(or(has(pages.draft, from), has(pages.published, from))),
		db
			.update(components)
			.set({
				section: swap(components.section),
				html: swap(components.html),
				css: swap(components.css),
				updatedAt: same(components.updatedAt),
			})
			.where(
				or(
					has(components.section, from),
					has(components.html, from),
					has(components.css, from),
				),
			),
		db
			.update(emailTemplates)
			.set({ doc: swap(emailTemplates.doc), updatedAt: same(emailTemplates.updatedAt) })
			.where(has(emailTemplates.doc, from)),
		db
			.update(settings)
			.set({ value: swap(settings.value), updatedAt: same(settings.updatedAt) })
			.where(has(settings.value, from)),
		db
			.update(courseTranslations)
			.set({
				summary: swap(courseTranslations.summary),
				description: swap(courseTranslations.description),
			})
			.where(
				or(
					has(courseTranslations.summary, from),
					has(courseTranslations.description, from),
				),
			),
		db
			.update(lessonTranslations)
			.set({ description: swap(lessonTranslations.description) })
			.where(has(lessonTranslations.description, from)),
	];
}

/** Someone else can replace the file at the same moment. Its places get the address it ended with. */
async function catchUp(db: Db, row: AssetRow) {
	const [[now], ...places] = await db.batch([
		db.select().from(assets).where(eq(assets.id, row.id)),
		...placeQueries(db, `/files/${row.key}`),
	]);
	const [first, ...rest] = now ? addressChanges(db, places, row, assetUrl(now)) : [];
	if (first) await db.batch([first, ...rest]);
}

/**
 * Swaps the file. Every place that uses it shows the new one, without publishing again, so it takes
 * someone who may change all of them: an Editor can't change an email or the site's font this way.
 */
export async function replaceAsset(
	env: AppEnv,
	db: Db,
	row: AssetRow,
	bytes: Uint8Array,
	actor: CourseScoped & { id: string },
): Promise<AssetRow> {
	const checked = checkFile(bytes);
	if (checked.kind !== row.kind) throw new AssetError("wrong_kind");
	const places = await placesOf(db, row.key);
	const uses = usesByKey(places).get(row.key) ?? [];
	const refused = uses.filter(
		(u) => !can(actor.role, u.needs) || (u.courseId && !canReachCourse(actor, u.courseId)),
	);
	if (refused.length) throw new AssetError("not_allowed_there", { uses: refused });
	if (shownInEmail(places, row.key) && !EMAIL_IMAGE_TYPES.includes(checked.type))
		throw new AssetError("not_for_email");
	const version = newVersion();
	await store(env, row.key, bytes, checked.type, version);
	const file = {
		...checked,
		version,
		fileName: row.fileName.replace(/\.\w+$/, `.${ASSET_TYPES[checked.type].ext}`),
	};
	// The file and its places change together, so none is left behind if this fails.
	const [[next]] = await db.batch([
		db.update(assets).set(file).where(eq(assets.id, row.id)).returning(),
		...addressChanges(db, places, row, assetUrl({ key: row.key, ...file })),
	]);
	if (uses.length) {
		await catchUp(db, row);
		if (uses.some((u) => u.kind === "appearance")) {
			if (next.kind === "font") await refreshThemeFonts(env, db);
			await clearThemeCache(env);
		}
		await refreshPages(env, db, await pagesShowing(db, row.key));
	}
	await audit(db, actor.id, "asset.replace", row.id, { text: `replaced the file “${row.name}”` });
	return next;
}

/** Deletes a file nothing uses. */
export async function deleteAsset(
	env: AppEnv,
	db: Db,
	row: AssetRow,
	actorId: string,
): Promise<void> {
	const uses = usesByKey(await placesOf(db, row.key)).get(row.key) ?? [];
	if (uses.length) throw new AssetError("in_use", { uses });
	// The file first: if that fails, it's still in the library and can be deleted again.
	await env.FILES.delete(row.key);
	await db.delete(assets).where(eq(assets.id, row.id));
	await audit(db, actorId, "asset.delete", row.id, { text: `deleted the file “${row.name}”` });
}

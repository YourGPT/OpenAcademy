/**
 * The components library: sections saved from the page builder, code components written in the
 * admin, and code components from the repo's components/ folder.
 */
import { desc, eq, inArray, like, or } from "drizzle-orm";
import { components, pages, users } from "../../db/schema";
import type { Db } from "../db";
import type { ComponentField, SectionDoc } from "../lib/page-model";
import type { ComponentInfo, ComponentLookup } from "../lib/page-resolve";
import { cleanFields, REPO_COMPONENTS, repoComponent } from "../lib/repo-components";
import { withCurrentAddresses } from "./asset-addresses";

export type ComponentRow = typeof components.$inferSelect;

export function toInfo(row: ComponentRow): ComponentInfo {
	return {
		id: row.id,
		kind: row.kind,
		name: row.name,
		html: row.html,
		css: row.css,
		fields: (row.fields as ComponentField[] | null) ?? [],
		section: (row.section as SectionDoc | null) ?? null,
	};
}

/** Every component pages can use, by ID: the library's and the repo's. */
export async function componentLookup(db: Db, ids?: string[]): Promise<ComponentLookup> {
	const out: ComponentLookup = {};
	for (const c of REPO_COMPONENTS) {
		if (!ids || ids.includes(c.id)) out[c.id] = { ...c, kind: "code", section: null };
	}
	const wanted = ids?.filter((id) => !id.startsWith("repo:"));
	if (wanted && !wanted.length) return out;
	const rows = wanted
		? await db.select().from(components).where(inArray(components.id, wanted)).all()
		: await db.select().from(components).all();
	for (const row of rows) out[row.id] = toInfo(row);
	return out;
}

/** How many pages use each component (in their saved or published version). */
export async function componentUsage(db: Db): Promise<Map<string, string[]>> {
	const rows = await db
		.select({ id: pages.id, draft: pages.draft, published: pages.published })
		.from(pages)
		.where(or(like(pages.draft, '%"componentId"%'), like(pages.published, '%"componentId"%')))
		.all();
	const usage = new Map<string, string[]>();
	for (const row of rows) {
		const ids = new Set<string>();
		for (const doc of [row.draft, row.published] as { sections?: SectionDoc[] }[]) {
			for (const s of doc?.sections ?? []) if (s.componentId) ids.add(s.componentId);
		}
		for (const id of ids) usage.set(id, [...(usage.get(id) ?? []), row.id]);
	}
	return usage;
}

/**
 * Where saving a component shows up: `live` published pages change at once; `drafts` pages use
 * it only in changes that aren't published yet, so they change when they're published.
 */
export async function componentReach(
	db: Db,
	componentId: string,
): Promise<{ live: number; drafts: number }> {
	const rows = await db
		.select({ status: pages.status, draft: pages.draft, published: pages.published })
		.from(pages)
		.where(or(like(pages.draft, '%"componentId"%'), like(pages.published, '%"componentId"%')))
		.all();
	const uses = (doc: unknown) =>
		((doc as { sections?: SectionDoc[] } | null)?.sections ?? []).some(
			(s) => s.componentId === componentId,
		);
	let live = 0;
	let drafts = 0;
	for (const row of rows) {
		if (row.status === "published" && uses(row.published)) live++;
		else if (uses(row.draft)) drafts++;
	}
	return { live, drafts };
}

export interface LibraryItem {
	id: string;
	name: string;
	kind: "section" | "code" | "repo";
	description: string;
	sectionType: string | null;
	usedOn: number;
	updatedBy: string | null;
	updatedAt: number | null;
	fields: ComponentField[];
	html: string;
	css: string;
}

export async function listLibrary(db: Db): Promise<LibraryItem[]> {
	const [rows, usage] = await Promise.all([
		db
			.select({ c: components, who: users.name, email: users.email })
			.from(components)
			.leftJoin(users, eq(users.id, components.updatedBy))
			.orderBy(desc(components.updatedAt))
			.all(),
		componentUsage(db),
	]);
	return [
		...rows.map(({ c, who, email }) => ({
			id: c.id,
			name: c.name,
			kind: c.kind,
			description: c.description,
			sectionType: (c.section as SectionDoc | null)?.type ?? null,
			usedOn: usage.get(c.id)?.length ?? 0,
			updatedBy: who ?? email ?? null,
			updatedAt: c.updatedAt.getTime(),
			fields: (c.fields as ComponentField[] | null) ?? [],
			html: c.html,
			css: c.css,
		})),
		...REPO_COMPONENTS.map((c) => ({
			id: c.id,
			name: c.name,
			kind: "repo" as const,
			description: c.description,
			sectionType: null,
			usedOn: usage.get(c.id)?.length ?? 0,
			updatedBy: null,
			updatedAt: null,
			fields: c.fields,
			html: c.html,
			css: c.css,
		})),
	];
}

export async function getComponent(db: Db, id: string): Promise<ComponentInfo | null> {
	const repo = repoComponent(id);
	if (repo) return { ...repo, kind: "code", section: null };
	const row = await db.select().from(components).where(eq(components.id, id)).get();
	return row ? toInfo(row) : null;
}

export function cleanName(v: unknown): string {
	return typeof v === "string" ? v.trim().slice(0, 60) : "";
}

export async function createComponent(
	db: Db,
	input: {
		name: string;
		kind: "section" | "code";
		section?: SectionDoc | null;
		html?: string;
		css?: string;
		fields?: unknown;
		description?: string;
	},
	actorId: string,
): Promise<ComponentRow> {
	const content = await withCurrentAddresses(db, {
		section: input.section ?? null,
		html: (input.html ?? "").slice(0, 100_000),
		css: (input.css ?? "").slice(0, 100_000),
	});
	return (await db
		.insert(components)
		.values({
			...content,
			name: input.name,
			kind: input.kind,
			description: input.description ?? "",
			fields: input.kind === "code" ? cleanFields(input.fields) : null,
			createdBy: actorId,
			updatedBy: actorId,
		})
		.returning()
		.get())!;
}

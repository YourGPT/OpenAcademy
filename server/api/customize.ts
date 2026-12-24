/**
 * Settings › Appearance, Pages, Components and Team members. Mounted at /api/admin.
 */
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { components, pages, shareLinks, teamInvites } from "../../db/schema";
import { isValidEmail, normalizeEmail, siteOrigin } from "../env";
import { isReservedAddress } from "../lib/addresses";
import { parseDate } from "../lib/dates";
import {
	builtinName,
	cleanSection,
	type PageDoc,
	type SectionDoc,
	STARTERS,
	type StarterId,
	sectionType,
} from "../lib/page-model";
import { can, isRole } from "../lib/permissions";
import { cleanFields } from "../lib/repo-components";
import { getSetting, setSetting } from "../lib/settings";
import { applyTemplate, readThemeFile, TEMPLATES, themeFile } from "../lib/theme";
import { audit } from "../services/accounts";
import { cleanName, componentUsage, createComponent, getComponent } from "../services/components";
import {
	cleanPageSlug,
	createPage,
	deletePage,
	docOf,
	enabledLocales,
	ensureBuiltinPage,
	publishPage,
	refreshPagesUsing,
	saveDraft,
	unpublishPage,
	writeContents,
} from "../services/pages";
import {
	cleanCourseAccess,
	INVITABLE,
	inviteMembers,
	resendInvite,
	transferOwnership,
	updateMember,
} from "../services/team";
import { publishTheme, readTheme } from "../services/theme";
import { type ApiContext, apiError, type HonoEnv, readJson, requirePermission } from "./types";

export const customize = new Hono<HonoEnv>();

// ---------------------------------------------------------------------------
// Appearance
// ---------------------------------------------------------------------------

/** Publishes the editor's changes: the theme, the academy's name and the home page's sections. */
customize.put("/appearance", requirePermission("settings.edit"), async (c) => {
	const body = await readJson<{ theme: unknown; name: string; home: unknown }>(c);
	if (!body?.theme) return apiError(c, 400, "invalid_body");
	const db = c.get("db");
	const actor = c.get("session")!.user;
	const theme = await publishTheme(c.env, db, body.theme, actor.id);
	const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
	if (name) {
		const academy = await getSetting(db, "academy");
		if (academy.name !== name) await setSetting(db, "academy", { ...academy, name }, actor.id);
	}
	if (body.home && typeof body.home === "object") {
		const home = await ensureBuiltinPage(db, "@home");
		const order = Array.isArray((body.home as { sections?: unknown }).sections)
			? ((body.home as { sections: { id: string; hidden?: boolean }[] }).sections ?? [])
			: [];
		// The editor only moves and hides the home page's sections. It changes the published page
		// and the builder's draft alike, without publishing other unpublished edits.
		const arrange = (doc: PageDoc): PageDoc => {
			const byId = new Map(doc.sections.map((s) => [s.id, s]));
			const next: SectionDoc[] = [];
			for (const o of order) {
				const s = byId.get(o?.id);
				if (!s) continue;
				const { hidden: _, ...rest } = s;
				next.push(o.hidden === true ? { ...rest, hidden: true } : rest);
			}
			for (const s of doc.sections) if (!next.some((x) => x.id === s.id)) next.push(s);
			return { ...doc, sections: next };
		};
		const draft = arrange(docOf(home.draft));
		const published = home.published ? arrange(docOf(home.published)) : draft;
		if (
			JSON.stringify(draft) !== JSON.stringify(home.draft) ||
			JSON.stringify(published) !== JSON.stringify(home.published)
		) {
			await db
				.update(pages)
				.set({ draft, published, status: "published", updatedBy: actor.id })
				.where(eq(pages.id, home.id));
			await writeContents(c.env, db, { ...home, published }, published);
		}
	}
	return c.json({ ok: true, theme });
});

/** "Use template" on the Appearance screen: switches and publishes at once. */
customize.post("/appearance/template", requirePermission("settings.edit"), async (c) => {
	const body = await readJson<{ template: string }>(c);
	const template = String(body?.template ?? "");
	if (!TEMPLATES.some((t) => t.id === template)) return apiError(c, 400, "unknown_template");
	const db = c.get("db");
	const theme = applyTemplate(await readTheme(db), template);
	await publishTheme(c.env, db, theme, c.get("session")!.user.id);
	return c.json({ ok: true, theme });
});

customize.get("/appearance/export", requirePermission("settings.edit"), async (c) => {
	const theme = await readTheme(c.get("db"));
	c.header("content-disposition", `attachment; filename="academy-theme.json"`);
	return c.body(JSON.stringify(themeFile(theme), null, 2), 200, {
		"content-type": "application/json",
	});
});

customize.post("/appearance/import", requirePermission("settings.edit"), async (c) => {
	const body = await readJson<Record<string, unknown>>(c);
	const theme = readThemeFile(body);
	if (!theme) return apiError(c, 422, "not_a_theme_file");
	const db = c.get("db");
	const published = await publishTheme(c.env, db, theme, c.get("session")!.user.id);
	return c.json({ ok: true, theme: published });
});

const IMAGE_TYPES: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
	"image/svg+xml": "svg",
	"image/gif": "gif",
	"image/x-icon": "ico",
	"image/vnd.microsoft.icon": "ico",
};
const BRANDING = {
	logo: "branding.logoKey",
	logoDark: "branding.logoDarkKey",
	favicon: "branding.faviconKey",
} as const;

async function readImage(c: ApiContext, maxBytes: number) {
	const form = await c.req.formData().catch(() => null);
	const file = form?.get("file");
	if (!file || typeof file === "string") return { error: "file_required" as const };
	const ext = IMAGE_TYPES[file.type];
	if (!ext) return { error: "unsupported_type" as const };
	if (file.size > maxBytes) return { error: "too_large" as const };
	return { file, ext };
}

customize.post("/branding/:kind", requirePermission("settings.edit"), async (c) => {
	const kind = c.req.param("kind") as keyof typeof BRANDING;
	if (!(kind in BRANDING)) return apiError(c, 404, "not_found");
	const got = await readImage(c, 1024 * 1024);
	if ("error" in got) return apiError(c, 400, got.error!);
	const key = `branding/${kind}-${Date.now()}.${got.ext}`;
	await c.env.FILES.put(key, await got.file.arrayBuffer(), {
		httpMetadata: {
			contentType: got.file.type,
			cacheControl: "public, max-age=31536000, immutable",
		},
	});
	const db = c.get("db");
	await setSetting(db, BRANDING[kind], key, c.get("session")!.user.id);
	await audit(db, c.get("session")!.user.id, "branding.update", null, {
		text: kind === "favicon" ? "replaced the favicon" : "replaced the logo",
	});
	return c.json({ ok: true, url: `/files/${key}` });
});

customize.delete("/branding/:kind", requirePermission("settings.edit"), async (c) => {
	const kind = c.req.param("kind") as keyof typeof BRANDING;
	if (!(kind in BRANDING)) return apiError(c, 404, "not_found");
	await setSetting(c.get("db"), BRANDING[kind], null, c.get("session")!.user.id);
	return c.json({ ok: true });
});

/** Images for page sections and components. */
customize.post("/images", requirePermission("pages.edit"), async (c) => {
	const got = await readImage(c, 4 * 1024 * 1024);
	if ("error" in got) return apiError(c, 400, got.error!);
	const key = `pages/${crypto.randomUUID()}.${got.ext}`;
	await c.env.FILES.put(key, await got.file.arrayBuffer(), {
		httpMetadata: {
			contentType: got.file.type,
			cacheControl: "public, max-age=31536000, immutable",
		},
	});
	return c.json({ ok: true, url: `/files/${key}` });
});

/** Owner only: let code components run scripts (still sandboxed). */
customize.put("/system/component-scripts", requirePermission("components.scripts"), async (c) => {
	const body = await readJson<{ enabled: boolean }>(c);
	const db = c.get("db");
	const enabled = body?.enabled === true;
	await setSetting(db, "components.scripts", enabled, c.get("session")!.user.id);
	await audit(db, c.get("session")!.user.id, "system.component_scripts", null, {
		text: enabled ? "let code components run scripts" : "turned off scripts in code components",
	});
	return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

customize.post("/pages", requirePermission("pages.edit"), async (c) => {
	const body = await readJson<{ name: string; slug: string; starter: StarterId }>(c);
	const name = cleanName(body?.name);
	if (!name) return apiError(c, 400, "name_required");
	const slug = cleanPageSlug(body?.slug || name);
	if (!slug) return apiError(c, 400, "address_required");
	if (isReservedAddress(slug)) return apiError(c, 409, "address_reserved");
	const db = c.get("db");
	if (await addressTaken(db, slug)) return apiError(c, 409, "address_taken");
	const starter = STARTERS.some((s) => s.id === body?.starter) ? body!.starter! : "blank";
	const row = await createPage(db, { name, slug, starter }, c.get("session")!.user.id);
	return c.json({ ok: true, id: row.id, slug: row.slug });
});

/** "Edit sections" on a built-in page: makes its row on first use. */
customize.post("/pages/builtin", requirePermission("pages.edit"), async (c) => {
	const body = await readJson<{ slug: string }>(c);
	const slug = String(body?.slug ?? "");
	if (!["@home", "@courses", "@before-call"].includes(slug)) return apiError(c, 404, "not_found");
	const row = await ensureBuiltinPage(c.get("db"), slug);
	if (!row.name || row.name === slug)
		await c
			.get("db")
			.update(pages)
			.set({ name: builtinName(slug) })
			.where(eq(pages.id, row.id));
	return c.json({ ok: true, id: row.id });
});

/** A page's address can't be another page's or a share link's. */
async function addressTaken(db: ApiContext["var"]["db"], slug: string) {
	return Boolean(
		(await db.select({ id: pages.id }).from(pages).where(eq(pages.slug, slug)).get()) ??
			(await db
				.select({ id: shareLinks.id })
				.from(shareLinks)
				.where(eq(shareLinks.slug, slug))
				.get()),
	);
}

async function findPage(c: ApiContext, id: string) {
	return c.get("db").select().from(pages).where(eq(pages.id, id)).get();
}

customize.put("/pages/:id", requirePermission("pages.edit"), async (c) => {
	const page = await findPage(c, c.req.param("id"));
	if (!page) return apiError(c, 404, "not_found");
	const body = await readJson<{ doc: unknown; name: string; slug: string }>(c);
	if (!body?.doc) return apiError(c, 400, "invalid_body");
	const db = c.get("db");
	const role = c.get("session")!.user.role;
	let name: string | undefined;
	let slug: string | undefined;
	if (page.kind === "custom") {
		name = cleanName(body.name) || undefined;
		slug = body.slug === undefined ? undefined : cleanPageSlug(body.slug);
		if (slug === "") return apiError(c, 400, "address_required");
		if (slug && slug !== page.slug) {
			if (isReservedAddress(slug)) return apiError(c, 409, "address_reserved");
			if (await addressTaken(db, slug)) return apiError(c, 409, "address_taken");
		}
	}
	const doc = await saveDraft(db, page, body.doc, {
		allowCode: can(role, "components.edit"),
		actorId: c.get("session")!.user.id,
		name,
		slug,
	});
	// A live page's new address waits in the draft for the next publish.
	const live = page.status === "published" || !slug ? page.slug : slug;
	return c.json({ ok: true, doc, slug: live });
});

customize.post("/pages/:id/publish", requirePermission("pages.edit"), async (c) => {
	const page = await findPage(c, c.req.param("id"));
	if (!page) return apiError(c, 404, "not_found");
	const body = await readJson<{ publishAt: string | null }>(c);
	let publishAt: Date | null = null;
	if (body?.publishAt) {
		const at = parseDate(body.publishAt);
		if (!at) return apiError(c, 400, "invalid_date");
		publishAt = at.getTime() > Date.now() ? at : null;
	}
	if (page.kind === "builtin") publishAt = null;
	const db = c.get("db");
	// Someone may have taken the new address since it was typed.
	const slug = docOf(page.draft).slug;
	if (slug && slug !== page.slug && (await addressTaken(db, slug)))
		return apiError(c, 409, "address_taken");
	const result = await publishPage(c.env, db, page, {
		publishAt,
		actorId: c.get("session")!.user.id,
	});
	return c.json({ ok: true, ...result });
});

customize.post("/pages/:id/unpublish", requirePermission("pages.edit"), async (c) => {
	const page = await findPage(c, c.req.param("id"));
	if (!page) return apiError(c, 404, "not_found");
	if (page.kind === "builtin") return apiError(c, 409, "builtin");
	await unpublishPage(c.env, c.get("db"), page, c.get("session")!.user.id);
	return c.json({ ok: true });
});

customize.post("/pages/:id/duplicate", requirePermission("pages.edit"), async (c) => {
	const page = await findPage(c, c.req.param("id"));
	if (page?.kind !== "custom") return apiError(c, 404, "not_found");
	const db = c.get("db");
	let slug = `${page.slug}-copy`;
	for (let i = 2; await addressTaken(db, slug); i++) slug = `${page.slug}-copy-${i}`;
	const row = (await db
		.insert(pages)
		.values({
			slug,
			kind: "custom",
			name: `${page.name} (copy)`.slice(0, 60),
			status: "draft",
			draft: { ...docOf(page.draft), slug: undefined },
			updatedBy: c.get("session")!.user.id,
		})
		.returning()
		.get())!;
	return c.json({ ok: true, id: row.id });
});

customize.delete("/pages/:id", requirePermission("pages.edit"), async (c) => {
	const page = await findPage(c, c.req.param("id"));
	if (!page) return apiError(c, 404, "not_found");
	if (page.kind === "builtin") return apiError(c, 409, "builtin");
	const actor = c.get("session")!.user;
	// The menus belong to Appearance, so only roles that can change it clean them up.
	const removeLinks = c.req.query("links") === "remove" && can(actor.role, "settings.edit");
	await deletePage(c.env, c.get("db"), page, actor.id, { removeLinks });
	return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

const EXAMPLE_COMPONENT = {
	html: `<section class="box">\n  <p>{{ text }}</p>\n</section>\n`,
	css: `.box {\n  padding: 16px 20px;\n  border-radius: var(--radius-lg);\n  border: 1px solid var(--border);\n}\n`,
	fields: [{ key: "text", label: "Text", type: "text", perLanguage: true, required: true }],
};

/** A code component (owners and admins) or a section saved from the builder (editors too). */
customize.post("/components", requirePermission("pages.edit"), async (c) => {
	const body = await readJson<{
		kind: "section" | "code";
		name: string;
		section: unknown;
		from: string;
		html: string;
		css: string;
		fields: unknown;
	}>(c);
	const db = c.get("db");
	const actor = c.get("session")!.user;
	const name = cleanName(body?.name);
	if (!name) return apiError(c, 400, "name_required");
	if (body?.kind === "code") {
		if (!can(actor.role, "components.edit")) return apiError(c, 403, "forbidden");
		// "Copy to library" from a repo component, what was sent, or an example.
		const source = body.from ? await getComponent(db, body.from) : null;
		const base =
			source ??
			(typeof body.html === "string" ? { html: "", css: "", fields: [] } : EXAMPLE_COMPONENT);
		const row = await createComponent(
			db,
			{
				name,
				kind: "code",
				html: typeof body.html === "string" ? body.html : base.html,
				css: typeof body.css === "string" ? body.css : base.css,
				fields: body.fields ?? base.fields,
				description:
					source?.kind === "code" ? (source as { description?: string }).description : "",
			},
			actor.id,
		);
		await audit(db, actor.id, "component.create", row.id, {
			text: `created the component ${name}`,
		});
		return c.json({ ok: true, id: row.id });
	}
	const { locales } = await enabledLocales(db);
	const section = cleanSection(body?.section, {
		locales,
		allowCode: can(actor.role, "components.edit"),
	});
	if (!section || section.type === "component" || sectionType(section.type)?.locked)
		return apiError(c, 400, "invalid_section");
	const row = await createComponent(
		db,
		{
			name,
			kind: "section",
			section: { ...section, show: { desktop: true, phone: true, signedIn: false } },
		},
		actor.id,
	);
	await audit(db, actor.id, "component.create", row.id, { text: `saved ${name} as a component` });
	return c.json({ ok: true, id: row.id });
});

customize.put("/components/:id", requirePermission("pages.edit"), async (c) => {
	const db = c.get("db");
	const actor = c.get("session")!.user;
	const row = await db
		.select()
		.from(components)
		.where(eq(components.id, c.req.param("id")))
		.get();
	if (!row) return apiError(c, 404, "not_found");
	const body = await readJson<{
		name: string;
		html: string;
		css: string;
		fields: unknown;
		section: unknown;
	}>(c);
	if (!body) return apiError(c, 400, "invalid_body");
	const name = cleanName(body.name) || row.name;
	if (row.kind === "code") {
		if (!can(actor.role, "components.edit")) return apiError(c, 403, "forbidden");
		await db
			.update(components)
			.set({
				name,
				html: typeof body.html === "string" ? body.html.slice(0, 100_000) : row.html,
				css: typeof body.css === "string" ? body.css.slice(0, 100_000) : row.css,
				fields: body.fields === undefined ? row.fields : cleanFields(body.fields),
				updatedBy: actor.id,
			})
			.where(eq(components.id, row.id));
	} else {
		const { locales } = await enabledLocales(db);
		const section =
			body.section === undefined
				? row.section
				: cleanSection(body.section, {
						locales,
						allowCode: can(actor.role, "components.edit"),
					});
		if (!section) return apiError(c, 400, "invalid_section");
		await db
			.update(components)
			.set({ name, section, updatedBy: actor.id })
			.where(eq(components.id, row.id));
	}
	const updated = await refreshPagesUsing(c.env, db, row.id);
	await audit(db, actor.id, "component.update", row.id, {
		text: `changed the component ${name}${updated ? ` on ${updated} page${updated === 1 ? "" : "s"}` : ""}`,
	});
	return c.json({ ok: true, pagesUpdated: updated });
});

customize.delete("/components/:id", requirePermission("pages.edit"), async (c) => {
	const db = c.get("db");
	const actor = c.get("session")!.user;
	const row = await db
		.select()
		.from(components)
		.where(eq(components.id, c.req.param("id")))
		.get();
	if (!row) return apiError(c, 404, "not_found");
	if (row.kind === "code" && !can(actor.role, "components.edit"))
		return apiError(c, 403, "forbidden");
	const used = (await componentUsage(db)).get(row.id)?.length ?? 0;
	if (used) return apiError(c, 409, "in_use", { pages: used });
	await db.delete(components).where(eq(components.id, row.id));
	await audit(db, actor.id, "component.delete", row.id, {
		text: `deleted the component ${row.name}`,
	});
	return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Team members
// ---------------------------------------------------------------------------

customize.post("/team/invite", requirePermission("team.manage"), async (c) => {
	const body = await readJson<{ emails: string | string[]; role: string; courseAccess: unknown }>(
		c,
	);
	const role = body?.role;
	if (!isRole(role) || !INVITABLE.includes(role)) return apiError(c, 400, "invalid_role");
	const raw = Array.isArray(body?.emails) ? body!.emails.join(",") : String(body?.emails ?? "");
	const emails = [
		...new Set(
			raw
				.split(/[\s,;]+/)
				.map(normalizeEmail)
				.filter(Boolean),
		),
	];
	if (!emails.length) return apiError(c, 400, "email_required");
	const bad = emails.filter((e) => !isValidEmail(e));
	if (bad.length) return apiError(c, 400, "invalid_email", { emails: bad });
	if (emails.length > 20) return apiError(c, 400, "too_many");
	const db = c.get("db");
	const actor = c.get("session")!.user;
	const courseAccess = await cleanCourseAccess(db, role, body?.courseAccess);
	if (role === "editor" && courseAccess && !courseAccess.length)
		return apiError(c, 400, "courses_required");
	const result = await inviteMembers(c.env, db, {
		emails,
		role,
		courseAccess,
		actor,
		origin: siteOrigin(c.env, c.req.raw),
	});
	return c.json({ ok: true, ...result });
});

customize.post("/team/invites/:id/resend", requirePermission("team.manage"), async (c) => {
	const db = c.get("db");
	const invite = await db
		.select()
		.from(teamInvites)
		.where(eq(teamInvites.id, c.req.param("id")))
		.get();
	if (!invite || invite.acceptedAt) return apiError(c, 404, "not_found");
	const sent = await resendInvite(
		c.env,
		db,
		invite,
		c.get("session")!.user,
		siteOrigin(c.env, c.req.raw),
	);
	return c.json({ ok: true, sent });
});

customize.delete("/team/invites/:id", requirePermission("team.manage"), async (c) => {
	const db = c.get("db");
	const invite = await db
		.select()
		.from(teamInvites)
		.where(eq(teamInvites.id, c.req.param("id")))
		.get();
	if (!invite || invite.acceptedAt) return apiError(c, 404, "not_found");
	await db.delete(teamInvites).where(eq(teamInvites.id, invite.id));
	await audit(db, c.get("session")!.user.id, "team.invite_cancel", invite.id, {
		text: `cancelled the invite to ${invite.email}`,
	});
	return c.json({ ok: true });
});

const TEAM_ERRORS = {
	not_found: 404,
	forbidden: 403,
	owner_fixed: 409,
	last_owner: 409,
	yourself: 409,
	invalid_role: 400,
} as const;

customize.patch("/team/members/:id", requirePermission("team.manage"), async (c) => {
	const body = await readJson<{ role: string; courseAccess: unknown }>(c);
	if (!body) return apiError(c, 400, "invalid_body");
	const db = c.get("db");
	const patch: {
		role?: Parameters<typeof updateMember>[3]["role"];
		courseAccess?: string[] | null;
	} = {};
	if (body.role !== undefined) {
		if (!isRole(body.role)) return apiError(c, 400, "invalid_role");
		patch.role = body.role;
	}
	if (body.courseAccess !== undefined) {
		patch.courseAccess = await cleanCourseAccess(db, patch.role ?? "editor", body.courseAccess);
		if (patch.courseAccess && !patch.courseAccess.length)
			return apiError(c, 400, "courses_required");
	}
	const error = await updateMember(db, c.get("session")!.user, c.req.param("id"), patch);
	if (error) return apiError(c, TEAM_ERRORS[error], error);
	return c.json({ ok: true });
});

customize.delete("/team/members/:id", requirePermission("team.manage"), async (c) => {
	const error = await updateMember(c.get("db"), c.get("session")!.user, c.req.param("id"), {
		role: null,
	});
	if (error) return apiError(c, TEAM_ERRORS[error], error);
	return c.json({ ok: true });
});

customize.post("/team/members/:id/owner", requirePermission("team.manage"), async (c) => {
	const error = await transferOwnership(c.get("db"), c.get("session")!.user, c.req.param("id"));
	if (error) return apiError(c, TEAM_ERRORS[error], error);
	return c.json({ ok: true });
});

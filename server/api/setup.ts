/**
 * The first-run setup wizard: check the deploy, confirm the admin (through /api/auth with
 * purpose "setup"), name the academy, add the chatbot, done. Steps after the first need the
 * Owner's session.
 */

import { Hono } from "hono";
import { languages } from "../../db/schema";
import { isLocale, type Locale } from "../../locales";
import { siteOrigin } from "../env";
import { can } from "../lib/permissions";
import { checkR2AndCors } from "../lib/r2";
import { getSetting, isSetupComplete, setSetting, type Template } from "../lib/settings";
import { parseWidgetId } from "../lib/tutor";
import { audit } from "../services/accounts";
import { getSetupState } from "../services/setup";
import { clearThemeCache } from "../services/theme";
import { type ApiContext, apiError, type HonoEnv, readJson } from "./types";

export const setup = new Hono<HonoEnv>();

const TEMPLATES: Template[] = ["classic", "editorial", "studio"];
const LOGO_TYPES: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
	"image/svg+xml": "svg",
};
const MAX_LOGO_BYTES = 1024 * 1024;

/** The Owner during setup; afterwards anyone with settings.edit. */
function canConfigure(c: ApiContext): boolean {
	const role = c.get("session")?.user.role;
	return role === "owner" || can(role, "settings.edit");
}

setup.get("/status", async (c) => {
	const db = c.get("db");
	if ((await isSetupComplete(db)) && !canConfigure(c))
		return c.json({ ok: true, complete: true });
	return c.json({ ok: true, ...(await getSetupState(c.env, db, c.get("session"), c.req.raw)) });
});

setup.post("/academy", async (c) => {
	if (!canConfigure(c)) return apiError(c, 403, "forbidden");
	const body = await readJson<{ name: string; template: Template; locales: string[] }>(c);
	if (!body) return apiError(c, 400, "invalid_body");
	const name = String(body.name ?? "")
		.trim()
		.slice(0, 80);
	if (!name) return apiError(c, 400, "name_required");
	const template = TEMPLATES.includes(body.template as Template)
		? (body.template as Template)
		: "classic";
	const picked = Array.isArray(body.locales) ? body.locales.filter(isLocale) : [];
	const locales: Locale[] = picked.length ? [...new Set(picked)] : ["en"];

	const db = c.get("db");
	const userId = c.get("session")!.user.id;
	await setSetting(db, "academy", { ...(await getSetting(db, "academy")), name }, userId);
	await setSetting(db, "appearance.template", template, userId);
	// The first language picked is the default, and stays at the root of the site.
	await db.delete(languages);
	await db.insert(languages).values(
		locales.map((code, position) => ({
			code,
			enabled: true,
			isDefault: position === 0,
			position,
		})),
	);
	// The theme follows the template picked here until Appearance changes it.
	if (!(await getSetting(db, "appearance.theme"))) await clearThemeCache(c.env);
	await audit(db, userId, "settings.academy", null, { name, template, locales });
	return c.json({ ok: true });
});

setup.post("/logo", async (c) => {
	if (!canConfigure(c)) return apiError(c, 403, "forbidden");
	const form = await c.req.formData().catch(() => null);
	const file = form?.get("logo");
	if (!file || typeof file === "string") return apiError(c, 400, "file_required");
	const ext = LOGO_TYPES[file.type];
	if (!ext) return apiError(c, 400, "unsupported_type");
	if (file.size > MAX_LOGO_BYTES) return apiError(c, 400, "too_large");
	const key = `branding/logo-${Date.now()}.${ext}`;
	await c.env.FILES.put(key, await file.arrayBuffer(), {
		httpMetadata: {
			contentType: file.type,
			cacheControl: "public, max-age=31536000, immutable",
		},
	});
	const db = c.get("db");
	await setSetting(db, "branding.logoKey", key, c.get("session")!.user.id);
	return c.json({ ok: true, logoUrl: `/files/${key}` });
});

setup.post("/chatbot", async (c) => {
	if (!canConfigure(c)) return apiError(c, 403, "forbidden");
	const body = await readJson<{ widgetCode: string | null }>(c);
	if (!body) return apiError(c, 400, "invalid_body");
	const code = body.widgetCode ? String(body.widgetCode).slice(0, 5000) : "";
	const db = c.get("db");
	const current = await getSetting(db, "tutor");
	if (!code.trim()) {
		await setSetting(
			db,
			"tutor",
			{ ...current, widgetId: null, widgetCode: null },
			c.get("session")!.user.id,
		);
		return c.json({ ok: true, widgetId: null });
	}
	const widgetId = parseWidgetId(code);
	if (!widgetId) return apiError(c, 422, "widget_id_not_found");
	await setSetting(
		db,
		"tutor",
		{ ...current, widgetId, widgetCode: code },
		c.get("session")!.user.id,
	);
	return c.json({ ok: true, widgetId });
});

/** Checks the R2 keys and sets the bucket's CORS rule for SITE_URL. */
setup.post("/r2", async (c) => {
	// Deploy settings belong to the Owner.
	if (!can(c.get("session")?.user.role, "system.manage")) return apiError(c, 403, "forbidden");
	const result = await checkR2AndCors(c.env, siteOrigin(c.env, c.req.raw), c.get("db"));
	return c.json({ ok: true, result });
});

setup.post("/finish", async (c) => {
	if (c.get("session")?.user.role !== "owner") return apiError(c, 403, "forbidden");
	const db = c.get("db");
	if (!(await isSetupComplete(db))) {
		await setSetting(db, "setup.completedAt", Date.now(), c.get("session")!.user.id);
		await audit(db, c.get("session")!.user.id, "setup.finished");
	}
	return c.json({ ok: true });
});

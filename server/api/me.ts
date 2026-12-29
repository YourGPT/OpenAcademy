import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { users } from "../../db/schema";
import { isLocale } from "../../locales";
import { plainName } from "../lib/names";
import { toSessionUser } from "../services/accounts";
import { apiError, type HonoEnv, readJson, requireUser } from "./types";

export const me = new Hono<HonoEnv>();

me.get("/", (c) => c.json({ ok: true, user: c.get("session")?.user ?? null }));

/** Everyday account changes from the account menu: language, course news, name. */
me.patch("/", requireUser, async (c) => {
	const body = await readJson<{ locale: string; newsOptIn: boolean; name: string | null }>(c);
	if (!body) return apiError(c, 400, "invalid_body");
	const patch: Partial<typeof users.$inferInsert> = {};
	if (body.locale !== undefined) {
		if (!isLocale(body.locale)) return apiError(c, 400, "invalid_locale");
		patch.locale = body.locale;
	}
	if (body.newsOptIn !== undefined) patch.newsOptIn = body.newsOptIn === true;
	if (body.name !== undefined) {
		const name = body.name === null ? null : plainName(String(body.name)).slice(0, 120);
		patch.name = name || null;
	}
	const session = c.get("session")!;
	const db = c.get("db");
	const updated = Object.keys(patch).length
		? await db.update(users).set(patch).where(eq(users.id, session.user.id)).returning().get()
		: await db.select().from(users).where(eq(users.id, session.user.id)).get();
	if (!updated) return apiError(c, 404, "not_found");
	return c.json({ ok: true, user: toSessionUser(updated) });
});

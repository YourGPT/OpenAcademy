/** Settings › API keys & MCP (mounted at /api/admin). Needs a signed-in session: a key can't manage keys. */
import { Hono } from "hono";
import { createKey, renameKey, revokeKey } from "../services/api-keys";
import { apiError, type HonoEnv, readJson, requirePermission } from "./types";

export const apiKeysAdmin = new Hono<HonoEnv>();

/** The only answer that holds the full key. */
apiKeysAdmin.post("/api-keys", requirePermission("api.manage"), async (c) => {
	const body = await readJson<{ name: string; access: string; expiresInDays: number | null }>(c);
	if (!body) return apiError(c, 400, "invalid_body");
	const made = await createKey(c.get("db"), c.get("session")!.user.id, body);
	if (!made.ok) return apiError(c, made.error === "too_many_keys" ? 409 : 422, made.error);
	return c.json({ ok: true, id: made.id, token: made.token });
});

const RENAME_STATUS = {
	not_found: 404,
	forbidden: 403,
	name_required: 422,
	key_revoked: 409,
} as const;

apiKeysAdmin.patch("/api-keys/:id", requirePermission("api.manage"), async (c) => {
	const body = await readJson<{ name: string }>(c);
	if (!body) return apiError(c, 400, "invalid_body");
	const error = await renameKey(
		c.get("db"),
		c.get("session")!.user,
		c.req.param("id"),
		body.name,
	);
	if (error) return apiError(c, RENAME_STATUS[error], error);
	return c.json({ ok: true });
});

apiKeysAdmin.delete("/api-keys/:id", requirePermission("api.manage"), async (c) => {
	const error = await revokeKey(c.get("db"), c.get("session")!.user, c.req.param("id"));
	if (error) return apiError(c, error === "not_found" ? 404 : 403, error);
	return c.json({ ok: true });
});

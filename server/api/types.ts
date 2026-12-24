import type { Context, MiddlewareHandler } from "hono";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { can, type Permission } from "../lib/permissions";
import type { CurrentSession } from "../lib/session";

export type HonoEnv = {
	Bindings: AppEnv;
	Variables: {
		db: Db;
		session: CurrentSession | null;
	};
};

export type ApiContext = Context<HonoEnv>;

export const apiError = (
	c: ApiContext,
	status: 400 | 401 | 403 | 404 | 405 | 409 | 410 | 413 | 422 | 429 | 500,
	error: string,
	extra?: Record<string, unknown>,
) => c.json({ ok: false, error, ...extra }, status);

/** Requires a signed-in person. */
export const requireUser: MiddlewareHandler<HonoEnv> = async (c, next) => {
	if (!c.get("session")) return apiError(c, 401, "sign_in_required");
	await next();
};

/** Requires a team role that has `permission`. */
export const requirePermission =
	(permission: Permission): MiddlewareHandler<HonoEnv> =>
	async (c, next) => {
		const session = c.get("session");
		if (!session) return apiError(c, 401, "sign_in_required");
		if (!can(session.user.role, permission)) return apiError(c, 403, "forbidden");
		await next();
	};

/** Reads a JSON body, or returns null when it isn't JSON. */
export async function readJson<T = Record<string, unknown>>(
	c: ApiContext,
): Promise<Partial<T> | null> {
	try {
		const body = await c.req.json();
		return body && typeof body === "object" ? (body as Partial<T>) : null;
	} catch {
		return null;
	}
}

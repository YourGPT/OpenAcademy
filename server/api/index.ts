import { Hono } from "hono";
import { getDb } from "../db";
import { siteOrigin } from "../env";
import { getSession } from "../lib/session";
import { admin } from "./admin";
import { apiKeysAdmin } from "./api-keys";
import { assetsAdmin } from "./assets";
import { auth } from "./auth";
import { beforeCall } from "./before-call";
import { certification } from "./certification";
import { certificationAdmin } from "./certification-admin";
import { content } from "./content";
import { customize } from "./customize";
import { emails, emailsAdmin } from "./emails";
import { growth } from "./growth";
import { learning } from "./learning";
import { me } from "./me";
import { setup } from "./setup";
import { apiError, type HonoEnv } from "./types";
import { mcp, v1 } from "./v1";

export const api = new Hono<HonoEnv>();

// The management API and MCP take an API key, and never the session cookie. They come before the
// checks below, so those don't run for them.
api.route("/v1", v1);
api.route("/mcp", mcp);

/**
 * Changes must come from this site. SameSite=Lax cookies already stop most cross-site posts;
 * this also stops them from browsers that send no SameSite protection.
 */
api.use("*", async (c, next) => {
	// Webhooks from booking tools come from their servers, with a token and a signature instead.
	// So does an email app's own Unsubscribe button, with a signed link.
	const path = new URL(c.req.url).pathname;
	const hook = path.startsWith("/api/hooks/") || path === "/api/email/unsubscribe";
	if (!hook && c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.method !== "OPTIONS") {
		const origin = c.req.header("origin");
		const own = new URL(c.req.url).origin;
		if (!origin || (origin !== own && origin !== siteOrigin(c.env))) {
			return apiError(c, 403, "bad_origin");
		}
	}
	const db = getDb(c.env.DB);
	c.set("db", db);
	c.set("session", await getSession(c.env, db, c.req.raw, c.executionCtx));
	c.header("cache-control", "no-store");
	await next();
});

api.route("/auth", auth);
api.route("/me", me);
api.route("/setup", setup);
api.route("/admin", admin);
api.route("/admin", content);
api.route("/", learning);
api.route("/", certification);
api.route("/admin", certificationAdmin);
api.route("/admin", growth);
api.route("/admin", customize);
api.route("/admin", assetsAdmin);
api.route("/admin", emailsAdmin);
api.route("/admin", apiKeysAdmin);
api.route("/email", emails);
api.route("/", beforeCall);

if (import.meta.env.DEV) {
	// Local development and tests only: the last code sent to an address.
	api.get("/dev/last-code", async (c) => {
		const email = (c.req.query("email") ?? "").toLowerCase();
		const code = await c.env.KV.get(`dev:code:${email}`);
		return code ? c.json({ ok: true, code }) : apiError(c, 404, "no_code");
	});
}

// Without this, an address that doesn't exist would get the website's page for it. (notFound() isn't
// used here: this app is part of the Worker's.)
api.all("*", (c) => apiError(c, 404, "not_found"));
api.onError((error, c) => {
	console.error("[api]", error);
	return apiError(c, 500, "server_error");
});

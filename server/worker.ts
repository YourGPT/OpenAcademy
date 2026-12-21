/**
 * The Worker entry. Hono serves /api/* and /files/*; every other request goes to React Router,
 * which renders the page on the server. The same Worker runs the hourly cron and the job queue.
 */
import { Hono } from "hono";
import { createRequestHandler, RouterContextProvider } from "react-router";
import { api } from "./api";
import { appContext } from "./context";
import { getDb } from "./db";
import type { AppEnv } from "./env";
import { files } from "./files";
import { queue, scheduled } from "./jobs";
import { serveObject, verifyMediaSignature } from "./lib/media";
import { getSession } from "./lib/session";
import { getSiteInfo } from "./services/site";
import { loadTheme } from "./services/theme";

const requestHandler = createRequestHandler(
	() => import("virtual:react-router/server-build"),
	import.meta.env.MODE,
);

const app = new Hono<{ Bindings: AppEnv }>();

app.use("*", async (c, next) => {
	await next();
	const h = c.res.headers;
	h.set("x-content-type-options", "nosniff");
	h.set("referrer-policy", "strict-origin-when-cross-origin");
	if (!h.has("content-security-policy")) {
		h.set(
			"content-security-policy",
			"frame-ancestors 'self'; base-uri 'self'; object-src 'none'",
		);
	}
});

app.route("/api", api);
app.route("/files", files);

/** Course media from R2, with range requests for seeking. Links are signed by the pages. */
app.get("/media/*", async (c) => {
	const key = decodeURIComponent(new URL(c.req.url).pathname.slice("/media/".length));
	const db = getDb(c.env.DB);
	if (!key.startsWith("uploads/") || key.includes("..")) return c.notFound();
	if (
		!(await verifyMediaSignature(
			c.env,
			db,
			key,
			c.req.query("e") ?? null,
			c.req.query("s") ?? null,
		))
	) {
		return c.text("This link has expired. Reload the page.", 403);
	}
	return serveObject(c.env.FILES, key, c.req.raw);
});

app.all("*", async (c) => {
	const db = getDb(c.env.DB);
	const [session, site, theme] = await Promise.all([
		getSession(c.env, db, c.req.raw, c.executionCtx),
		getSiteInfo(db),
		loadTheme(c.env, db),
	]);
	const context = new RouterContextProvider(
		new Map([[appContext, { env: c.env, ctx: c.executionCtx, db, session, site, theme }]]),
	);
	return requestHandler(c.req.raw, context);
});

export default {
	fetch: app.fetch,
	scheduled,
	queue,
} satisfies ExportedHandler<AppEnv>;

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
import { getSetting } from "./lib/settings";
import { getSiteInfo } from "./services/site";
import { loadTheme } from "./services/theme";

const requestHandler = createRequestHandler(
	() => import("virtual:react-router/server-build"),
	import.meta.env.MODE,
);

const DEFAULT_FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="11" fill="#18181b"/><g transform="translate(10 10) scale(1.1667)" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z"/><path d="M22 10v6"/><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/></g></svg>`;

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
	// Captions can be edited in place, so browsers ask each time whether they changed.
	return serveObject(
		c.env.FILES,
		key,
		c.req.raw,
		key.endsWith(".vtt") ? "private, no-cache" : undefined,
	);
});

/**
 * Browsers ask for this on their own. The academy's favicon, else the default mark: the same
 * graduation cap on a dark tile as BrandMark (from Lucide, ISC license).
 */
app.get("/favicon.ico", async (c) => {
	const key = await getSetting(getDb(c.env.DB), "branding.faviconKey");
	c.header("cache-control", "public, max-age=3600");
	if (key) return c.redirect(`/files/${key}`);
	return c.body(DEFAULT_FAVICON, 200, { "content-type": "image/svg+xml" });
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

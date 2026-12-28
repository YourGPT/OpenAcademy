/**
 * The Worker under test: the same API, files, cron and queue handlers as server/worker.ts, without the
 * React Router page build (pages are covered by the Playwright tests in e2e/).
 */
import { Hono } from "hono";
import { api } from "../server/api";
import type { AppEnv } from "../server/env";
import { files, media } from "../server/files";
import { queue, scheduled } from "../server/jobs";

const app = new Hono<{ Bindings: AppEnv }>();
app.route("/api", api);
app.route("/files", files);
app.route("/media", media);

export default {
	fetch: app.fetch,
	scheduled,
	queue,
} satisfies ExportedHandler<AppEnv>;

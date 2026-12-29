import { Hono } from "hono";
import { isValidEmail, normalizeEmail, siteOrigin } from "../env";
import { issueCode } from "../lib/codes";
import { maskEmail } from "../lib/email";
import {
	type AccessMode,
	getSetting,
	getSettings,
	SETTING_DEFAULTS,
	type SettingKey,
	setSetting,
} from "../lib/settings";
import { audit } from "../services/accounts";
import { sendCode } from "../services/emails";
import {
	getTokenStatus,
	getUpdateState,
	queueTokenCheck,
	startUpdate,
} from "../services/one-click";
import { checkStream, sendExistingToStream, streamSummary } from "../services/video-delivery";
import { apiError, type HonoEnv, readJson, requirePermission } from "./types";

export const admin = new Hono<HonoEnv>();

admin.use("*", requirePermission("admin.access"));

// --- Settings › General -----------------------------------------------------------------------

const ACCESS_MODES: AccessMode[] = ["public", "email", "invite"];

admin.get("/settings/general", requirePermission("settings.edit"), async (c) => {
	const values = await getSettings(c.get("db"), ["academy", "access.mode", "notifications"]);
	return c.json({ ok: true, ...values });
});

admin.put("/settings/general", requirePermission("settings.edit"), async (c) => {
	const body = await readJson<{
		name: string;
		contactEmail: string;
		timeZone: string;
		accessMode: AccessMode;
		notifications: Record<string, boolean>;
	}>(c);
	if (!body) return apiError(c, 400, "invalid_body");
	const db = c.get("db");
	const userId = c.get("session")!.user.id;
	const current = await getSetting(db, "academy");

	const name = body.name !== undefined ? String(body.name).trim().slice(0, 80) : current.name;
	if (!name) return apiError(c, 400, "name_required");
	const contactEmail =
		body.contactEmail !== undefined
			? normalizeEmail(String(body.contactEmail))
			: current.contactEmail;
	if (contactEmail && !isValidEmail(contactEmail)) return apiError(c, 400, "invalid_email");
	const timeZone = body.timeZone !== undefined ? String(body.timeZone) : current.timeZone;
	try {
		new Intl.DateTimeFormat("en", { timeZone });
	} catch {
		return apiError(c, 400, "invalid_time_zone");
	}
	await setSetting(db, "academy", { name, contactEmail, timeZone }, userId);

	if (body.accessMode !== undefined) {
		if (!ACCESS_MODES.includes(body.accessMode)) return apiError(c, 400, "invalid_access_mode");
		await setSetting(db, "access.mode", body.accessMode, userId);
	}
	if (body.notifications && typeof body.notifications === "object") {
		const prev = await getSetting(db, "notifications");
		const next = { ...prev };
		for (const key of Object.keys(prev) as (keyof typeof prev)[]) {
			if (typeof body.notifications[key] === "boolean") next[key] = body.notifications[key];
		}
		await setSetting(db, "notifications", next, userId);
	}
	await audit(db, userId, "settings.general");
	return c.json({ ok: true });
});

// --- Settings › System ------------------------------------------------------------------------

/**
 * Video delivery: R2 (default) or Cloudflare Stream. Stream needs STREAM_API_TOKEN and a passed
 * "Check Stream" (which makes the key that signs playback tokens).
 */
admin.put("/system/video-delivery", requirePermission("system.manage"), async (c) => {
	const body = await readJson<{ delivery: string }>(c);
	const delivery = body?.delivery;
	if (delivery !== "r2" && delivery !== "stream") return apiError(c, 400, "invalid_delivery");
	const db = c.get("db");
	if (delivery === "stream") {
		if (!c.env.STREAM_API_TOKEN) return apiError(c, 409, "no_stream_token");
		const stream = await getSetting(db, "video.stream");
		if (!stream.ok || !stream.keyId) return apiError(c, 409, "check_stream_first");
	}
	const userId = c.get("session")!.user.id;
	await setSetting(db, "video.delivery", delivery, userId);
	await audit(db, userId, "system.video_delivery", null, { delivery });
	return c.json({ ok: true, summary: await streamSummary(db) });
});

admin.post("/system/stream/check", requirePermission("system.manage"), async (c) => {
	if (!c.env.STREAM_API_TOKEN) return apiError(c, 409, "no_stream_token");
	const db = c.get("db");
	const result = await checkStream(c.env, db, c.get("session")!.user.id);
	return c.json({
		ok: result.ok,
		error: result.error,
		accountId: result.accountId,
		checkedAt: result.checkedAt,
	});
});

/** Queues a copy to Stream for every published video that isn't there yet. */
admin.post("/system/stream/send-existing", requirePermission("system.manage"), async (c) => {
	const db = c.get("db");
	const delivery = await getSetting(db, "video.delivery");
	if (delivery !== "stream") return apiError(c, 409, "stream_off");
	const queued = await sendExistingToStream(c.env, db, siteOrigin(c.env, c.req.raw));
	await audit(db, c.get("session")!.user.id, "system.stream_send_existing", null, { queued });
	return c.json({ ok: true, queued });
});

// One-click updates. Only here: the management API and MCP have no operation for them.

/** Where the last update and the token check are. The System screen asks while one is running. */
admin.get("/system/update", requirePermission("system.manage"), async (c) => {
	const db = c.get("db");
	const [update, token] = await Promise.all([getUpdateState(db), getTokenStatus(c.env, db)]);
	return c.json({ ok: true, update, token });
});

admin.post("/system/update", requirePermission("system.manage"), async (c) => {
	const body = await readJson<{ version: string }>(c);
	if (typeof body?.version !== "string") return apiError(c, 400, "invalid_version");
	const db = c.get("db");
	const error = await startUpdate(c.env, db, c.get("session")!.user.id, body.version);
	if (error) return apiError(c, 409, error);
	return c.json({ ok: true, update: await getUpdateState(db) });
});

admin.post("/system/update/check-token", requirePermission("system.manage"), async (c) => {
	if (!c.env.CLOUDFLARE_API_TOKEN) return apiError(c, 409, "no_token");
	const db = c.get("db");
	await queueTokenCheck(c.env, db, c.get("session")!.user.id);
	return c.json({ ok: true, token: await getTokenStatus(c.env, db) });
});

/** Sends a test code to the signed-in Owner, to check that email reaches an inbox. */
admin.post("/system/test-email", requirePermission("system.manage"), async (c) => {
	const db = c.get("db");
	const user = c.get("session")!.user;
	const issued = await issueCode(c.env, db, {
		email: user.email,
		purpose: "test",
		locale: user.locale,
	});
	if (!issued.ok) return apiError(c, 429, "cooldown", { retryAfter: issued.retryAfter });
	const result = await sendCode(
		c.env,
		db,
		{ kind: "test-code", to: user.email, locale: user.locale, code: issued.code },
		`[academy] Test email for ${maskEmail(user.email)} went to the logs: no sender could send it.`,
	);
	return c.json({ ok: true, via: result.via, errors: result.errors });
});

const EXPORTED_SETTINGS = (Object.keys(SETTING_DEFAULTS) as SettingKey[]).filter(
	(k) =>
		k !== "auth.fallbackSecret" &&
		k !== "email.status" &&
		k !== "r2.status" &&
		k !== "video.stream" &&
		k !== "update.token",
);

/** Settings as JSON, to import into another academy like a theme. No secrets. */
admin.get("/system/export/settings", requirePermission("system.manage"), async (c) => {
	const db = c.get("db");
	const values = await getSettings(db, EXPORTED_SETTINGS);
	const languages = await c.env.DB.prepare(
		"SELECT code, enabled, is_default, position FROM languages ORDER BY position",
	).all();
	const body = JSON.stringify(
		{ exportedAt: new Date().toISOString(), settings: values, languages: languages.results },
		null,
		2,
	);
	return c.body(body, 200, {
		"content-type": "application/json; charset=utf-8",
		"content-disposition": `attachment; filename="academy-settings-${new Date().toISOString().slice(0, 10)}.json"`,
	});
});

/** Tables left out of the download: short-lived rows, and API keys (a restore mustn't revive revoked ones). */
const SKIP_ROWS = new Set(["sessions", "login_codes", "rate_limits", "api_keys"]);

function sqlValue(v: unknown): string {
	if (v === null || v === undefined) return "NULL";
	if (typeof v === "number" || typeof v === "bigint") return String(v);
	if (typeof v === "boolean") return v ? "1" : "0";
	if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) {
		const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer);
		return `X'${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}'`;
	}
	return `'${String(v).replace(/'/g, "''")}'`;
}

/** The video.stream setting without its private key, for downloads. */
export function withoutStreamKey(value: unknown): string {
	let parsed: Record<string, unknown> = {};
	try {
		parsed = (typeof value === "string" ? JSON.parse(value) : value) as Record<string, unknown>;
	} catch {
		parsed = {};
	}
	return JSON.stringify({ ...parsed, keyId: null, jwk: null, ok: false });
}

/** The whole database as SQL. For large academies, `wrangler d1 export` is faster. */
admin.get("/system/export/database", requirePermission("system.manage"), async (c) => {
	const d1 = c.env.DB;
	const db = c.get("db");
	await audit(db, c.get("session")!.user.id, "system.export_database");
	const { readable, writable } = new TransformStream<Uint8Array>();
	const writer = writable.getWriter();
	const enc = new TextEncoder();
	const write = (s: string) => writer.write(enc.encode(s));

	c.executionCtx.waitUntil(
		(async () => {
			try {
				await write(
					`-- YourGPT Academy database, ${new Date().toISOString()}\nPRAGMA foreign_keys=OFF;\n`,
				);
				const objects = await d1
					.prepare(
						"SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY type = 'index', name",
					)
					.all<{ type: string; name: string; sql: string }>();
				for (const obj of objects.results) {
					await write(`${obj.sql};\n`);
					if (obj.type !== "table" || SKIP_ROWS.has(obj.name)) continue;
					for (let offset = 0; ; offset += 500) {
						const rows = await d1
							.prepare(`SELECT * FROM "${obj.name}" LIMIT 500 OFFSET ${offset}`)
							.raw({ columnNames: true });
						const [columns, ...data] = rows as unknown[][];
						if (!data.length) break;
						const cols = (columns as string[]).map((n) => `"${n}"`).join(", ");
						const keyCol = (columns as string[]).indexOf("key");
						const valueCol = (columns as string[]).indexOf("value");
						for (const row of data) {
							if (obj.name === "settings" && row[keyCol] === "auth.fallbackSecret")
								continue;
							// Stream's private signing key stays out of downloads. A restored
							// academy makes a new key with Check Stream.
							if (obj.name === "settings" && row[keyCol] === "video.stream")
								row[valueCol] = withoutStreamKey(row[valueCol]);
							await write(
								`INSERT INTO "${obj.name}" (${cols}) VALUES (${row.map(sqlValue).join(", ")});\n`,
							);
						}
						if (data.length < 500) break;
					}
				}
				await write("PRAGMA foreign_keys=ON;\n");
			} catch (error) {
				await write(
					`-- Export stopped: ${error instanceof Error ? error.message : String(error)}\n`,
				);
			} finally {
				await writer.close();
			}
		})(),
	);

	return new Response(readable, {
		headers: {
			"content-type": "application/sql; charset=utf-8",
			"content-disposition": `attachment; filename="academy-${new Date().toISOString().slice(0, 10)}.sql"`,
		},
	});
});

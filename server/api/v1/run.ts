/**
 * Runs an operation for an API key, the same way for HTTP and MCP: the key's access, the creator's
 * role, the input, any hourly limit, then the operation, then the record of the change.
 */
import { Hono } from "hono";
import { type Db, getDb } from "../../db";
import { can } from "../../lib/permissions";
import { hit, ipKey } from "../../lib/rate-limit";
import type { CurrentSession } from "../../lib/session";
import { audit, type KeyUse, markKeyUse } from "../../services/accounts";
import { authenticateKey, type KeySession } from "../../services/api-keys";
import { admin } from "../admin";
import { certificationAdmin } from "../certification-admin";
import { content } from "../content";
import { customize } from "../customize";
import { emailsAdmin } from "../emails";
import { growth } from "../growth";
import type { ApiContext, HonoEnv } from "../types";
import {
	inputSchema,
	type Operation,
	type OperationContext,
	OperationError,
	pathParams,
	type Result,
	refuse,
} from "./kit";
import { problems } from "./schema";

/** Requests a minute for one key, HTTP and MCP together. */
export const KEY_LIMIT = 120;
/** Wrong keys a minute from one address. */
const BAD_KEY_LIMIT = 30;
const MAX_BODY = 256 * 1024;

export interface KeyRequest extends KeySession {
	c: ApiContext;
	use: KeyUse;
}

const MESSAGES: Record<string, string> = {
	missing_key: "Send your API key as “Authorization: Bearer yga_…”.",
	invalid_key: "This API key isn't valid.",
	key_expired: "This API key has expired. Make a new one in Settings › API keys & MCP.",
	key_revoked: "This API key was revoked.",
	key_no_access: "The person who made this API key is no longer on the team.",
	read_only_key: "This API key is read-only. This needs a key with read and write access.",
	forbidden: "The role of the person who made this API key doesn't allow this.",
	not_your_course: "The person who made this API key can't reach this course.",
	rate_limited: "Too many requests. Wait, then try again.",
	invalid_input: "Some of the input isn't valid.",
	invalid_json: "The body isn't a JSON object.",
	too_large: "The body is too large: see maxBytes.",
	not_found: "Nothing here has this ID or address.",
	method_not_allowed: "This address takes another method.",
	bad_origin: "Requests from other websites aren't accepted.",
	course_not_found: "No course has this ID.",
	course_has_videos: "This course still has lessons. Delete them first.",
	course_has_certificates:
		"Learners have certificates from this course, and deleting it would delete those too. Hide it instead: update_course with visibility: hidden.",
	chapter_not_found: "One of the chapters isn't in this lesson.",
	order_mismatch: "Send every lesson of the course exactly once.",
	title_required: "It needs a title in this language.",
	question_incomplete: "A new language needs the question and all four answers.",
	bad_link: "The lesson isn't in this course, or the chapter isn't in the lesson.",
	pass_mark_too_high: "The pass mark can't be higher than the number of questions.",
	slug_taken: "Another link or page has this address.",
	bad_slug: "This address can't be used.",
	course_required: "A link that opens a course needs courseId.",
	pre_call_link: "The built-in Before your call link can't be deleted.",
	always_on: "This email can't be turned off.",
	invalid_path: "No learning path has this ID.",
	invalid_time_zone: "That isn't an IANA time zone.",
	invalid_email: "That isn't an email address.",
	no_emails: "None of these is an email address.",
	address_required: "The address needs letters or numbers.",
	address_reserved: "This address belongs to the academy. Pick another.",
	address_taken: "Another page or share link has this address.",
	builtin_page:
		"This page is built in. It can be edited and published, but not renamed, duplicated, scheduled, taken offline or deleted.",
	page_unfinished:
		"Some sections aren't finished: see problems. Fix them, or send publishAnyway: true.",
	invalid_date: "That isn't a date.",
	component_not_found: "No component has this ID.",
	component_not_code: "Only code components can be copied.",
	repo_component:
		"This component ships with the academy's code. Copy it with create_component and copyFrom, then change the copy.",
	invalid_section: "This section can't be saved as a component.",
	in_use: "Pages use this component. Take it off them first: get_component lists them.",
	file_too_large: "The file is too large: see maxBytes.",
	unsupported_type:
		"The library takes PNG, JPEG, WebP, GIF, SVG and ICO images, PDFs, and WOFF2, WOFF, TTF and OTF fonts.",
	invalid_data: "data isn't valid Base64.",
	bad_address: "url has to be a public https address.",
	download_failed: "The file couldn't be downloaded from url.",
	file_in_use: "Something uses this file: see uses. Take it out there first.",
	font_not_found: "No font in the asset library has this ID.",
	not_a_theme_file: "That isn't a theme file. It needs format: yourgpt-academy-theme, and theme.",
	template_problems: "The email can't be saved like this: see problems.",
	server_error: "Something went wrong here. Try again.",
};

export function errorBody(error: OperationError) {
	return {
		ok: false as const,
		error: error.code,
		// Some admin routes explain themselves, such as why an exam can't go live.
		message: MESSAGES[error.code] ?? "The request was refused.",
		...error.extra,
	};
}

export const errorResponse = (error: OperationError): Response => {
	const headers = new Headers({ "cache-control": "no-store" });
	if (error.status === 401) headers.set("www-authenticate", 'Bearer realm="academy"');
	if (error.extra.retryAfter) headers.set("retry-after", String(error.extra.retryAfter));
	return Response.json(errorBody(error), { status: error.status, headers });
};

/** Anything that isn't an OperationError is ours to fix: it's logged, and its text isn't sent. */
export function asOperationError(error: unknown): OperationError {
	if (error instanceof OperationError) return error;
	console.error("[api/v1]", error);
	return new OperationError(500, "server_error");
}

async function limit(db: Db, key: string, max: number, seconds: number) {
	const { ok, retryAfter } = await hit(db, key, max, seconds);
	if (!ok) throw new OperationError(429, "rate_limited", { retryAfter });
}

/** Checks the key in the Authorization header, and counts the request. */
export async function authenticate(c: ApiContext, via: KeyUse["via"]): Promise<KeyRequest> {
	const db = getDb(c.env.DB);
	c.set("db", db);
	const match = /^Bearer +(\S+)$/i.exec(c.req.header("authorization") ?? "");
	if (!match) throw new OperationError(401, "missing_key");
	const found = await authenticateKey(db, match[1], c.executionCtx);
	if ("error" in found) {
		await limit(db, `api-bad:${await ipKey(c.req.raw)}`, BAD_KEY_LIMIT, 60);
		throw new OperationError(401, found.error);
	}
	await limit(db, `api-key:${found.key.id}`, KEY_LIMIT, 60);
	c.set("session", found.session);
	return { ...found, c, use: markKeyUse(db, { id: found.key.id, name: found.key.name, via }) };
}

/** The JSON body, or undefined when there is none. */
export async function readBody(c: ApiContext, maxBytes = MAX_BODY): Promise<unknown> {
	const refused = () => new OperationError(413, "too_large", { maxBytes });
	if (Number(c.req.header("content-length") ?? 0) > maxBytes) throw refused();
	const raw = await c.req.text();
	if (raw.length > maxBytes) throw refused();
	if (!raw.trim()) return undefined;
	try {
		return JSON.parse(raw);
	} catch {
		throw new OperationError(400, "invalid_json");
	}
}

// --- The admin's routes ----------------------------------------------------------------------------

/**
 * The admin routes operations may call, without a way in from the network: a request gets a session
 * only from `callAdmin`. Only these areas are open, so an operation can't reach API keys, the team,
 * deploy settings or stored secrets even by mistake.
 */
const OPEN = new Set([
	"appearance",
	"certificates",
	"components",
	"courses",
	"emails",
	"exam-questions",
	"learners",
	"lessons",
	"pages",
	"settings",
	"share-links",
	"translations",
]);
const adminRoutes = new Hono<HonoEnv>();
const callers = new WeakMap<Request, { session: CurrentSession; db: HonoEnv["Variables"]["db"] }>();
adminRoutes.use("*", async (c, next) => {
	if (!OPEN.has(c.req.path.split("/")[1])) return c.json({ ok: false, error: "not_found" }, 404);
	const { session, db } = callers.get(c.req.raw)!;
	c.set("session", session);
	c.set("db", db);
	await next();
});
for (const routes of [admin, content, certificationAdmin, growth, emailsAdmin, customize])
	adminRoutes.route("/", routes);
adminRoutes.onError((error) => {
	throw error;
});

async function callAdmin(req: KeyRequest, method: string, path: string, body?: unknown) {
	const { c, session } = req;
	const request = new Request(new URL(path, c.req.url), {
		method,
		headers: { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	callers.set(request, { session, db: c.get("db") });
	const res = await adminRoutes.fetch(request, c.env, c.executionCtx);
	const data = (await res.json().catch(() => ({}))) as Record<string, any>;
	if (res.ok && data.ok !== false) return data;
	const { ok: _ok, error, ...extra } = data;
	throw new OperationError(res.ok ? 422 : res.status, String(error ?? "server_error"), extra);
}

// --- Running ---------------------------------------------------------------------------------------

/** Whether this key could use the operation at all. */
export function allowed(req: KeySession, op: Operation): "read_only_key" | "forbidden" | null {
	if (op.access === "write" && req.key.access !== "write") return "read_only_key";
	return can(req.session.user.role, op.permission) ? null : "forbidden";
}

export async function runOperation(
	req: KeyRequest,
	op: Operation,
	input: unknown,
): Promise<Result> {
	const refused = allowed(req, op);
	if (refused) throw new OperationError(403, refused);
	refuse(problems(inputSchema(op), input));
	const db = req.c.get("db");
	if (op.hourlyLimit) await limit(db, `api-op:${op.name}:${req.key.id}`, op.hourlyLimit, 3600);
	const ctx: OperationContext = {
		env: req.c.env,
		db,
		user: req.session.user,
		admin: (method, path, body) => callAdmin(req, method, path, body),
	};
	const result = await op.run(ctx, input as Record<string, any>);
	// Most admin routes keep their own record, which names the key. This covers the rest.
	if (op.access === "write" && !req.use.logged) {
		const target = (input as Record<string, unknown>)[pathParams(op)[0]];
		await audit(db, req.session.user.id, `api.${op.name}`, target ? String(target) : null, {
			text: `used “${op.title}”`,
		});
	}
	return result;
}

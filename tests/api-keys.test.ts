import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import {
	apiKeys,
	auditLog,
	courses,
	courseTranslations,
	lessons,
	lessonTranslations,
	users,
} from "../db/schema";
import { OPERATIONS } from "../server/api/v1/operations";
import { problems } from "../server/api/v1/schema";
import { getDb } from "../server/db";
import { sha256Hex } from "../server/lib/crypto";
import { teamActivity } from "../server/services/team";
import { call, json } from "./helpers";
import { member, newKey, request } from "./key-helpers";

const db = getDb(env.DB);
let owner = "";

async function course(title: string) {
	const id = crypto.randomUUID();
	await db.insert(courses).values({ id, slug: id, visibility: "public" });
	await db
		.insert(courseTranslations)
		.values({ courseId: id, locale: "en", title, description: "About it" });
	const lessonId = crypto.randomUUID();
	await db
		.insert(lessons)
		.values({ id: lessonId, courseId: id, slug: "one", status: "published" });
	await db.insert(lessonTranslations).values({ lessonId, locale: "en", title: `${title} 1` });
	return { id, lessonId };
}

beforeAll(async () => {
	owner = (await member("owner", "keys-owner@academy.test")).cookie;
});

describe("API keys", () => {
	it("shows a key once and stores only its hash", async () => {
		const { id, token } = await newKey(owner, "write", "Deploy script");
		expect(token).toMatch(/^yga_[\w-]{43}$/);
		const row = (await db.select().from(apiKeys).where(eq(apiKeys.id, id)).get())!;
		expect(row.keyHash).toBe(await sha256Hex(token));
		expect(token.startsWith(row.prefix)).toBe(true);
		expect(row.prefix).toHaveLength(10);
		expect(JSON.stringify(row)).not.toContain(token.slice(10));
		const log = await db.select().from(auditLog).where(eq(auditLog.target, id)).all();
		expect(log.map((l) => l.action)).toEqual(["api_key.create"]);
		expect(JSON.stringify(log)).not.toContain(token.slice(10));
		// And neither is in the database download.
		const dump = await (await call("/admin/system/export/database", { cookie: owner })).text();
		expect(dump).toContain("CREATE TABLE `api_keys`");
		expect(dump).not.toContain(row.keyHash);
	});

	it("lets only Owners and Admins make keys, with a name, an access and a sane expiry", async () => {
		for (const role of ["editor", "support", "viewer"] as const) {
			const { cookie } = await member(role, `keys-${role}@academy.test`);
			const res = await call("/admin/api-keys", {
				cookie,
				body: { name: "x", access: "read" },
			});
			expect(res.status, role).toBe(403);
		}
		for (const [body, error] of [
			[{ name: " ", access: "read" }, "name_required"],
			[{ name: "x", access: "admin" }, "invalid_access"],
			[{ name: "x", access: "read", expiresInDays: 0 }, "invalid_expiry"],
			[{ name: "x", access: "read", expiresInDays: 9999 }, "invalid_expiry"],
		] as const) {
			const res = await call("/admin/api-keys", { cookie: owner, body });
			expect((await json(res)).error).toBe(error);
		}
	});

	it("needs a valid key, and ignores the session cookie", async () => {
		const missing = await request(null, "/v1/courses");
		expect(missing.status).toBe(401);
		expect(missing.body.error).toBe("missing_key");
		expect(missing.headers.get("www-authenticate")).toContain("Bearer");
		expect((await request(`yga_${"a".repeat(43)}`, "/v1/courses")).body.error).toBe(
			"invalid_key",
		);
		const cookie = await request(null, "/v1/courses", { headers: { cookie: owner } });
		expect(cookie.status).toBe(401);
	});

	it("stops at expiry and when it's revoked", async () => {
		const { id, token } = await newKey(owner, "read");
		expect((await request(token, "/v1/academy")).status).toBe(200);
		await db
			.update(apiKeys)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(apiKeys.id, id));
		expect((await request(token, "/v1/academy")).body.error).toBe("key_expired");
		await db.update(apiKeys).set({ expiresAt: null }).where(eq(apiKeys.id, id));
		expect((await request(token, "/v1/academy")).status).toBe(200);
		const res = await call(`/admin/api-keys/${id}`, { method: "DELETE", cookie: owner });
		expect(res.status).toBe(200);
		expect((await request(token, "/v1/academy")).body.error).toBe("key_revoked");
	});

	it("keeps the Owner's keys out of an Admin's reach", async () => {
		const { id, token } = await newKey(owner, "read");
		const admin = await member("admin", "keys-admin-revoke@academy.test");
		const res = await call(`/admin/api-keys/${id}`, { method: "DELETE", cookie: admin.cookie });
		expect(res.status).toBe(403);
		expect((await request(token, "/v1/academy")).status).toBe(200);
	});

	it("can be renamed, by the people who can revoke it", async () => {
		const { id, token } = await newKey(owner, "read", "Old name");
		const rename = (name: unknown, cookie = owner, key = id) =>
			call(`/admin/api-keys/${key}`, { method: "PATCH", cookie, body: { name } });
		expect((await rename(` ${"n".repeat(80)} `)).status).toBe(200);
		const row = (await db.select().from(apiKeys).where(eq(apiKeys.id, id)).get())!;
		expect(row.name).toBe("n".repeat(60));
		// The key itself still works, and Team activity says what happened.
		expect((await request(token, "/v1/academy")).status).toBe(200);
		const log = await db.select().from(auditLog).where(eq(auditLog.target, id)).all();
		expect(log.map((l) => l.action).sort()).toEqual(["api_key.create", "api_key.rename"]);

		expect(await json(await rename("  "))).toMatchObject({ error: "name_required" });
		expect((await rename("x", owner, "missing")).status).toBe(404);
		const admin = await member("admin", "keys-admin-rename@academy.test");
		expect((await rename("Mine now", admin.cookie)).status).toBe(403);
		const editor = await member("editor", "keys-editor-rename@academy.test");
		expect((await rename("Mine now", editor.cookie)).status).toBe(403);
		// A key can't rename keys, its own included.
		expect(
			(
				await request(token, `/admin/api-keys/${id}`, {
					method: "PATCH",
					body: { name: "x" },
				})
			).status,
		).toBeGreaterThanOrEqual(400);

		await call(`/admin/api-keys/${id}`, { method: "DELETE", cookie: owner });
		const late = await rename("Too late");
		expect(late.status).toBe(409);
		expect(await json(late)).toMatchObject({ error: "key_revoked" });
		expect((await db.select().from(apiKeys).where(eq(apiKeys.id, id)).get())!.name).toBe(
			"n".repeat(60),
		);
	});

	it("is revoked for good when its creator is removed from the team", async () => {
		const admin = await member("admin", "keys-leaver@academy.test");
		const { token } = await newKey(admin.cookie, "write");
		expect((await request(token, "/v1/academy")).status).toBe(200);
		await call(`/admin/team/members/${admin.id}`, { method: "DELETE", cookie: owner });
		expect((await request(token, "/v1/academy")).status).toBe(401);
		// Back on the team: the old key stays dead.
		await db.update(users).set({ role: "admin" }).where(eq(users.id, admin.id));
		expect((await request(token, "/v1/academy")).body.error).toBe("key_revoked");
	});

	it("stops when its creator has no role or no account, however that happened", async () => {
		const admin = await member("admin", "keys-gone@academy.test");
		const { token } = await newKey(admin.cookie, "write");
		await db.update(users).set({ role: null }).where(eq(users.id, admin.id));
		expect((await request(token, "/v1/academy")).body.error).toBe("key_no_access");
		await db.delete(users).where(eq(users.id, admin.id));
		expect((await request(token, "/v1/academy")).body.error).toBe("invalid_key");
	});

	it("can't write with a read-only key, on any write operation", async () => {
		const { token } = await newKey(owner, "read");
		for (const op of OPERATIONS.filter((o) => o.access === "write")) {
			const res = await request(token, `/v1${op.path.replace(/\{\w+\}/g, "x")}`, {
				method: op.method,
				body: {},
			});
			expect(res.body.error, op.name).toBe("read_only_key");
		}
		// And GET is never a way to write.
		expect(OPERATIONS.filter((o) => (o.method === "GET") !== (o.access === "read"))).toEqual(
			[],
		);
	});

	it("follows its creator's current role and courses", async () => {
		const [mine, other] = [await course("Mine"), await course("Other")];
		const admin = await member("admin", "keys-demoted@academy.test");
		const { token } = await newKey(admin.cookie, "write");
		expect((await request(token, "/v1/settings")).status).toBe(200);
		expect((await request(token, `/v1/courses/${other.id}`)).status).toBe(200);

		await db
			.update(users)
			.set({ role: "editor", courseAccess: [mine.id] })
			.where(eq(users.id, admin.id));
		expect((await request(token, "/v1/settings")).body.error).toBe("forbidden");
		const list = await request(token, "/v1/courses");
		expect(list.body.data.map((c: { id: string }) => c.id)).toEqual([mine.id]);
		expect(list.body.pagination.total).toBe(1);
		const patch = (path: string, body: unknown) =>
			request(token, path, { method: "PATCH", body });
		expect((await patch(`/v1/courses/${mine.id}`, { title: "Mine 2" })).status).toBe(200);
		for (const res of [
			await request(token, `/v1/courses/${other.id}`),
			await request(token, `/v1/courses/${other.id}/exam`),
			await request(token, `/v1/lessons/${other.lessonId}`),
			await patch(`/v1/courses/${other.id}`, { title: "Taken" }),
			await patch(`/v1/lessons/${other.lessonId}`, { title: "Taken" }),
			await request(token, `/v1/lessons/${other.lessonId}`, { method: "DELETE" }),
			await request(token, `/v1/courses/${other.id}/translations/es`, {
				method: "PUT",
				body: { title: "Tomado" },
			}),
			await request(token, "/v1/courses", { body: { title: "New" } }),
		]) {
			expect(res.status).toBe(403);
			expect(res.body.error).toBe("not_your_course");
		}

		await db.update(users).set({ role: "viewer" }).where(eq(users.id, admin.id));
		expect((await patch(`/v1/courses/${mine.id}`, { title: "No" })).body.error).toBe(
			"forbidden",
		);
	});

	it("has no way to keys, the team, deploy settings or secrets", async () => {
		const { token } = await newKey(owner, "write");
		for (const path of [
			"/v1/api-keys",
			"/v1/team/members",
			"/v1/admin/api-keys",
			"/v1/system/export/database",
			"/v1/booking",
			"/v1/system/component-scripts",
			"/v1/branding/logo",
			"/v1/images",
		])
			expect((await request(token, path)).status, path).toBe(404);
		// A key is no use on the admin's own routes.
		expect((await request(token, "/admin/settings/general")).status).toBe(401);
		// An ID can't step out of its route.
		const res = await request(token, "/v1/share-links/..%2Fsystem", { method: "DELETE" });
		expect(res.body.error).toBe("invalid_input");

		await call("/admin/audiences", {
			cookie: owner,
			body: {
				name: "Hooked",
				rules: [],
				destination: "webhook",
				destinationUrl: "https://hooks.example.com/secret-path",
			},
		});
		const audiences = await request(token, "/v1/audiences");
		expect(audiences.body.data.map((a: { name: string }) => a.name)).toContain("Hooked");
		expect(audiences.text).not.toMatch(/secret-path|signingSecret|whsec/);
	});

	it("limits requests per key", async () => {
		const { id, token } = await newKey(owner, "read");
		await env.DB.prepare("INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 120, ?)")
			.bind(`api-key:${id}`, Date.now() + 30_000)
			.run();
		const res = await request(token, "/v1/academy");
		expect(res.status).toBe(429);
		expect(res.body.error).toBe("rate_limited");
		expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
	});
});

describe("management API", () => {
	it("changes only what's sent, and pages lists", async () => {
		const { token } = await newKey(owner, "write");
		const made = await request(token, "/v1/courses", { body: { title: "From a script" } });
		const id = made.body.data.id;
		await request(token, `/v1/courses/${id}`, {
			method: "PATCH",
			body: { description: "Kept", visibility: "link" },
		});
		await request(token, `/v1/courses/${id}/translations/es`, {
			method: "PUT",
			body: { title: "Desde un script", description: "Se queda" },
		});
		await request(token, `/v1/courses/${id}/translations/es`, {
			method: "PUT",
			body: { title: "Otro título" },
		});
		const got = (await request(token, `/v1/courses/${id}`)).body.data;
		expect(got).toMatchObject({
			title: "From a script",
			description: "Kept",
			visibility: "link",
		});
		expect(got.translations.find((t: { locale: string }) => t.locale === "es")).toMatchObject({
			title: "Otro título",
			description: "Se queda",
		});
		const page = await request(token, "/v1/courses?page=2&perPage=1");
		expect(page.body.data).toHaveLength(1);
		expect(page.body.pagination).toMatchObject({ page: 2, perPage: 1 });
		expect((await request(token, `/v1/courses/${id}`, { method: "DELETE" })).status).toBe(200);
		expect((await request(token, `/v1/courses/${id}`)).status).toBe(404);
	});

	it("builds an exam, keeps the parts of a question left out, and pages certificates", async () => {
		const { token } = await newKey(owner, "write");
		const c = await course("Exam course");
		const added = await request(token, `/v1/courses/${c.id}/exam/questions`, {
			body: {
				prompt: "Which one?",
				options: ["A", "B", "C", "D"],
				correctOption: 2,
				lessonId: c.lessonId,
			},
		});
		const questionId = added.body.data.id;
		const edited = await request(token, `/v1/exam-questions/${questionId}`, {
			method: "PATCH",
			body: { prompt: "Which one is it?" },
		});
		expect(edited.status).toBe(200);
		const missing = await request(token, `/v1/exam-questions/${questionId}`, {
			method: "PATCH",
			body: { locale: "es", prompt: "¿Cuál?" },
		});
		expect(missing.body.error).toBe("question_incomplete");
		const exam = (await request(token, `/v1/courses/${c.id}/exam`)).body.data;
		expect(exam.questions[0]).toMatchObject({ correctOption: 2, lessonId: c.lessonId });
		expect(exam.questions[0].translations.en).toMatchObject({
			prompt: "Which one is it?",
			options: ["A", "B", "C", "D"],
		});
		const live = await request(token, `/v1/courses/${c.id}/exam`, {
			method: "PATCH",
			body: { enabled: true },
		});
		expect(live.status).toBe(422);
		expect(live.body.error).toBe("cannot_enable");
		expect(live.body.message.length).toBeGreaterThan(10);

		const learner = (await db
			.insert(users)
			.values({ email: "certified@academy.test", name: "Certified" })
			.returning()
			.get())!;
		await env.DB.prepare(
			"INSERT INTO certificates (id, user_id, course_id, name_on_certificate, name_editable_until, locale, verify_views, issued_at) VALUES ('YGA-TEST-0001', ?, ?, 'Certified', 0, 'en', 0, ?)",
		)
			.bind(learner.id, c.id, Date.now())
			.run();
		const list = await request(token, `/v1/certificates?courseId=${c.id}&perPage=1`);
		expect(list.body.pagination).toEqual({ page: 1, perPage: 1, total: 1, pages: 1 });
		await request(token, "/v1/certificates/YGA-TEST-0001/revoke", { body: { reason: "Test" } });
		const after = await request(token, "/v1/certificates?search=certified@");
		expect(after.body.data[0]).toMatchObject({ status: "revoked", revokedReason: "Test" });
	});

	it("explains bad input and names each field", async () => {
		const { token } = await newKey(owner, "write");
		const res = await request(token, "/v1/courses", {
			body: { titel: "x", originalLocale: "xx" },
		});
		expect(res.status).toBe(422);
		expect(res.body.issues).toEqual([
			"title is required.",
			"titel isn't a field here.",
			"originalLocale must be one of: en, es, hi, he.",
		]);
		expect((await request(token, "/v1/courses?page=0")).body.error).toBe("invalid_input");
		expect((await request(token, "/v1/courses/nope")).body.error).toBe("not_found");
		expect((await request(token, "/v1/analytics?days=7")).body.data.series).toHaveLength(7);
		expect(problems({ type: "integer", nullable: true }, null)).toEqual([]);
	});

	it("records each change once, with the key's name", async () => {
		const { id, token } = await newKey(owner, "write", "Recorder");
		const c = await course("Recorded");
		await request(token, `/v1/courses/${c.id}`, { method: "PATCH", body: { label: "New" } });
		// The admin route behind this one keeps no record of its own.
		await request(token, `/v1/courses/${c.id}/order`, {
			method: "PUT",
			body: { lessonIds: [c.lessonId] },
		});
		await request(token, `/v1/courses/${c.id}`);
		await request(token, `/v1/courses/${c.id}/order`, {
			method: "PUT",
			body: { lessonIds: ["x"] },
		});
		const rows = await db.select().from(auditLog).where(eq(auditLog.apiKeyId, id)).all();
		expect(rows.map((r) => [r.action, r.target])).toEqual([
			["course.update", c.id],
			["api.reorder_lessons", c.id],
		]);
		expect(rows[0].data).toMatchObject({ apiKey: "Recorder", via: "api", label: "New" });
		const activity = await teamActivity(db, 5, { withKeys: true });
		expect(activity.some((a) => a.what === "edited a course with the API key “Recorder”")).toBe(
			true,
		);
	});

	it("describes every operation in openapi.json, without a key", async () => {
		const { status, body } = await request(null, "/v1/openapi.json");
		expect(status).toBe(200);
		const ids = Object.values(body.paths).flatMap((p: any) =>
			Object.values(p).map((o: any) => o.operationId),
		);
		expect(ids.sort()).toEqual(OPERATIONS.map((o) => o.name).sort());
	});
});

describe("MCP server", () => {
	const VERSION = "io.modelcontextprotocol/protocolVersion";
	const CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
	const legacy = (token: string, method: string, params: unknown = {}) =>
		request(token, "/mcp", {
			body: { jsonrpc: "2.0", id: 1, method, params },
			headers: { "mcp-protocol-version": "2025-11-25" },
		});
	const modern = (
		token: string,
		method: string,
		params: Record<string, unknown> = {},
		headers: Record<string, string> = {},
		version = "2026-07-28",
	) =>
		request(token, "/mcp", {
			body: {
				jsonrpc: "2.0",
				id: "a",
				method,
				params: { ...params, _meta: { [VERSION]: version, [CAPABILITIES]: {} } },
			},
			headers: {
				"mcp-protocol-version": version,
				"mcp-method": method,
				...(params.name ? { "mcp-name": String(params.name) } : {}),
				...headers,
			},
		});

	it("answers both generations of the protocol", async () => {
		const { token } = await newKey(owner, "write");
		const init = await legacy(token, "initialize", { protocolVersion: "2025-06-18" });
		expect(init.body.result).toMatchObject({
			protocolVersion: "2025-06-18",
			capabilities: { tools: {} },
			serverInfo: { name: "yourgpt-academy" },
		});
		expect(init.body.result.resultType).toBeUndefined();
		const note = await request(token, "/mcp", {
			body: { jsonrpc: "2.0", method: "notifications/initialized" },
		});
		expect([note.status, note.text]).toEqual([202, ""]);
		expect((await legacy(token, "ping")).body.result).toEqual({});

		const discover = await modern(token, "server/discover");
		expect(discover.body.result).toMatchObject({
			resultType: "complete",
			supportedVersions: ["2026-07-28", "2025-11-25", "2025-06-18"],
			cacheScope: "private",
		});
		const list = await modern(token, "tools/list");
		expect(list.body.result).toMatchObject({ resultType: "complete", cacheScope: "private" });
		expect(list.body.result.tools).toHaveLength(OPERATIONS.length);
	});

	it("refuses what the protocol says to refuse", async () => {
		const { token } = await newKey(owner, "read");
		expect((await request(null, "/mcp", { body: {} })).status).toBe(401);
		expect((await request(token, "/mcp")).status).toBe(405);
		const foreign = await request(token, "/mcp", {
			body: {},
			headers: { origin: "https://evil.example" },
		});
		expect(foreign.status).toBe(403);
		const old = await modern(token, "tools/list", {}, {}, "1900-01-01");
		expect([old.status, old.body.error.code]).toEqual([400, -32022]);
		const mismatch = await modern(
			token,
			"tools/call",
			{ name: "get_academy" },
			{ "mcp-name": "delete_course" },
		);
		expect([mismatch.status, mismatch.body.error.code]).toEqual([400, -32020]);
		const unknown = await modern(token, "resources/list");
		expect([unknown.status, unknown.body.error.code]).toEqual([404, -32601]);
		expect((await legacy(token, "tools/call", { name: "nope" })).body.error.code).toBe(-32602);
		const batch = await request(token, "/mcp", { body: [] });
		expect(batch.body.error.code).toBe(-32600);
	});

	it("gives a read-only key only reading tools, and refuses the others by name", async () => {
		const { token } = await newKey(owner, "read");
		const tools = (await legacy(token, "tools/list")).body.result.tools;
		expect(tools.length).toBe(OPERATIONS.filter((o) => o.access === "read").length);
		expect(tools.every((t: any) => t.annotations.readOnlyHint === true)).toBe(true);
		const c = await course("Safe");
		const res = await legacy(token, "tools/call", {
			name: "update_course",
			arguments: { courseId: c.id, title: "Changed" },
		});
		expect(res.body.result.isError).toBe(true);
		expect(res.body.result.content[0].text).toContain("read_only_key");
		const row = await db
			.select()
			.from(courseTranslations)
			.where(eq(courseTranslations.courseId, c.id))
			.get();
		expect(row?.title).toBe("Safe");
	});

	it("marks tools that delete or revoke, and runs a read and a write", async () => {
		const { id, token } = await newKey(owner, "write", "Claude");
		const tools = (await legacy(token, "tools/list")).body.result.tools;
		const destructive = tools
			.filter((t: any) => t.annotations.destructiveHint)
			.map((t: any) => t.name);
		expect(destructive).toEqual([
			"delete_course",
			"delete_lesson",
			"delete_exam_question",
			"revoke_certificate",
			"delete_share_link",
			"update_settings",
			"update_email",
			"reset_email",
			"publish_page",
			"unpublish_page",
			"delete_page",
			"update_component",
			"delete_component",
			"delete_asset",
			"update_appearance",
			"apply_theme_template",
			"import_theme",
		]);
		const c = await course("Before");
		await modern(token, "tools/call", {
			name: "update_course",
			arguments: { courseId: c.id, title: "After" },
		});
		const read = await modern(token, "tools/call", {
			name: "get_course",
			arguments: { courseId: c.id },
		});
		expect(JSON.parse(read.body.result.content[0].text).data.title).toBe("After");
		const log = await db.select().from(auditLog).where(eq(auditLog.apiKeyId, id)).all();
		expect(log).toHaveLength(1);
		expect(log[0].data).toMatchObject({ apiKey: "Claude", via: "mcp" });
	});
});

import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../server/api";
import { OPERATIONS } from "../server/api/v1/operations";
import { getDb } from "../server/db";
import type { AppEnv } from "../server/env";
import { queue } from "../server/jobs";
import { migrate, startUpdate } from "../server/services/one-click";
import { checkForUpdate } from "../server/services/updates";
import {
	envWithQueue,
	FakeCloud,
	LIVE,
	makeRelease,
	QUEUE,
	signed,
	TOKEN,
	UPLOADED,
	VERSION,
} from "./fake-cloud";
import { call, json, ORIGIN, signIn } from "./helpers";
import { member, newKey } from "./key-helpers";

const db = getDb(env.DB);
let cloud: FakeCloud;
let academy: ReturnType<typeof envWithQueue>;
let logs: string[];

beforeEach(async () => {
	cloud = new FakeCloud();
	cloud.release = await makeRelease();
	academy = envWithQueue();
	logs = [];
	for (const method of ["log", "warn", "error"] as const)
		vi.spyOn(console, method).mockImplementation((...args) => {
			logs.push(
				args.map((a) => (a instanceof Error ? a.stack : JSON.stringify(a))).join(" "),
			);
		});
	cloud.install();
	await env.DB.prepare("DELETE FROM updates").run();
	await env.DB.prepare("DELETE FROM audit_log").run();
	await env.KV.delete("updates:latest");
	const { objects } = await env.FILES.list({ prefix: "_updates/" });
	await env.FILES.delete(objects.map((o) => o.key));
});

afterEach(async () => {
	vi.restoreAllMocks();
	// Whatever a test did, the token is only ever sent to Cloudflare.
	for (const c of cloud.calls)
		if (c.token?.includes(TOKEN)) expect(c.path).toMatch(/^api\.cloudflare\.com\//);
	expect(logs.join("\n")).not.toContain(TOKEN);
	const saved = await env.DB.prepare(
		"SELECT (SELECT group_concat(coalesce(message, '')) FROM updates) || (SELECT coalesce(group_concat(coalesce(detail, '')), '') FROM job_runs) || (SELECT coalesce(group_concat(coalesce(data, '')), '') FROM audit_log) || (SELECT coalesce(group_concat(value), '') FROM settings) AS text",
	).first<{ text: string | null }>();
	expect(saved?.text ?? "").not.toContain(TOKEN);
});

const start = (version = VERSION) => startUpdate(academy.env, db, "owner-id", version);

const row = () =>
	env.DB.prepare("SELECT * FROM updates ORDER BY started_at DESC LIMIT 1").first<
		Record<string, any>
	>();

/** Delivers the next message, as the queue would. Returns whether it was taken. */
async function deliver(attempts = 1, from = academy): Promise<boolean> {
	const next = from.sent.shift();
	if (!next) throw new Error("The queue is empty.");
	const batch = createMessageBatch(QUEUE, [
		{ id: crypto.randomUUID(), timestamp: new Date(), attempts, body: next.body },
	]);
	await queue(batch, from.env);
	const result = await getQueueResult(batch, createExecutionContext());
	if (result.retryMessages.length) from.sent.unshift(next);
	return result.retryMessages.length === 0;
}

/** Runs steps until the update is at `step`, or has ended. */
async function runTo(step: string) {
	for (let i = 0; i < 20; i++) {
		const now = await row();
		if (now?.status !== "running" || now.step === step) return now!;
		await deliver();
	}
	throw new Error("The update doesn't get there.");
}

const expectUntouched = () => {
	expect(cloud.to("POST", /\/versions$/)).toEqual([]);
	expect(cloud.to("POST", /\/deployments$/)).toEqual([]);
	expect(cloud.to("PUT", /./)).toEqual([]);
	expect(cloud.deployed).toEqual([{ version_id: LIVE, percentage: 100 }]);
};

describe("one-click update", () => {
	it("goes from the check to the new version, with every setting kept", async () => {
		cloud.release = await makeRelease({
			migrations: [
				{
					name: "9000_test.sql",
					statements: [
						"CREATE TABLE new_things (id TEXT)",
						"INSERT INTO new_things VALUES ('x')",
					],
				},
			],
		});
		cloud.crons = ["0 0 * * *"];
		expect(await start()).toBeNull();
		await runTo("confirm");

		// The Worker's upload: the live version's bindings by reference, and only what's new spelled out.
		const [upload] = cloud.to("POST", /workers\/w1\/versions$/);
		const inherit = (name: string) => ({ type: "inherit", name, version_id: LIVE });
		expect(upload.body.bindings).toEqual([
			...cloud.live.bindings.map((b) => inherit(b.name)),
			{ name: "AI", type: "ai" },
			{ name: "R2_BUCKET_NAME", type: "plain_text", text: "academy-test-files" },
			{ name: "GITHUB_REPO", type: "plain_text", text: "acme/academy" },
		]);
		expect(upload.body).toMatchObject({
			main_module: "index.js",
			modules: [{ name: "index.js" }],
			compatibility_flags: ["nodejs_compat"],
			assets: { jwt: "done-jwt" },
			placement: { mode: "smart" },
			limits: { cpu_ms: 30_000 },
		});
		const [files] = cloud.to("POST", /assets\/upload/);
		const file = (files.body as FormData).get("1".repeat(32)) as unknown as File;
		expect(file.type).toBe("text/javascript; charset=utf-8");
		expect(atob(await file.text())).toBe("a()");

		expect(cloud.deployed).toEqual([{ version_id: UPLOADED, percentage: 100 }]);
		expect(cloud.crons).toEqual(["0 * * * *"]);
		expect((await env.DB.prepare("SELECT id FROM new_things").first())?.id).toBe("x");
		const now = await row();
		expect(now).toMatchObject({ status: "running", from_version_id: LIVE });
		expect(now!.restore_at).toBeGreaterThan(Date.now() - 60_000);

		// The old version still answers, so it looks again in a moment.
		await deliver();
		expect(academy.sent[0]).toMatchObject({ delay: 10, body: { checks: 1 } });
		expect((await row())!.status).toBe("running");
		// Here the new version takes over: it finds its own number.
		await env.DB.prepare("UPDATE updates SET to_version = '0.0.0-test'").run();
		await deliver();
		expect((await row())!.status).toBe("done");
		expect((await env.FILES.list({ prefix: "_updates/" })).objects).toEqual([]);
		const actions = await env.DB.prepare(
			"SELECT action, actor_id FROM audit_log ORDER BY created_at",
		).all();
		expect(actions.results).toEqual([
			{ action: "system.update_start", actor_id: "owner-id" },
			{ action: "system.update_done", actor_id: "owner-id" },
		]);
		await env.DB.batch([
			env.DB.prepare("DROP TABLE new_things"),
			env.DB.prepare("DELETE FROM d1_migrations WHERE name = '9000_test.sql'"),
		]);
	});

	it("runs once for two clicks, and ignores messages from an earlier try", async () => {
		const both = await Promise.all([start(), start()]);
		expect(both.filter((r) => r === null)).toHaveLength(1);
		expect(both).toContain("already_running");
		expect(academy.sent).toHaveLength(1);

		const [old] = academy.sent;
		await env.DB.prepare("UPDATE updates SET run_token = 'newer'").run();
		await deliver();
		expect(academy.sent).toEqual([]);
		expect((await row())!.step).toBe("check");
		expect(old.body.kind).toBe("update-step");
	});

	it("goes on after a job that died, once it has been silent for long", async () => {
		await start();
		await runTo("switch");
		academy.sent.length = 0;
		expect(await start()).toBe("already_running");
		await env.DB.prepare("UPDATE updates SET updated_at = updated_at - 3600000").run();
		expect(await start()).toBeNull();
		await runTo("confirm");
		const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM updates").first();
		expect(rows?.n).toBe(1);
		// The files were there already, so they weren't downloaded or sent again.
		expect(cloud.to("GET", /worker\.json$/)).toHaveLength(1);
		expect(cloud.to("POST", /assets\/upload/)).toHaveLength(1);
	});

	it("waits and tries again when Cloudflare has trouble, then says why it gave up", async () => {
		await start();
		await runTo("upload");
		cloud.broken.set(/POST .*\/versions$/, 503);
		expect(await deliver(1)).toBe(false);
		expect(await row()).toMatchObject({ status: "running", step: "upload" });
		expect((await row())!.message).toMatch(/It broke \(…\) Trying again/);
		cloud.broken.clear();
		expect(await deliver(2)).toBe(true);
		expect((await row())!.step).toBe("database");
	});

	it("gives up after the third try, with the old version running", async () => {
		await start();
		await runTo("upload");
		cloud.broken.set(/POST .*\/versions$/, "down");
		expect(await deliver(3)).toBe(true);
		expect(await row()).toMatchObject({ status: "failed", step: "upload" });
		expect((await row())!.message).toContain("Cloudflare didn't answer");
		expect(cloud.deployed[0].version_id).toBe(LIVE);
		// The Owner can try again, and it goes on with the same update.
		cloud.broken.clear();
		expect(await start()).toBeNull();
		await runTo("confirm");
		expect(cloud.deployed[0].version_id).toBe(UPLOADED);
	});

	it("makes the new version again when a setting changed meanwhile", async () => {
		await start();
		await runTo("switch");
		const changed = "33333333-3333-4333-8333-333333333333";
		cloud.deployed = [{ version_id: changed, percentage: 100 }];
		await deliver();
		expect((await row())!.step).toBe("check");
		await runTo("confirm");
		const uploads = cloud.to("POST", /workers\/w1\/versions$/);
		expect(uploads).toHaveLength(2);
		expect(uploads[1].body.bindings[0].version_id).toBe(changed);
	});

	it("says so when the new version never starts answering", async () => {
		await start();
		await runTo("confirm");
		academy.sent[0].body.checks = 29;
		await deliver();
		expect(await row()).toMatchObject({ status: "failed", step: "confirm" });
		expect((await row())!.message).toContain("didn't start answering");
	});

	it("changes the job queue's settings only when the release does", async () => {
		await start();
		await runTo("confirm");
		expect(cloud.to("PUT", /./)).toEqual([]);

		await env.DB.prepare("DELETE FROM updates").run();
		cloud = new FakeCloud();
		cloud.release = await makeRelease({ consumer: { batch_size: 5, max_retries: 3 } });
		cloud.install();
		await env.KV.delete("updates:latest");
		await env.FILES.delete([
			`_updates/${VERSION}/manifest.json`,
			`_updates/${VERSION}/manifest.json.sig`,
		]);
		academy.sent.length = 0;
		await start();
		await runTo("confirm");
		const [put] = cloud.to("PUT", /consumers\/c1$/);
		expect(put.body).toMatchObject({
			script_name: "my-academy",
			dead_letter_queue: "my-dlq",
			settings: { batch_size: 5, max_wait_time_ms: 5000 },
		});
	});

	it("notes a schedule it can't change, because the new version is live by then", async () => {
		cloud.broken.set(/GET .*\/queues\?/, 403);
		await start();
		await runTo("confirm");
		expect((await row())!.message).toContain("The job queue's settings weren't checked");
		await env.DB.prepare("UPDATE updates SET to_version = '0.0.0-test'").run();
		await deliver();
		expect(await row()).toMatchObject({ status: "done" });
		expect((await row())!.message).toContain("weren't checked");
	});
});

describe("stops before any change", () => {
	/** Starts, runs the first step, and returns why it failed. */
	async function firstStep(): Promise<string> {
		expect(await start()).toBeNull();
		await deliver();
		const now = await row();
		expect(now, now?.message).toMatchObject({ status: "failed", step: "check" });
		expectUntouched();
		return now!.message;
	}

	it.each([
		["expired", /token has expired/],
		["disabled", /token is disabled/],
		[null, /doesn't accept this token/],
	] as const)("when the token is %s", async (status, message) => {
		cloud.tokenStatus = status;
		expect(await firstStep()).toMatch(message);
	});

	it("when the token can read the Worker but not change it", async () => {
		cloud.broken.set(/assets-upload-session/, 403);
		expect(await firstStep()).toMatch(/can't change this Worker.*Workers Scripts: Edit/);
	});

	it("when the token can't see any Worker, or is for another account", async () => {
		cloud.broken.set(/workers\/workers\?/, 403);
		expect(await firstStep()).toMatch(/can't see this account's Workers/);
		cloud.broken.clear();
		cloud.queueName = "someone-elses-queue";
		expect(await firstStep()).toMatch(/can't see this academy's Worker/);
	});

	it("when the token reaches several accounts, unless the account is set", async () => {
		cloud.accounts = [{ id: "acc0" }, { id: "acc1" }];
		expect(await firstStep()).toMatch(/Set R2_ACCOUNT_ID/);
		academy = envWithQueue({ R2_ACCOUNT_ID: "acc1" });
		await start();
		expect((await runTo("download")).account_id).toBe("acc1");
	});

	it("when the release needs something that must be created first", async () => {
		cloud.release = await makeRelease({
			bindings: [
				{ name: "DB", type: "d1" },
				{ name: "SEARCH", type: "vectorize" },
			],
		});
		expect(await firstStep()).toMatch(/needs SEARCH \(vectorize\).*Nothing was changed/);
	});

	it("when visitors are shared between two versions", async () => {
		const both = [
			{ version_id: LIVE, percentage: 90 },
			{ version_id: UPLOADED, percentage: 10 },
		];
		cloud.deployed = both;
		await start();
		await deliver();
		expect((await row())!.message).toMatch(/gradual deployment/);
		expect(cloud.deployed).toEqual(both);
	});

	it("when the release was swapped after the page was opened", async () => {
		await checkForUpdate(academy.env);
		const other = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
		const { privateKey } = other as CryptoKeyPair;
		cloud.release = {
			...cloud.release!,
			...(await signed(cloud.release!.manifest, privateKey)),
		};
		expect(await firstStep()).toMatch(/signature doesn't match/);
	});
});

describe("a bad download", () => {
	async function download(): Promise<string> {
		expect(await start()).toBeNull();
		await runTo("download");
		await deliver();
		const now = await row();
		expect(now, now?.message).toMatchObject({ status: "failed", step: "download" });
		expectUntouched();
		return now!.message;
	}

	it("is refused when a byte or the length differs", async () => {
		const good = cloud.release!;
		const flipped = good.worker.slice();
		flipped[20] ^= 1;
		cloud.release = { ...good, worker: flipped };
		expect(await download()).toMatch(/worker\.json was damaged/);
		expect(await env.FILES.head(`_updates/${VERSION}/worker.json`)).toBeNull();

		cloud.release = { ...good, assets: good.assets.slice(1) };
		expect(await download()).toMatch(/assets\.bin was damaged/);
	});

	it("isn't used when the saved copy was changed", async () => {
		await start();
		await runTo("upload");
		await env.FILES.put(`_updates/${VERSION}/worker.json`, cloud.release!.worker);
		await deliver();
		expect(await row()).toMatchObject({ status: "failed", step: "upload" });
		expectUntouched();
	});
});

describe("database changes", () => {
	it("tries again with the release's new files, after they were replaced", async () => {
		const broken = [{ name: "9999_replaced.sql", statements: ["CREATE TABEL replaced (id)"] }];
		cloud.release = await makeRelease({ migrations: broken });
		await start();
		expect(await runTo("switch")).toMatchObject({ status: "failed", step: "database" });

		const fixed = [{ name: "9999_replaced.sql", statements: ["CREATE TABLE replaced (id)"] }];
		cloud.release = await makeRelease({ migrations: fixed });
		expect(await start()).toBeNull();
		expect(await runTo("switch")).toMatchObject({ status: "running", step: "switch" });
		await env.DB.batch([
			env.DB.prepare("DROP TABLE replaced"),
			env.DB.prepare("DELETE FROM d1_migrations WHERE name = '9999_replaced.sql'"),
		]);
	});

	it("undoes a migration that fails, and keeps the old version", async () => {
		cloud.release = await makeRelease({
			migrations: [
				{ name: "9001_good.sql", statements: ["CREATE TABLE step_one (id TEXT)"] },
				{
					name: "9002_bad.sql",
					statements: [
						"CREATE TABLE step_two (id TEXT)",
						"INSERT INTO nowhere VALUES (1)",
					],
				},
			],
		});
		await start();
		await runTo("switch");
		const now = await row();
		expect(now).toMatchObject({ status: "failed", step: "database" });
		expect(now!.message).toMatch(/9002_bad\.sql failed and was undone.*no such table: nowhere/);
		expect(cloud.deployed[0].version_id).toBe(LIVE);
		const tables = await env.DB.prepare(
			"SELECT name FROM sqlite_master WHERE name LIKE 'step_%'",
		).all();
		expect(tables.results).toEqual([{ name: "step_one" }]);

		// A corrected release goes on from there, and the time to restore to stays the first one.
		await env.DB.prepare("UPDATE updates SET restore_at = restore_at - 5000").run();
		const first = (await row())!.restore_at;
		cloud.release = await makeRelease({
			migrations: [
				{ name: "9001_good.sql", statements: ["CREATE TABLE step_one (id TEXT)"] },
				{ name: "9002_bad.sql", statements: ["CREATE TABLE step_two (id TEXT)"] },
			],
		});
		const { objects } = await env.FILES.list({ prefix: "_updates/" });
		await env.FILES.delete(objects.map((o) => o.key));
		expect(await start()).toBeNull();
		await runTo("confirm");
		expect((await row())!.restore_at).toBe(first);
		await env.DB.batch([
			env.DB.prepare("DROP TABLE step_one"),
			env.DB.prepare("DROP TABLE step_two"),
			env.DB.prepare("DELETE FROM d1_migrations WHERE name LIKE '900%'"),
		]);
	});

	it("builds the same database as Wrangler, also from several versions behind", async () => {
		const migrations = env.TEST_MIGRATIONS.map(({ name, queries }) => ({
			name,
			statements: queries,
		}));
		const target = { DB: env.EMPTY_DB } as AppEnv;
		await migrate(target, { migrations: migrations.slice(0, 3) });
		const rest = await migrate(target, { migrations });
		expect(rest).toHaveLength(migrations.length - 3);
		expect(await migrate(target, { migrations })).toEqual([]);
		const schema = async (d1: D1Database) =>
			(
				await d1
					.prepare(
						"SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE '_cf_%' AND name NOT LIKE '%d1_migrations%' ORDER BY type, name",
					)
					.all()
			).results;
		expect(await schema(env.EMPTY_DB)).toEqual(await schema(env.DB));
	});
});

describe("whether the button is offered", () => {
	const offered = async () => (await checkForUpdate(academy.env, true)).oneClick;

	it("only for a signed release, on official code", async () => {
		expect(await offered()).toBe("ready");
		cloud.release = await makeRelease({ sources: ["someone-elses-code"] });
		expect(await offered()).toBe("customized");
		expect(await start()).toBe("customized");
		cloud.release = await makeRelease({ version: "9.9.8" });
		expect(await offered()).toBe("unsigned");
		cloud.release = await makeRelease({ repo: "someone/else" });
		expect(await offered()).toBe("unsigned");
		cloud.release = { ...(await makeRelease()), signature: "bm8=" };
		expect(await offered()).toBe("unsigned");
		cloud.release = await makeRelease({ format: 2 });
		expect(await offered()).toBe("unsupported");
		cloud.release = await makeRelease({ permissions: ["workers_scripts:edit", "d1:edit"] });
		expect(await offered()).toBe("unsupported");
		cloud.release = null;
		expect(await offered()).toBe("no-files");
		cloud.broken.set(/GET github\.com/, "down");
		expect(await offered()).toBe("unknown");
		expect(academy.sent).toEqual([]);
	});

	it("never for an older version, and only for the release on the page", async () => {
		expect(await start("9.9.8")).toBe("not_latest");
		cloud.latest = "0.0.0";
		expect(await checkForUpdate(academy.env, true)).toMatchObject({ newer: false });
		expect(await start("0.0.0")).toBe("not_latest");
	});

	it("needs the token", async () => {
		academy = envWithQueue({ CLOUDFLARE_API_TOKEN: "" });
		expect(await start()).toBe("no_token");
	});

	it("takes a test release only when it's asked for by its tag", async () => {
		cloud.latest = "1.0.0-rc.1";
		cloud.release = await makeRelease({ version: "1.0.0-rc.1" });
		const info = await checkForUpdate({ ...academy.env, UPDATE_RELEASE: "v1.0.0-rc.1" });
		expect(info).toMatchObject({ latest: "1.0.0-rc.1", newer: true, oneClick: "ready" });
		expect(cloud.to("GET", /releases\/tags\/v1\.0\.0-rc\.1$/)).toHaveLength(1);
	});
});

describe("who can update", () => {
	const app = new Hono<{ Bindings: AppEnv }>().route("/api", api);
	const request = (path: string, init: RequestInit) =>
		app.fetch(
			new Request(`${ORIGIN}/api${path}`, {
				...init,
				headers: { origin: ORIGIN, "content-type": "application/json", ...init.headers },
			}),
			academy.env,
			createExecutionContext(),
		);
	const body = JSON.stringify({ version: VERSION });
	const post = (cookie: string, path = "/admin/system/update") =>
		request(path, { method: "POST", body, headers: { cookie } });

	it("only the Owner, never another role, an API key or MCP", async () => {
		const { cookie: owner } = await member("owner", "owner@academy.test");
		const others = [
			(await member("admin", "admin@academy.test")).cookie,
			(await member("editor", "editor@academy.test")).cookie,
			await signIn("learner@academy.test"),
		];
		for (const cookie of others) {
			expect((await post(cookie)).status).toBe(403);
			expect((await post(cookie, "/admin/system/update/check-token")).status).toBe(403);
			expect((await call("/admin/system/update", { cookie })).status).toBe(403);
		}
		expect((await request("/admin/system/update", { method: "POST", body })).status).toBe(401);

		const { token: key } = await newKey(owner, "write");
		for (const path of ["/admin/system/update", "/v1/system/update"]) {
			const res = await request(path, {
				method: "POST",
				body,
				headers: { authorization: `Bearer ${key}` },
			});
			expect([401, 403, 404]).toContain(res.status);
		}
		expect(JSON.stringify(OPERATIONS)).not.toMatch(/system\/update|updates? the academy/i);
		expect(await row()).toBeNull();

		const res = await post(owner);
		expect(res.status).toBe(200);
		expect(await json(res)).toMatchObject({ update: { status: "running", to: VERSION } });
		expect((await post(owner)).status).toBe(409);
	});

	it("checks the token on the queue, and never shows it", async () => {
		const { cookie: owner } = await member("owner", "owner@academy.test");
		const status = async () =>
			json(
				await request("/admin/system/update", {
					method: "GET",
					headers: { cookie: owner },
				}),
			);
		expect((await post(owner, "/admin/system/update/check-token")).status).toBe(200);
		expect((await status()).token).toMatchObject({ set: true, checking: true });
		await deliver();
		expect((await status()).token).toMatchObject({
			checking: false,
			error: null,
			worker: "my-academy",
		});
		cloud.tokenStatus = "expired";
		await post(owner, "/admin/system/update/check-token");
		await deliver();
		const answer = await status();
		expect(answer.token.error).toMatch(/has expired/);
		expect(JSON.stringify(answer)).not.toContain(TOKEN);
		expectUntouched();

		for (const file of ["settings", "database"]) {
			const res = await request(`/admin/system/export/${file}`, {
				method: "GET",
				headers: { cookie: owner },
			});
			const text = await res.text();
			expect(text).not.toContain(TOKEN);
			if (file === "settings") expect(text).not.toContain("update.token");
		}
	});
});

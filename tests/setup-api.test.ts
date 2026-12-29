import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "../server/db";
import { getSetupVariables } from "../server/services/status";
import { loadTheme } from "../server/services/theme";
import { call, json, lastCode, sessionCookie, signIn } from "./helpers";

async function confirmOwner(): Promise<string> {
	// The browser can't choose the address: setup codes always go to ADMIN_EMAIL.
	const sent = await call("/auth/code", {
		body: { purpose: "setup", email: "someone-else@academy.test" },
	});
	expect(sent.status).toBe(200);
	const code = await lastCode("owner@academy.test");
	const verified = await call("/auth/verify", { body: { purpose: "setup", code } });
	expect(verified.status).toBe(200);
	expect((await json(verified)).user).toMatchObject({
		email: "owner@academy.test",
		role: "owner",
	});
	return sessionCookie(verified);
}

// These tests run in order, like the wizard: storage carries over between them.
describe("setup wizard API", () => {
	let owner = "";
	beforeAll(async () => {
		owner = await confirmOwner();
	});

	it("shows the deploy check to anyone before setup, with the admin's address masked", async () => {
		const res = await call("/setup/status");
		const state = await json(res);
		expect(state.complete).toBe(false);
		expect(state.adminEmail).toBe("o***@academy.test");
		const ids = state.services.map((s: { id: string }) => s.id);
		expect(ids).toEqual(["worker", "d1", "r2", "r2keys", "kv", "email", "stream", "turnstile"]);
		expect(state.services.find((s: { id: string }) => s.id === "d1").tone).toBe("ok");
		expect(state.r2Keys.all).toBe(false);
		expect(state.services.find((s: { id: string }) => s.id === "r2keys").detail).toBe(
			"R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY not set.",
		);
	});

	it("names every variable and whether it's set, and never its value", async () => {
		const text = await (await call("/setup/status")).text();
		const { variables } = JSON.parse(text) as {
			variables: { name: string; need: string; secret: boolean; state: string }[];
		};
		expect(variables.map((v) => [v.name, v.need, v.secret ? "secret" : "variable"])).toEqual([
			["ADMIN_EMAIL", "required", "variable"],
			["SITE_URL", "required", "variable"],
			["EMAIL_FROM", "required", "variable"],
			["R2_ACCOUNT_ID", "uploads", "variable"],
			["R2_ACCESS_KEY_ID", "uploads", "secret"],
			["R2_SECRET_ACCESS_KEY", "uploads", "secret"],
			["SMTP_URL", "optional", "secret"],
			["STREAM_API_TOKEN", "optional", "secret"],
			["CLOUDFLARE_API_TOKEN", "optional", "secret"],
			["TURNSTILE_SITE_KEY", "optional", "variable"],
			["TURNSTILE_SECRET", "optional", "secret"],
		]);
		const state = Object.fromEntries(variables.map((v) => [v.name, v.state]));
		expect(state).toMatchObject({ ADMIN_EMAIL: "set", R2_ACCOUNT_ID: "missing" });
		expect(text).not.toContain("owner@academy.test");
		expect(text).not.toContain(env.CLOUDFLARE_API_TOKEN);

		const example = getSetupVariables({
			...env,
			ADMIN_EMAIL: "you@example.com",
			SITE_URL: "https://academy.example.com",
			SMTP_URL: "smtps://me:hunter2@smtp.test:465",
		} as never);
		const of = (name: string) => example.find((v) => v.name === name);
		expect(of("ADMIN_EMAIL")?.state).toBe("example");
		expect(of("SITE_URL")?.state).toBe("example");
		expect(of("SMTP_URL")?.state).toBe("set");
		expect(JSON.stringify(example)).not.toContain("hunter2");
	});

	it("keeps R2 key checks for the Owner, and reports missing keys", async () => {
		const res = await call("/setup/r2", { cookie: owner, body: {} });
		expect(res.status).toBe(200);
		expect((await json(res)).result).toMatchObject({ state: "missing", corsSet: false });
		const learner = await signIn("nosy@academy.test");
		expect((await call("/setup/r2", { cookie: learner, body: {} })).status).toBe(403);
	});

	it("only the Owner can name the academy, and finishing closes setup", async () => {
		const learner = await signIn("learner@academy.test");
		expect(
			(await call("/setup/academy", { cookie: learner, body: { name: "Nope" } })).status,
		).toBe(403);

		const saved = await call("/setup/academy", {
			cookie: owner,
			body: { name: "Fernway Academy", template: "editorial", locales: ["es", "en", "xx"] },
		});
		expect(saved.status).toBe(200);
		const langs = await env.DB.prepare(
			"SELECT code, is_default FROM languages ORDER BY position",
		).all();
		expect(langs.results).toEqual([
			{ code: "es", is_default: 1 },
			{ code: "en", is_default: 0 },
		]);
		// The theme follows the template picked here.
		expect((await loadTheme(env, getDb(env.DB))).template).toBe("editorial");

		// The widget ID on its own, or inside the install code people copy from YourGPT.
		for (const widgetId of [
			"abc-123",
			'<script src="https://widget.yourgpt.ai/script.js" data-widget="abc-123"></script>',
		]) {
			const bot = await call("/setup/chatbot", { cookie: owner, body: { widgetId } });
			expect(await json(bot)).toMatchObject({ ok: true, widgetId: "abc-123" });
		}
		expect(
			(await call("/setup/chatbot", { cookie: owner, body: { widgetId: "<p>hi</p>" } }))
				.status,
		).toBe(422);
		// A refused ID leaves the connected chatbot alone.
		expect(await json(await call("/setup/status", { cookie: owner }))).toMatchObject({
			tutor: { widgetId: "abc-123" },
		});

		expect((await call("/setup/finish", { cookie: learner, body: {} })).status).toBe(403);
		expect((await call("/setup/finish", { cookie: owner, body: {} })).status).toBe(200);

		// After setup, the setup code can't be used to claim the academy again.
		expect((await call("/auth/code", { body: { purpose: "setup" } })).status).toBe(409);
		expect(await json(await call("/setup/status"))).toEqual({ ok: true, complete: true });
	});
});

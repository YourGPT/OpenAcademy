import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "../server/db";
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

		const bot = await call("/setup/chatbot", {
			cookie: owner,
			body: {
				widgetCode:
					'<script src="https://widget.yourgpt.ai/script.js" data-widget="abc-123"></script>',
			},
		});
		expect(await json(bot)).toMatchObject({ ok: true, widgetId: "abc-123" });
		expect(
			(await call("/setup/chatbot", { cookie: owner, body: { widgetCode: "<p>hi</p>" } }))
				.status,
		).toBe(422);

		expect((await call("/setup/finish", { cookie: learner, body: {} })).status).toBe(403);
		expect((await call("/setup/finish", { cookie: owner, body: {} })).status).toBe(200);

		// After setup, the setup code can't be used to claim the academy again.
		expect((await call("/auth/code", { body: { purpose: "setup" } })).status).toBe(409);
		expect(await json(await call("/setup/status"))).toEqual({ ok: true, complete: true });
	});
});

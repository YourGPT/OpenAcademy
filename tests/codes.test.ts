import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { getDb } from "../server/db";
import { CODE_MAX_ATTEMPTS, CODE_TTL_MS, issueCode, verifyCode } from "../server/lib/codes";
import { randomCode } from "../server/lib/crypto";

const db = getDb(env.DB);

describe("sign-in codes", () => {
	it("makes 6-digit codes", () => {
		for (let i = 0; i < 50; i++) expect(randomCode()).toMatch(/^\d{6}$/);
	});

	it("stores only a hash of the code", async () => {
		const issued = await issueCode(env, db, { email: "hash@academy.test", purpose: "signin" });
		if (!issued.ok) throw new Error("not issued");
		const row = await env.DB.prepare("SELECT code_hash FROM login_codes WHERE id = ?")
			.bind(issued.id)
			.first<{ code_hash: string }>();
		expect(row?.code_hash).toBeTruthy();
		expect(row?.code_hash).not.toContain(issued.code);
	});

	it("accepts the right code once", async () => {
		const email = "once@academy.test";
		const issued = await issueCode(env, db, {
			email,
			purpose: "signin",
			newsOptIn: true,
			locale: "es",
		});
		if (!issued.ok) throw new Error("not issued");
		const ok = await verifyCode(env, db, { email, purpose: "signin", code: issued.code });
		expect(ok).toEqual({ ok: true, newsOptIn: true, locale: "es" });
		const again = await verifyCode(env, db, { email, purpose: "signin", code: issued.code });
		expect(again).toEqual({ ok: false, reason: "expired" });
	});

	it("allows 3 tries, then ends the code", async () => {
		const email = "tries@academy.test";
		const issued = await issueCode(env, db, { email, purpose: "signin" });
		if (!issued.ok) throw new Error("not issued");
		const wrong = issued.code === "000000" ? "111111" : "000000";
		expect(CODE_MAX_ATTEMPTS).toBe(3);
		expect(await verifyCode(env, db, { email, purpose: "signin", code: wrong })).toEqual({
			ok: false,
			reason: "mismatch",
			triesLeft: 2,
		});
		expect(await verifyCode(env, db, { email, purpose: "signin", code: wrong })).toEqual({
			ok: false,
			reason: "mismatch",
			triesLeft: 1,
		});
		expect(await verifyCode(env, db, { email, purpose: "signin", code: wrong })).toEqual({
			ok: false,
			reason: "too_many_tries",
		});
		// Even the right code no longer works.
		expect(
			(await verifyCode(env, db, { email, purpose: "signin", code: issued.code })).ok,
		).toBe(false);
	});

	it("expires after 10 minutes", async () => {
		const email = "late@academy.test";
		const issued = await issueCode(env, db, { email, purpose: "signin" });
		if (!issued.ok) throw new Error("not issued");
		expect(CODE_TTL_MS).toBe(10 * 60 * 1000);
		await env.DB.prepare("UPDATE login_codes SET expires_at = ? WHERE id = ?")
			.bind(Date.now() - 1, issued.id)
			.run();
		expect(await verifyCode(env, db, { email, purpose: "signin", code: issued.code })).toEqual({
			ok: false,
			reason: "expired",
		});
	});

	it("makes people wait before a new code, and the new code replaces the old one", async () => {
		const email = "resend@academy.test";
		const first = await issueCode(env, db, { email, purpose: "signin" });
		if (!first.ok) throw new Error("not issued");
		const blocked = await issueCode(env, db, { email, purpose: "signin" });
		expect(blocked.ok).toBe(false);
		if (!blocked.ok) expect(blocked.retryAfter).toBeGreaterThan(50);

		await env.DB.prepare("UPDATE login_codes SET created_at = ? WHERE id = ?")
			.bind(Date.now() - 61_000, first.id)
			.run();
		const second = await issueCode(env, db, { email, purpose: "signin" });
		if (!second.ok) throw new Error("not reissued");
		if (first.code !== second.code) {
			expect(
				(await verifyCode(env, db, { email, purpose: "signin", code: first.code })).ok,
			).toBe(false);
		}
		expect(
			(await verifyCode(env, db, { email, purpose: "signin", code: second.code })).ok,
		).toBe(true);
	});

	it("keeps setup codes apart from sign-in codes", async () => {
		const email = "owner@academy.test";
		const issued = await issueCode(env, db, { email, purpose: "setup" });
		if (!issued.ok) throw new Error("not issued");
		expect(
			(await verifyCode(env, db, { email, purpose: "signin", code: issued.code })).ok,
		).toBe(false);
		expect((await verifyCode(env, db, { email, purpose: "setup", code: issued.code })).ok).toBe(
			true,
		);
	});
});

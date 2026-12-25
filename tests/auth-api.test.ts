import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { AppEnv } from "../server/env";
import { call, json, lastCode, ORIGIN, sessionCookie, signIn } from "./helpers";
import worker from "./worker";

/** As if the last code was sent two minutes ago. */
const afterCooldown = (email: string) =>
	env.DB.prepare("UPDATE login_codes SET created_at = created_at - 120000 WHERE email = ?")
		.bind(email)
		.run();

describe("email-code sign-in API", () => {
	it("signs a new learner up and in", async () => {
		const email = "Ana@Example.test";
		const sent = await call("/auth/code", { body: { email, newsOptIn: false, locale: "es" } });
		expect(sent.status).toBe(200);
		expect(await json(sent)).toMatchObject({ ok: true, resendAfter: 60, expiresIn: 600 });

		const code = await lastCode("ana@example.test");
		const verified = await call("/auth/verify", { body: { email, code } });
		expect(verified.status).toBe(200);
		const body = await json(verified);
		expect(body.user).toMatchObject({
			email: "ana@example.test",
			role: null,
			newsOptIn: false,
			locale: "es",
		});

		const cookie = sessionCookie(verified);
		expect(verified.headers.get("set-cookie")).toMatch(/HttpOnly/);
		expect(verified.headers.get("set-cookie")).toMatch(/SameSite=Lax/);

		const me = await json(await call("/me", { cookie }));
		expect(me.user.email).toBe("ana@example.test");
	});

	it("leaves the course-news opt-in off unless ticked", async () => {
		const off = await signIn("news-off@academy.test");
		expect((await json(await call("/me", { cookie: off }))).user.newsOptIn).toBe(false);
		const on = await signIn("news-on@academy.test", { newsOptIn: true });
		expect((await json(await call("/me", { cookie: on }))).user.newsOptIn).toBe(true);
	});

	it("reports a wrong code with the tries left", async () => {
		const email = "wrong@academy.test";
		await call("/auth/code", { body: { email } });
		const code = await lastCode(email);
		const wrong = code === "123456" ? "654321" : "123456";
		const res = await call("/auth/verify", { body: { email, code: wrong } });
		expect(res.status).toBe(400);
		expect(await json(res)).toMatchObject({ error: "mismatch", triesLeft: 2 });
	});

	it("rejects bad addresses and a resend inside the cooldown", async () => {
		expect((await call("/auth/code", { body: { email: "not-an-email" } })).status).toBe(400);
		const email = "cooldown@academy.test";
		expect((await call("/auth/code", { body: { email } })).status).toBe(200);
		const again = await call("/auth/code", { body: { email } });
		expect(again.status).toBe(429);
		expect(await json(again)).toMatchObject({ error: "cooldown" });
	});

	it("limits code requests per address", async () => {
		const email = "flood@academy.test";
		for (let i = 0; i < 6; i++) {
			await call("/auth/code", { body: { email } });
			await afterCooldown(email);
		}
		const blocked = await call("/auth/code", { body: { email } });
		expect(blocked.status).toBe(429);
		const body = await json(blocked);
		expect(body).toMatchObject({ error: "rate_limited" });
		// Says when to come back.
		expect(body.retryAfter).toBeGreaterThan(3500);
		expect(body.retryAfter).toBeLessThanOrEqual(3600);
	});

	it("counts only the codes it makes, not clicks it refuses", async () => {
		const email = "clicker@academy.test";
		const headers = { "cf-connecting-ip": "203.0.113.7" };
		const ask = () => call("/auth/code", { body: { email }, headers });
		expect(await json(await ask())).toMatchObject({ ok: true, sent: true });
		// More than either hourly limit.
		for (let i = 0; i < 25; i++) {
			expect(await json(await ask())).toMatchObject({ error: "cooldown", sent: true });
		}
		await afterCooldown(email);
		expect((await ask()).status).toBe(200);
	});

	it("says when no email went out, and doesn't lock out an admin who's fixing email", async () => {
		const email = "no-sender@academy.test";
		const broken = {
			...env,
			SMTP_URL: undefined,
			EMAIL: {
				send: async () => {
					throw new Error("domain not onboarded");
				},
			} as unknown as SendEmail,
		};
		const ask = async (from: AppEnv, ip: string) => {
			const ctx = createExecutionContext();
			const res = await worker.fetch(
				new Request(`${ORIGIN}/api/auth/code`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						origin: ORIGIN,
						"cf-connecting-ip": ip,
					},
					body: JSON.stringify({ email }),
				}),
				from,
				ctx,
			);
			await waitOnExecutionContext(ctx);
			return json(res);
		};
		// More than the six emails an hour, and the next click within the minute says it too.
		for (let i = 0; i < 8; i++) {
			expect(await ask(broken, "203.0.113.8")).toMatchObject({ ok: true, sent: false });
			if (!i)
				expect(await ask(broken, "203.0.113.8")).toMatchObject({
					error: "cooldown",
					sent: false,
				});
			await afterCooldown(email);
		}
		// Email works now: the failed ones didn't use up the limit.
		expect(await ask(env, "203.0.113.8")).toMatchObject({ ok: true, sent: true });
		await afterCooldown(email);
		// Codes still can't be made without end, from any number of addresses.
		for (let i = 8; i < 20; i++) {
			expect(await ask(broken, "203.0.113.9")).toMatchObject({ ok: true });
			await afterCooldown(email);
		}
		expect(await ask(broken, "203.0.113.10")).toMatchObject({ error: "rate_limited" });
	});

	it("refuses changes from another site", async () => {
		const res = await call("/auth/code", {
			body: { email: "x@academy.test" },
			origin: "https://evil.test",
		});
		expect(res.status).toBe(403);
		expect(
			(await call("/auth/code", { body: { email: "x@academy.test" }, origin: null })).status,
		).toBe(403);
	});

	it("ignores forged and revoked sessions", async () => {
		const cookie = await signIn("revoke@academy.test");
		const [name, value] = cookie.split("=");
		const forged = `${name}=${value.slice(0, -4)}AAAA`;
		expect((await json(await call("/me", { cookie: forged }))).user).toBeNull();

		const out = await call("/auth/sign-out", { method: "POST", cookie });
		expect(out.status).toBe(200);
		expect(out.headers.get("set-cookie")).toMatch(/Max-Age=0/);
		expect((await json(await call("/me", { cookie }))).user).toBeNull();
	});

	it("lets a learner change their language and course news", async () => {
		const cookie = await signIn("prefs@academy.test");
		const res = await call("/me", {
			method: "PATCH",
			cookie,
			body: { locale: "he", newsOptIn: true },
		});
		expect(res.status).toBe(200);
		expect((await json(res)).user).toMatchObject({ locale: "he", newsOptIn: true });
		expect(
			(await call("/me", { method: "PATCH", cookie, body: { locale: "xx" } })).status,
		).toBe(400);
		expect((await call("/me", { method: "PATCH", body: { locale: "es" } })).status).toBe(401);
	});
});

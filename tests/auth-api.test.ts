import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { call, json, lastCode, sessionCookie, signIn } from "./helpers";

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
			await env.DB.prepare(
				"UPDATE login_codes SET created_at = created_at - 120000 WHERE email = ?",
			)
				.bind(email)
				.run();
		}
		const blocked = await call("/auth/code", { body: { email } });
		expect(blocked.status).toBe(429);
		expect(await json(blocked)).toMatchObject({ error: "rate_limited" });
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

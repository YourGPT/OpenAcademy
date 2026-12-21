import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Role } from "../server/lib/permissions";
import { call, json, signIn } from "./helpers";

async function signInAs(role: Role, email = `${role}@academy.test`): Promise<string> {
	const cookie = await signIn(email);
	await env.DB.prepare("UPDATE users SET role = ? WHERE email = ?").bind(role, email).run();
	return cookie;
}

describe("admin API and roles", () => {
	it("keeps learners out of the admin", async () => {
		const learner = await signIn("plain@academy.test");
		expect((await call("/admin/settings/general", { cookie: learner })).status).toBe(403);
		expect((await call("/admin/settings/general")).status).toBe(401);
	});

	it("lets Owners and Admins change general settings, and no one else", async () => {
		for (const role of ["editor", "support", "viewer"] as const) {
			const cookie = await signInAs(role);
			expect((await call("/admin/settings/general", { cookie })).status, role).toBe(403);
		}
		const admin = await signInAs("admin");
		const res = await call("/admin/settings/general", {
			method: "PUT",
			cookie: admin,
			body: {
				name: "Support Academy",
				contactEmail: "help@academy.test",
				timeZone: "Asia/Kolkata",
				accessMode: "email",
				notifications: { weekly: true, bogus: true },
			},
		});
		expect(res.status).toBe(200);
		const values = await json(await call("/admin/settings/general", { cookie: admin }));
		expect(values.academy).toEqual({
			name: "Support Academy",
			contactEmail: "help@academy.test",
			timeZone: "Asia/Kolkata",
		});
		expect(values["access.mode"]).toBe("email");
		expect(values.notifications).toEqual({
			upload: true,
			missing: true,
			handoff: true,
			weekly: true,
		});

		const bad = await call("/admin/settings/general", {
			method: "PUT",
			cookie: admin,
			body: { timeZone: "Mars/Olympus" },
		});
		expect(bad.status).toBe(400);
	});

	it("keeps deploy settings and backups for the Owner", async () => {
		const admin = await signInAs("admin", "admin2@academy.test");
		expect((await call("/admin/system/export/settings", { cookie: admin })).status).toBe(403);
		expect((await call("/admin/system/test-email", { cookie: admin, body: {} })).status).toBe(
			403,
		);

		const owner = await signInAs("owner", "boss@academy.test");
		const exported = await call("/admin/system/export/settings", { cookie: owner });
		expect(exported.status).toBe(200);
		const text = await exported.text();
		expect(text).not.toContain("fallbackSecret");

		const test = await call("/admin/system/test-email", { cookie: owner, body: {} });
		expect(test.status).toBe(200);
		expect((await json(test)).via).toBe("email-sending");
	});
});

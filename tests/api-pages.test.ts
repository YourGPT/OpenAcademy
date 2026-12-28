import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { auditLog, components, emailTemplates, languages, pages, users } from "../db/schema";
import { getDb } from "../server/db";
import { type Theme, themeFile } from "../server/lib/theme";
import { publishedPage } from "../server/services/pages";
import { publishTheme, readTheme } from "../server/services/theme";
import { member, newKey, request } from "./key-helpers";

const db = getDb(env.DB);
let token = "";
let keyId = "";
let ownerId = "";

const get = (path: string) => request(token, `/v1${path}`);
const post = (path: string, body: unknown = {}) => request(token, `/v1${path}`, { body });
const patch = (path: string, body: unknown) =>
	request(token, `/v1${path}`, { method: "PATCH", body });
const del = (path: string) => request(token, `/v1${path}`, { method: "DELETE" });
const live = (slug: string) => publishedPage(env as never, db, slug, "en");
const text = (heading: string) => ({ type: "text", text: { en: { heading } } });

beforeAll(async () => {
	const { cookie, id } = await member("owner", "pages-owner@academy.test");
	ownerId = id;
	({ token, id: keyId } = await newKey(cookie, "write", "Page writer"));
	await db
		.insert(languages)
		.values({ code: "es", enabled: true, position: 1 })
		.onConflictDoUpdate({ target: languages.code, set: { enabled: true } });
});

describe("pages with a key", () => {
	it("creates and edits a draft, and only publishing makes it public", async () => {
		const made = await post("/pages", {
			name: "Webinar",
			title: { es: "Seminario" },
			sections: [
				text("Join us"),
				{ type: "faq", text: { en: { items: [{ q: "Free?", a: "Yes." }] } } },
			],
		});
		expect(made.status).toBe(200);
		const page = made.body.data;
		expect(page).toMatchObject({
			kind: "custom",
			status: "draft",
			path: "/webinar",
			title: { en: "Webinar", es: "Seminario" },
			problems: [],
		});
		expect(await live("webinar")).toBeNull();
		await post(`/pages/${page.id}/publish`);
		expect((await live("webinar"))?.sections).toHaveLength(2);

		// One section kept, one changed in one field, one new.
		const [first, faq] = page.sections;
		const edited = await patch(`/pages/${page.id}`, {
			slug: "webinar-2",
			sections: [
				{ id: faq.id },
				{ id: first.id, style: { bg: "dark" }, text: { es: { heading: "Únete" } } },
				{ type: "cta", text: { en: { heading: "Go", buttonText: "Go" } } },
			],
		});
		expect(edited.body.data).toMatchObject({
			status: "published",
			path: "/webinar",
			newSlug: "webinar-2",
			unpublishedChanges: true,
			problems: [{ type: "cta", problem: "A button has no link." }],
		});
		expect(edited.body.data.sections[0]).toEqual(faq);
		expect(edited.body.data.sections[1]).toMatchObject({
			style: { bg: "dark", spacing: "m" },
			text: { en: { heading: "Join us" }, es: { heading: "Únete" } },
		});
		expect((await live("webinar"))?.sections).toHaveLength(2);

		const refused = await post(`/pages/${page.id}/publish`);
		expect([refused.status, refused.body.error]).toEqual([409, "page_unfinished"]);
		expect(refused.body.problems).toHaveLength(1);
		const done = await post(`/pages/${page.id}/publish`, { publishAnyway: true });
		expect(done.body.data).toMatchObject({ status: "published", path: "/webinar-2" });
		expect((await live("webinar-2"))?.sections).toHaveLength(3);

		// What get_page returns can be sent back as it is.
		const read = (await get(`/pages/${page.id}`)).body.data;
		const same = await patch(`/pages/${page.id}`, {
			title: read.title,
			sections: read.sections,
		});
		expect(same.body.data).toEqual(read);
	});

	it("schedules, duplicates, takes offline and deletes", async () => {
		const { id } = (await post("/pages", { name: "Later", sections: [text("Soon")] })).body
			.data;
		const publishAt = new Date(Date.now() + 86_400_000).toISOString();
		const scheduled = await post(`/pages/${id}/publish`, { publishAt });
		expect(scheduled.body.data).toMatchObject({ status: "scheduled", publishAt });
		expect(await live("later")).toBeNull();
		expect((await post(`/pages/${id}/publish`, { publishAt: "2026-99-99" })).body.error).toBe(
			"invalid_input",
		);
		await post(`/pages/${id}/publish`);
		expect(await live("later")).not.toBeNull();

		const copy = (await post(`/pages/${id}/duplicate`)).body.data;
		expect(copy).toMatchObject({ status: "draft", path: "/later-copy", name: "Later (copy)" });
		await post(`/pages/${id}/unpublish`);
		expect(await live("later")).toBeNull();
		expect((await get(`/pages/${id}`)).body.data.sections).toHaveLength(1);
		const list = (await get("/pages?perPage=100")).body.data;
		expect(list.map((p: { id: string }) => p.id)).toEqual(
			expect.arrayContaining(["home", "courses", "before-call", id, copy.id]),
		);
		expect((await del(`/pages/${id}`)).status).toBe(200);
		expect((await get(`/pages/${id}`)).status).toBe(404);
	});

	it("says what it can't use, and saves nothing then", async () => {
		const before = (await db.select().from(pages).all()).length;
		const res = await post("/pages", {
			name: "Wrong",
			sections: [
				{
					type: "hero",
					data: { buttonLink: "javascript:alert(1)" },
					text: { en: { headline: "x" } },
				},
				{ type: "video", data: { lessonId: "nope" } },
				{ type: "component", componentId: "nope" },
				{ type: "home.hero" },
				{ id: "unknown" },
				{ type: "text", text: { en: { heading: "x".repeat(2001) } } },
			],
		});
		expect(res.body.error).toBe("invalid_input");
		expect(res.body.issues).toEqual([
			"sections[0].data.buttonLink isn't valid.",
			"sections[0].text.en.headline isn't a field here.",
			"sections[2].componentId: no component has this ID.",
			"sections[3]: home.hero is only for the academy's built-in pages.",
			"sections[4]: no section here has this ID.",
			"sections[5].text.en.heading is too long: 2000 characters at most.",
			"sections[1].data.lessonId: no lesson has the ID nope.",
		]);
		await db.update(languages).set({ enabled: false }).where(eq(languages.code, "hi"));
		const off = await post("/pages", {
			name: "Wrong",
			title: { hi: "x" },
		});
		expect(off.body.issues).toEqual(["title.hi: this language is turned off in the academy."]);
		expect((await db.select().from(pages).all()).length).toBe(before);
		expect((await post("/pages", { name: "Admin", slug: "admin" })).body.error).toBe(
			"address_reserved",
		);
		expect((await patch("/pages/nope", { name: "x" })).status).toBe(404);
	});

	it("edits built-in pages, but keeps their blocks, name and address", async () => {
		// Reading doesn't make the page's row.
		const home = (await get("/pages/home")).body.data;
		expect(home).toMatchObject({ id: "home", kind: "builtin", status: "published", path: "/" });
		expect(await db.select().from(pages).where(eq(pages.slug, "@home")).get()).toBeUndefined();

		const locked = home.sections.map((s: { type: string }) => ({ type: s.type }));
		const edited = await patch("/pages/home", { sections: [text("News"), ...locked] });
		expect(edited.body.data.sections.map((s: { type: string }) => s.type)).toEqual([
			"text",
			"home.hero",
			"home.paths",
			"home.courses",
			"home.cta",
		]);
		// Left out, the band is still hidden, as it was.
		expect(edited.body.data.sections[4].hidden).toBe(true);
		const without = await patch("/pages/home", { sections: [text("News")] });
		expect(without.body.issues).toHaveLength(4);
		for (const res of [
			await patch("/pages/home", { name: "Start" }),
			await post("/pages/home/unpublish"),
			await post("/pages/home/duplicate"),
			await post("/pages/home/publish", { publishAt: "2030-01-01" }),
			await del("/pages/home"),
		])
			expect([res.status, res.body.error]).toEqual([409, "builtin_page"]);
		expect((await post("/pages/home/publish")).body.data.path).toBe("/");
		expect((await live("@home"))?.sections[0].values.heading).toBe("News");
	});

	it("lists each section type once, with its fields", async () => {
		const { data } = (await get("/section-types")).body;
		const hero = data.sections.find((s: { type: string }) => s.type === "hero");
		expect(hero.fields).toContainEqual({
			key: "buttonLink",
			label: "Button link",
			in: "data",
			takes: "link",
		});
		for (const s of data.sections)
			for (const f of s.fields) expect(data.values, f.takes).toHaveProperty(f.takes);
	});

	it("names the key in the record of each change", async () => {
		const { id } = (await post("/pages", { name: "Logged" })).body.data;
		await patch(`/pages/${id}`, { sections: [text("Hi")] });
		await post(`/pages/${id}/publish`);
		const rows = await db.select().from(auditLog).where(eq(auditLog.target, id)).all();
		expect(rows.map((r) => [r.action, r.apiKeyId])).toEqual([
			["page.create", keyId],
			["api.update_page", keyId],
			["page.publish", keyId],
		]);
	});
});

describe("components with a key", () => {
	it("makes a code component, puts it on a page and changes both at once", async () => {
		const made = await post("/components", {
			name: "Banner",
			kind: "code",
			html: "<b>{{ title }}</b>",
			fields: [{ key: "title", label: "Title", type: "text", perLanguage: true }],
		});
		expect(made.body.data).toMatchObject({ kind: "code", css: "", usedOn: [] });
		const { id } = made.body.data;
		const page = await post("/pages", {
			name: "With banner",
			sections: [{ type: "component", componentId: id, text: { en: { title: "Hello" } } }],
		});
		const pageId = page.body.data.id;
		expect((await get(`/components/${id}`)).body.data.usedOn).toEqual([
			{ pageId, name: "With banner", live: false },
		]);
		await post(`/pages/${pageId}/publish`);
		const changed = await patch(`/components/${id}`, { html: "<i>{{ title }}</i>" });
		expect(changed.body.data).toMatchObject({
			pagesUpdated: 1,
			name: "Banner",
			fields: [{ key: "title" }],
			usedOn: [{ pageId, live: true }],
		});
		expect((await live("with-banner"))?.sections[0].code?.html).toBe("<i>Hello</i>");
		const inUse = await del(`/components/${id}`);
		expect([inUse.status, inUse.body.error, inUse.body.pages]).toEqual([409, "in_use", 1]);
		await del(`/pages/${pageId}`);
		expect((await del(`/components/${id}`)).status).toBe(200);
		// One record for making it, not a second one for its content.
		const rows = await db.select().from(auditLog).where(eq(auditLog.target, id)).all();
		expect(rows.map((r) => r.action)).toEqual([
			"component.create",
			"component.update",
			"component.delete",
		]);
	});

	it("saves sections, and copies the components that ship with the academy", async () => {
		const made = await post("/components", {
			name: "Contact",
			kind: "section",
			section: {
				type: "cta",
				data: { buttonLink: "/courses" },
				text: { en: { heading: "Hi", buttonText: "Go" } },
			},
		});
		const { id } = made.body.data;
		const changed = await patch(`/components/${id}`, {
			section: { text: { en: { heading: "Hello" } } },
		});
		expect(changed.body.data.section).toMatchObject({
			type: "cta",
			data: { buttonLink: "/courses" },
			text: { en: { heading: "Hello", buttonText: "Go" } },
		});
		expect((await patch(`/components/${id}`, { html: "<b></b>" })).body.issues).toEqual([
			"html isn't for a saved section.",
		]);

		const repo = "repo:webinar-banner";
		const original = (await get(`/components/${repo}`)).body.data;
		expect(original).toMatchObject({ id: repo, kind: "repo" });
		expect((await patch(`/components/${repo}`, { name: "x" })).body.error).toBe(
			"repo_component",
		);
		const copy = await post("/components", { name: "Mine", kind: "code", copyFrom: repo });
		expect(copy.body.data).toMatchObject({ html: original.html, fields: original.fields });
		expect(
			(await post("/components", { name: "x", kind: "code", copyFrom: "repo:nope" })).body
				.error,
		).toBe("component_not_found");
		const nested = await post("/components", {
			name: "x",
			kind: "section",
			section: { type: "component", componentId: repo },
		});
		expect(nested.body.error).toBe("invalid_input");
	});

	it("keeps code components and custom HTML from a creator who became an Editor", async () => {
		const admin = await member("admin", "pages-demoted@academy.test");
		const { token: theirs } = await newKey(admin.cookie, "write");
		const as = (path: string, body: unknown, method = "POST") =>
			request(theirs, `/v1${path}`, { method, body });
		const code = (await as("/components", { name: "C", kind: "code", html: "<b></b>" })).body
			.data;
		const html = { type: "html", text: { en: { html: "<b>1</b>" } } };
		const page = (await as("/pages", { name: "Html", sections: [html] })).body.data;
		await db.update(users).set({ role: "editor" }).where(eq(users.id, admin.id));

		for (const res of [
			await as("/components", { name: "D", kind: "code", html: "<b></b>" }),
			await as(`/components/${code.id}`, { html: "<i></i>" }, "PATCH"),
			await as(`/components/${code.id}`, {}, "DELETE"),
			await as(`/pages/${page.id}`, { removeMenuLinks: true }, "DELETE"),
			await as("/appearance", { preset: "ocean" }, "PATCH"),
			await as("/emails/welcome/template", { subject: { en: "x" } }, "PATCH"),
		])
			expect([res.status, res.body.error]).toEqual([403, "forbidden"]);
		const row = await db.select().from(components).where(eq(components.id, code.id)).get();
		expect(row?.html).toBe("<b></b>");
		const { id } = page.sections[0];
		const change = await as(
			`/pages/${page.id}`,
			{ sections: [{ id, text: { en: { html: "<script>1</script>" } } }] },
			"PATCH",
		);
		expect(change.body.issues).toEqual(["sections[0].text.en.html isn't valid."]);
		const add = await as(`/pages/${page.id}`, { sections: [{ id }, html] }, "PATCH");
		expect(add.body.issues).toEqual([
			"sections[1]: only Owners and Admins can add custom HTML.",
		]);
		const fine = await as(`/pages/${page.id}`, { sections: [text("Mine"), { id }] }, "PATCH");
		expect(fine.body.data.sections[1].text.en.html).toBe("<b>1</b>");
		expect(
			(await as("/components", { name: "S", kind: "section", section: text("Mine") })).status,
		).toBe(200);
	});
});

describe("email templates with a key", () => {
	it("changes only what's sent, and goes back to the default", async () => {
		const before = (await get("/emails/welcome")).body.data;
		expect(before.edited).toBe(false);
		expect(before.variables.map((v: { write: string }) => v.write)).toContain("{name}");
		const button = before.blocks.find((b: { type: string }) => b.type === "button");
		const res = await patch("/emails/welcome/template", {
			subject: { en: "Hello {name}" },
			blocks: [
				...before.blocks.map((b: { id: string }) =>
					b.id === button.id
						? { id: b.id, text: { en: { label: "Start" } } }
						: { id: b.id },
				),
				{ type: "divider" },
			],
		});
		expect(res.status).toBe(200);
		const after = (await get("/emails/welcome")).body.data;
		expect(after).toMatchObject({
			edited: true,
			subject: { ...before.subject, en: "Hello {name}" },
		});
		expect(after.blocks).toHaveLength(before.blocks.length + 1);
		expect(after.blocks[0]).toEqual(before.blocks[0]);
		expect(after.blocks.find((b: { id: string }) => b.id === button.id).text).toEqual({
			...button.text,
			en: { label: "Start" },
		});
		await del("/emails/welcome/template");
		expect((await get("/emails/welcome")).body.data).toEqual(before);
	});

	it("refuses a template that would break the email", async () => {
		const save = (kind: string, body: unknown) => patch(`/emails/${kind}/template`, body);
		const noCode = await save("sign-in-code", { subject: { en: "Your code" } });
		expect([noCode.status, noCode.body.error]).toEqual([422, "template_problems"]);
		expect(noCode.body.problems).toContainEqual({ code: "code_in_subject", detail: "en" });
		expect(
			(await save("welcome", { blocks: [{ type: "text", text: { en: { txt: "x" } } }] })).body
				.issues,
		).toEqual(["blocks[0].text.en.txt isn't a field here."]);
		expect((await save("welcome", { subject: { en: "x".repeat(400) } })).body.issues).toEqual([
			"subject.en is too long: 300 characters at most.",
		]);
		expect((await save("nope", {})).body.error).toBe("invalid_input");
		expect(await db.select().from(emailTemplates).all()).toEqual(
			expect.not.arrayContaining([expect.objectContaining({ kind: "sign-in-code" })]),
		);
	});

	it("sends a test only to the key's creator, without saving", async () => {
		const res = await post("/emails/welcome/test", { subject: { en: "Trying this" } });
		expect(res.body.data.to).toBe("pages-owner@academy.test");
		expect((await get("/emails/welcome")).body.data.edited).toBe(false);
		expect((await post("/emails/welcome/test", { to: "x@example.com" })).body.issues).toEqual([
			"to isn't a field here.",
		]);
	});
});

describe("appearance with a key", () => {
	const HEAD = "<script>analytics()</script>";
	const current = async () => (await get("/appearance")).body.data;

	it("changes only what's sent, at once, and restores the old theme from its file", async () => {
		await publishTheme(env as never, db, { ...(await readTheme(db)), head: HEAD }, ownerId, {
			headCode: true,
		});
		const before = await current();
		const old: Theme = before.themeFile.theme;
		expect(before).toMatchObject({ hasHeadCode: true, logoUrl: null });
		expect(JSON.stringify(before)).not.toContain("analytics");

		const [courses, ...others] = old.menu;
		const res = await patch("/appearance", {
			preset: "ocean",
			header: {
				button: true,
				buttonText: { en: "Demo" },
				buttonLink: "https://example.com/demo",
			},
			footer: { socialLinks: { x: "https://x.com/academy" } },
			menu: [
				{ id: others[0].id },
				{ id: courses.id, label: { en: "All courses" } },
				{ label: { en: "Docs" }, href: "https://docs.example.com" },
			],
		});
		expect(res.status).toBe(200);
		const now = await readTheme(db);
		expect(now).toMatchObject({ preset: "ocean", mode: old.mode, head: HEAD });
		expect(now.header).toEqual({
			...old.header,
			button: true,
			buttonText: { en: "Demo" },
			buttonLink: "https://example.com/demo",
		});
		expect(now.footer.columns).toEqual(old.footer.columns);
		expect(now.menu.slice(0, 2)).toEqual([
			others[0],
			{ ...courses, label: { ...courses.label, en: "All courses" } },
		]);
		expect(now.menu).toHaveLength(3);

		const studio = await post("/appearance/template", { template: "studio" });
		expect(studio.body.data.themeFile.theme).toMatchObject({
			template: "studio",
			mode: "dark",
			header: { buttonText: { en: "Demo" } },
		});
		const back = await post("/appearance/import", { themeFile: before.themeFile });
		expect(back.body.data.headCodeSkipped).toBe(false);
		expect(await readTheme(db)).toEqual({ ...old, head: HEAD });
	});

	it("never sets code for <head>, and says what it can't use", async () => {
		const theme = await readTheme(db);
		const evil = "<script>steal()</script>";
		expect((await patch("/appearance", { head: evil })).body.issues).toEqual([
			"head isn't a field here.",
		]);
		const file = themeFile({ ...theme, head: evil });
		const res = await post("/appearance/import", { themeFile: file });
		expect(res.body.data).toMatchObject({ headCodeSkipped: true, hasHeadCode: true });
		expect((await readTheme(db)).head).toBe(theme.head);

		expect((await post("/appearance/import", { themeFile: { theme } })).body.error).toBe(
			"not_a_theme_file",
		);
		const wrong = await post("/appearance/import", {
			themeFile: { ...file, theme: { ...theme, preset: "neon", colour: "red" } },
		});
		expect(wrong.body.issues).toEqual([
			"theme.preset isn't valid.",
			"theme.colour isn't a field here.",
		]);
		expect(
			(await patch("/appearance", { header: { buttonLink: "javascript:x" } })).body.issues,
		).toEqual(["header.buttonLink isn't valid."]);
		expect(await readTheme(db)).toEqual(theme);
	});
});

import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { courses, courseTranslations, languages, pages, teamInvites, users } from "../db/schema";
import { getDb } from "../server/db";
import {
	newSection,
	nothingToShow,
	type PageDoc,
	sectionProblems,
	starterDoc,
} from "../server/lib/page-model";
import { docProblems } from "../server/lib/page-resolve";
import { fillTemplate, hiddenByDate, sandboxDocument } from "../server/lib/sandbox";
import {
	applyTemplate,
	defaultTheme,
	linkedPage,
	normalizeTheme,
	readThemeFile,
	relinkPages,
	safeCss,
	themeCss,
	themeFile,
} from "../server/lib/theme";
import { movedTo, publishedPage } from "../server/services/pages";
import { inviteMembers } from "../server/services/team";
import { loadTheme, publishTheme } from "../server/services/theme";
import { call, json, signIn } from "./helpers";

const db = getDb(env.DB);

describe("themes", () => {
	it("cleans what it stores and keeps texts when the template changes", () => {
		const theme = normalizeTheme({
			template: "editorial",
			preset: "neon",
			mode: "dark",
			header: { buttonLink: "javascript:alert(1)", buttonText: { en: "Book a demo", xx: 5 } },
			menu: [
				{ label: { en: "Docs" }, href: "https://docs.example.com" },
				{ label: { en: "Bad" }, href: "javascript:void(0)" },
			],
			tagline: { en: "Learn Fernway", es: "Aprende Fernway" },
		});
		expect(theme.template).toBe("editorial");
		expect(theme.preset).toBe("forest");
		expect(theme.mode).toBe("dark");
		expect(theme.header.buttonLink).toBe("");
		expect(theme.header.buttonText).toEqual({ en: "Book a demo" });
		expect(theme.menu.map((m) => m.href)).toEqual(["https://docs.example.com"]);

		const studio = applyTemplate(theme, "studio");
		expect(studio).toMatchObject({
			template: "studio",
			preset: "violet",
			mode: "dark",
			font: "inter",
		});
		expect(studio.header.layout).toBe("minimal");
		expect(studio.tagline).toEqual(theme.tagline);
		expect(studio.menu).toEqual(theme.menu);
	});

	it("turns a theme into CSS variables", () => {
		const css = themeCss(normalizeTheme({ template: "studio" }));
		expect(css).toContain("--primary:#7C3AED");
		expect(css).toContain("--color-zinc-950:#FAFAFA");
		expect(css).toContain("Inter Variable");
		const warm = themeCss(normalizeTheme({ template: "editorial" }));
		expect(warm).toContain("--background:#FAF7F2");
		expect(warm).toContain("Instrument Serif");
		expect(safeCss("a{}</style><script>x</script>")).not.toContain("</style>");
	});

	it("reads only real theme files", () => {
		const theme = defaultTheme("editorial");
		expect(readThemeFile(themeFile(theme))?.template).toBe("editorial");
		expect(readThemeFile({ theme })).toBeNull();
		expect(readThemeFile("nope")).toBeNull();
	});
});

describe("sandboxed components", () => {
	it("escapes field values and blocks script links", () => {
		const html = '<a href="{{ link }}">{{ text }}</a><p>{{ missing: Fallback }}</p>';
		const out = fillTemplate(
			html,
			{ text: '<img src=x onerror="alert(1)">', link: "javascript:alert(1)" },
			[{ key: "link", type: "link" }],
		);
		expect(out).toBe(
			'<a href="">&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</a><p>Fallback</p>',
		);
	});

	it("allows only its own script unless the Owner turns scripts on", () => {
		const off = sandboxDocument({ html: "<script>alert(1)</script>", frameId: "f1" });
		const policy = /content="([^"]+)"/.exec(off)?.[1] ?? "";
		expect(policy).toMatch(/script-src &#39;nonce-[A-Za-z0-9]+&#39;/);
		expect(policy).not.toContain("script-src &#39;unsafe-inline");
		expect(policy).toContain("connect-src &#39;none&#39;");
		const on = sandboxDocument({ html: "", frameId: "f1", scripts: true });
		expect(on).toContain("script-src &#39;unsafe-inline&#39; https:");
	});

	it("hides a component after its hide_after date", () => {
		expect(hiddenByDate({ hide_after: "2020-01-01" })).toBe(true);
		expect(hiddenByDate({ hide_after: "2999-01-01" })).toBe(false);
		expect(hiddenByDate({})).toBe(false);
	});
});

describe("appearance, pages, components and team", () => {
	let owner: string;
	let courseA: string;
	let courseB: string;

	beforeAll(async () => {
		owner = await signIn("m5-owner@academy.test");
		await db
			.update(users)
			.set({ role: "owner" })
			.where(eq(users.email, "m5-owner@academy.test"));
		await db.delete(languages);
		await db.insert(languages).values([
			{ code: "en", enabled: true, isDefault: true, position: 0 },
			{ code: "es", enabled: true, isDefault: false, position: 1 },
		]);
		const rows = await db
			.insert(courses)
			.values([
				{ slug: "m5-a", visibility: "public", originalLocale: "en" },
				{ slug: "m5-b", visibility: "public", originalLocale: "en" },
			])
			.returning();
		[courseA, courseB] = rows.map((r) => r.id);
		await db.insert(courseTranslations).values([
			{ courseId: courseA, locale: "en", title: "Course A" },
			{ courseId: courseB, locale: "en", title: "Course B" },
		]);
	});

	it("publishes a rebrand: template, name, header and menu", async () => {
		const theme = applyTemplate(defaultTheme(), "editorial");
		theme.header.button = true;
		theme.header.buttonText = { en: "Book a demo", es: "Reserva una demo" };
		theme.header.buttonLink = "https://example.com/demo";
		const res = await call("/admin/appearance", {
			method: "PUT",
			cookie: owner,
			body: { theme, name: "Fernway Academy" },
		});
		expect(res.status).toBe(200);
		const live = await loadTheme(env, db);
		expect(live.template).toBe("editorial");
		expect(live.header.buttonText.es).toBe("Reserva una demo");
		const academy = await env.DB.prepare(
			"SELECT value FROM settings WHERE key = 'academy'",
		).first<{ value: string }>();
		expect(JSON.parse(academy!.value).name).toBe("Fernway Academy");

		const switched = await call("/admin/appearance/template", {
			cookie: owner,
			body: { template: "studio" },
		});
		expect(switched.status).toBe(200);
		const after = await loadTheme(env, db);
		expect(after.template).toBe("studio");
		expect(after.header.buttonText.en).toBe("Book a demo");

		const exported = await call("/admin/appearance/export", { cookie: owner });
		const file = await exported.json();
		await call("/admin/appearance/template", { cookie: owner, body: { template: "classic" } });
		const imported = await call("/admin/appearance/import", { cookie: owner, body: file });
		expect(imported.status).toBe(200);
		expect((await loadTheme(env, db)).template).toBe("studio");
		expect(
			(await call("/admin/appearance/import", { cookie: owner, body: { a: 1 } })).status,
		).toBe(422);
	});

	it("builds a page in two languages and publishes it", async () => {
		const created = await call("/admin/pages", {
			cookie: owner,
			body: { name: "Webinar", slug: "webinar", starter: "blank" },
		});
		expect(created.status).toBe(200);
		const { id } = await json<{ id: string }>(created);

		const hero = newSection("hero", {
			text: { heading: "Live webinar", text: "One afternoon.", buttonText: "Save my seat" },
		});
		hero.text.es = { heading: "Webinar en vivo" };
		hero.data.buttonLink = "javascript:alert(1)";
		const html = newSection("html", { text: { html: "<b>hi</b>" } });
		const doc: PageDoc = {
			title: { en: "Webinar", es: "Webinar en vivo" },
			description: {},
			sections: [hero, html, { ...newSection("faq"), type: "nope" } as never],
		};
		const saved = await call(`/admin/pages/${id}`, {
			method: "PUT",
			cookie: owner,
			body: { doc },
		});
		expect(saved.status).toBe(200);
		const savedDoc = (await json<{ doc: PageDoc }>(saved)).doc;
		expect(savedDoc.sections.map((s) => s.type)).toEqual(["hero", "html"]);
		expect(savedDoc.sections[0].data.buttonLink).toBe("");

		// Not live until published.
		expect(await publishedPage(env, db, "webinar", "es")).toBeNull();
		expect((await call(`/admin/pages/${id}/publish`, { cookie: owner, body: {} })).status).toBe(
			200,
		);

		const es = await publishedPage(env, db, "webinar", "es");
		expect(es?.title).toBe("Webinar en vivo");
		expect(es?.sections[0].values).toMatchObject({
			heading: "Webinar en vivo",
			text: "One afternoon.",
		});
		expect(es?.sections[0].fallback).toBe(true);
		const en = await publishedPage(env, db, "webinar", "en");
		expect(en?.sections[0].values.heading).toBe("Live webinar");
		expect(en?.sections[1].code?.html).toBe("<b>hi</b>");

		// Drafts don't change the live page until the next publish.
		hero.text.es = { heading: "Cambio sin publicar" };
		await call(`/admin/pages/${id}`, {
			method: "PUT",
			cookie: owner,
			body: { doc: { ...doc, sections: [hero, html] } },
		});
		expect((await publishedPage(env, db, "webinar", "es"))?.sections[0].values.heading).toBe(
			"Webinar en vivo",
		);

		// Addresses are unique, across pages and share links.
		expect(
			(
				await call("/admin/pages", {
					cookie: owner,
					body: { name: "x", slug: "webinar", starter: "blank" },
				})
			).status,
		).toBe(409);
		expect(
			(
				await call("/admin/pages", {
					cookie: owner,
					body: { name: "x", slug: "verify", starter: "blank" },
				})
			).status,
		).toBe(409);
		expect(
			(
				await call("/admin/share-links", {
					cookie: owner,
					body: { name: "Webinar", slug: "webinar" },
				})
			).status,
		).toBe(409);

		// Scheduled pages stay hidden until their time.
		await call(`/admin/pages/${id}/publish`, {
			cookie: owner,
			body: { publishAt: new Date(Date.now() + 86_400_000).toISOString() },
		});
		expect(await publishedPage(env, db, "webinar", "en")).toBeNull();
		await call(`/admin/pages/${id}/publish`, { cookie: owner, body: {} });
		expect(await publishedPage(env, db, "webinar", "en")).not.toBeNull();
		expect(
			(await call(`/admin/pages/${id}/unpublish`, { cookie: owner, body: {} })).status,
		).toBe(200);
		expect(await publishedPage(env, db, "webinar", "en")).toBeNull();
	});

	const newPage = async (name: string, slug: string, starter = "blank") =>
		(
			await json<{ id: string }>(
				await call("/admin/pages", { cookie: owner, body: { name, slug, starter } }),
			)
		).id;
	const save = (id: string, body: object) =>
		call(`/admin/pages/${id}`, {
			method: "PUT",
			cookie: owner,
			body: { doc: { title: {}, description: {}, sections: [] }, ...body },
		});
	const publish = (id: string) => call(`/admin/pages/${id}/publish`, { cookie: owner, body: {} });
	const menuHrefs = async () => (await loadTheme(env, db)).menu.map((m) => m.href);

	it("moves a live page at the next publish, with its menu links, and clears old copies", async () => {
		const id = await newPage("Tour", "tour");
		await publish(id);
		const theme = await loadTheme(env, db);
		const { id: ownerId } = (await db
			.select()
			.from(users)
			.where(eq(users.role, "owner"))
			.get())!;
		await publishTheme(
			env,
			db,
			{
				...theme,
				menu: [
					{ id: "a", label: { en: "Tour" }, href: "/tour#faq" },
					{ id: "b", label: { en: "Courses" }, href: "/courses" },
				],
			},
			ownerId,
		);
		// Learners read it, so every language has a cached copy.
		for (const l of ["en", "es"])
			expect(await publishedPage(env, db, "tour", l)).not.toBeNull();

		const saved = await json<{ slug: string }>(await save(id, { slug: "product-tour" }));
		expect(saved.slug).toBe("tour");
		expect(await publishedPage(env, db, "product-tour", "en")).toBeNull();
		expect(await publishedPage(env, db, "tour", "en")).not.toBeNull();
		// A save without an address keeps the one that's waiting.
		await save(id, {});

		expect(await json(await publish(id))).toMatchObject({ slug: "product-tour", menuLinks: 1 });
		expect(await publishedPage(env, db, "product-tour", "es")).not.toBeNull();
		for (const l of ["en", "es"]) expect(await publishedPage(env, db, "tour", l)).toBeNull();
		expect(await movedTo(db, "tour")).toBe("product-tour");
		expect(await menuHrefs()).toEqual(["/product-tour#faq", "/courses"]);

		// Moving back leaves no loop.
		await save(id, { slug: "tour" });
		await publish(id);
		expect(await movedTo(db, "tour")).toBeNull();
		expect(await movedTo(db, "product-tour")).toBe("tour");

		// A deleted page is gone at every address it had, and so are its menu links if asked.
		await publishedPage(env, db, "tour", "es");
		const gone = await call(`/admin/pages/${id}?links=remove`, {
			method: "DELETE",
			cookie: owner,
		});
		expect(gone.status).toBe(200);
		for (const l of ["en", "es"]) expect(await publishedPage(env, db, "tour", l)).toBeNull();
		expect(await movedTo(db, "product-tour")).toBeNull();
		expect(await menuHrefs()).toEqual(["/courses"]);
	});

	it("doesn't publish at an address someone took meanwhile", async () => {
		const id = await newPage("Event", "event");
		await publish(id);
		await save(id, { slug: "launch" });
		await newPage("Launch", "launch");
		expect((await publish(id)).status).toBe(409);
		expect(await publishedPage(env, db, "event", "en")).not.toBeNull();
	});

	it("keeps two-letter and share link addresses off pages", async () => {
		const taken = await call("/admin/pages", {
			cookie: owner,
			body: { name: "French", slug: "fr", starter: "blank" },
		});
		expect(taken.status).toBe(409);
		const link = (slug: string) =>
			call("/admin/share-links", { cookie: owner, body: { name: slug, slug } });
		expect((await link("unsubscribe")).status).toBe(422);
		const id = await newPage("Offer", "offer");
		expect((await link("offer-copy")).status).toBe(200);
		const copy = await json<{ id: string }>(
			await call(`/admin/pages/${id}/duplicate`, { cookie: owner, body: {} }),
		);
		const row = await db.select().from(pages).where(eq(pages.id, copy.id)).get();
		expect(row?.slug).toBe("offer-copy-2");
	});

	it("finds what a page still lacks", () => {
		const found = starterDoc("landing", "Webinar").sections.map((x) => [
			x.type,
			sectionProblems(x),
		]);
		expect(found).toEqual([
			["hero", ["placeholder", "button"]],
			["video", ["video"]],
			["text", ["placeholder"]],
			["faq", []],
			["cta", []],
		]);
		const buttons = newSection("buttons", { text: { buttons: [{ text: "Go", link: "" }] } });
		expect(sectionProblems(buttons)).toEqual(["button"]);
		expect(sectionProblems({ ...buttons, hidden: true })).toEqual([]);

		const empty = [
			"text",
			"buttons",
			"columns",
			"quote",
			"hero",
			"faq",
			"stats",
			"cta",
			"html",
		];
		for (const type of empty) {
			expect(sectionProblems(newSection(type)), type).toEqual(["empty"]);
			expect(nothingToShow(type, {}), type).toBe(true);
		}
		// These draw something of their own.
		for (const type of ["courses", "paths", "tutor", "cert"])
			expect(sectionProblems(newSection(type)), type).toEqual([]);
		const rows = newSection("stats", { text: { items: [{ value: "", label: " " }] } });
		expect(sectionProblems(rows)).toEqual(["empty"]);
		expect(nothingToShow("quote", { author: "Someone" })).toBe(true);
		expect(nothingToShow("cta", { text: "Only a line" })).toBe(false);
	});

	it("asks for a code component's required fields", () => {
		const field = { label: "Title", type: "text", perLanguage: true, required: true } as const;
		const components = {
			c1: {
				id: "c1",
				kind: "code" as const,
				name: "Box",
				html: "",
				css: "",
				fields: [{ key: "title", ...field }],
				section: null,
			},
		};
		const section = { ...newSection("component"), componentId: "c1" };
		const problems = (s: typeof section) =>
			docProblems({ title: {}, description: {}, sections: [s] }, components).map(
				(p) => p.problem,
			);
		expect(problems(section)).toEqual(["empty"]);
		expect(problems({ ...section, text: { en: { title: "Hi" } } })).toEqual([]);
	});

	it("matches only links that open the page", () => {
		expect(linkedPage("/es/tour?x=1")).toBe("tour");
		expect(linkedPage("/courses/tour")).toBeNull();
		expect(linkedPage("https://example.com/tour")).toBeNull();
		const theme = defaultTheme("classic");
		theme.header = { ...theme.header, button: true, buttonLink: "/tour" };
		expect(relinkPages(theme, ["tour"], null).header).toMatchObject({
			button: false,
			buttonLink: "",
		});
		expect(relinkPages(theme, ["other"], null)).toEqual(theme);
	});

	it("updates every page that uses a component", async () => {
		const created = await call("/admin/components", {
			cookie: owner,
			body: { kind: "code", name: "Banner" },
		});
		const { id: compId } = await json<{ id: string }>(created);
		await call(`/admin/components/${compId}`, {
			method: "PUT",
			cookie: owner,
			body: {
				html: '<p class="t">{{ text }}</p>',
				css: ".t{color:red}",
				fields: [
					{ key: "text", label: "Text", type: "text", perLanguage: true, required: true },
				],
			},
		});
		const page = await json<{ id: string }>(
			await call("/admin/pages", {
				cookie: owner,
				body: { name: "Promo", slug: "promo", starter: "blank" },
			}),
		);
		const section = {
			...newSection("component", { text: { text: "Next session <soon>" } }),
			componentId: compId,
		};
		section.text.es = { text: "Próxima sesión" };
		await call(`/admin/pages/${page.id}`, {
			method: "PUT",
			cookie: owner,
			body: { doc: { title: { en: "Promo" }, description: {}, sections: [section] } },
		});
		await call(`/admin/pages/${page.id}/publish`, { cookie: owner, body: {} });
		expect((await publishedPage(env, db, "promo", "es"))?.sections[0].code?.html).toBe(
			'<p class="t">Próxima sesión</p>',
		);
		expect((await publishedPage(env, db, "promo", "en"))?.sections[0].code?.html).toBe(
			'<p class="t">Next session &lt;soon&gt;</p>',
		);

		const updated = await call(`/admin/components/${compId}`, {
			method: "PUT",
			cookie: owner,
			body: { html: '<h2 class="t">{{ text }}</h2>' },
		});
		expect((await json(updated)).pagesUpdated).toBe(1);
		expect((await publishedPage(env, db, "promo", "es"))?.sections[0].code?.html).toBe(
			'<h2 class="t">Próxima sesión</h2>',
		);
		expect(
			(await call(`/admin/components/${compId}`, { method: "DELETE", cookie: owner })).status,
		).toBe(409);

		// A section saved as a component is shared: one change shows on every page.
		const saved = await call("/admin/components", {
			cookie: owner,
			body: {
				kind: "section",
				name: "Join us",
				section: newSection("cta", { text: { heading: "Join us" } }),
			},
		});
		const { id: sectionComp } = await json<{ id: string }>(saved);
		const shared = { ...newSection("component"), componentId: sectionComp };
		await call(`/admin/pages/${page.id}`, {
			method: "PUT",
			cookie: owner,
			body: { doc: { title: { en: "Promo" }, description: {}, sections: [shared] } },
		});
		await call(`/admin/pages/${page.id}/publish`, { cookie: owner, body: {} });
		expect((await publishedPage(env, db, "promo", "en"))?.sections[0]).toMatchObject({
			type: "cta",
			values: { heading: "Join us" },
		});
		await call(`/admin/components/${sectionComp}`, {
			method: "PUT",
			cookie: owner,
			body: { section: newSection("cta", { text: { heading: "Join us live" } }) },
		});
		expect((await publishedPage(env, db, "promo", "en"))?.sections[0].values.heading).toBe(
			"Join us live",
		);
	});

	it("describes the role and invitation in the simulated text and HTML email", async () => {
		const actor = await db.select().from(users).where(eq(users.role, "owner")).get();
		const messages: { text: string; html: string }[] = [];
		const mail = {
			...env,
			EMAIL: {
				send: async (message: { text: string; html: string }) => {
					messages.push(message);
				},
			} as unknown as SendEmail,
		};
		for (const role of ["editor", "admin", "viewer"] as const) {
			await inviteMembers(mail, db, {
				actor: actor!,
				origin: "http://academy.test",
				emails: [`copy-${role}@academy.test`],
				role,
				courseAccess: null,
			});
		}
		expect(messages).toHaveLength(3);
		for (const [i, label] of ["an Editor", "an Admin", "a Viewer"].entries()) {
			expect(messages[i].text).toContain(`as ${label}.`);
			expect(messages[i].html).toContain(`as ${label}.`);
			expect(messages[i].text).toContain(
				"Open invitation: http://academy.test/sign-in?invite=",
			);
		}
	});

	it("accepts only the current invite for the signed-in account and keeps the course scope", async () => {
		const email = "active-session@academy.test";
		const cookie = await signIn(email);
		const other = await signIn("other-session@academy.test");
		const issue = async () => {
			const res = await call("/admin/team/invite", {
				cookie: owner,
				body: { emails: email, role: "editor", courseAccess: [courseA] },
			});
			expect(res.status).toBe(200);
			const row = await db
				.select()
				.from(teamInvites)
				.where(eq(teamInvites.email, email))
				.get();
			return row!.id;
		};
		const accept = async (inviteId: string, session?: string) =>
			(await call("/auth/accept-invite", { cookie: session, body: { inviteId } })).status;
		const stale = await issue();
		const valid = await issue();
		expect(await accept(valid)).toBe(401);
		expect(await accept(valid, owner)).toBe(409);
		expect(await accept(valid, other)).toBe(409);
		expect(await accept(stale, cookie)).toBe(409);
		expect((await json(await call("/me", { cookie }))).user.role).toBeNull();
		expect((await json(await call("/me", { cookie: owner }))).user.role).toBe("owner");
		expect(await accept(valid, cookie)).toBe(200);
		expect((await json(await call("/me", { cookie }))).user).toMatchObject({
			role: "editor",
			courseAccess: [courseA],
		});
		expect(await accept(valid, cookie)).toBe(409);
		expect(
			(await db.select().from(teamInvites).where(eq(teamInvites.id, valid)).get())
				?.acceptedAt,
		).toBeTruthy();
	});

	it("leaves a signed-in learner unchanged if the invitation expired or was cancelled", async () => {
		const email = "expired-session@academy.test";
		const cookie = await signIn(email);
		const [expired, cancelled] = await db
			.insert(teamInvites)
			.values([
				{ email, role: "admin" as const, createdAt: new Date(Date.now() - 8 * 86400000) },
				{ email, role: "support" as const },
			])
			.returning();
		await db.delete(teamInvites).where(eq(teamInvites.id, cancelled.id));
		for (const inviteId of [expired.id, cancelled.id]) {
			expect((await call("/auth/accept-invite", { cookie, body: { inviteId } })).status).toBe(
				409,
			);
		}
		expect((await json(await call("/me", { cookie }))).user.role).toBeNull();
	});

	it("invites a teammate with a role limited to some courses", async () => {
		const invited = await call("/admin/team/invite", {
			cookie: owner,
			body: { emails: "Editor@Academy.test, bad", role: "editor", courseAccess: [courseA] },
		});
		expect(invited.status).toBe(400);
		const ok = await call("/admin/team/invite", {
			cookie: owner,
			body: { emails: "editor@academy.test", role: "editor", courseAccess: [courseA] },
		});
		expect(await json(ok)).toMatchObject({ invited: ["editor@academy.test"] });
		expect(
			(
				await call("/admin/team/invite", {
					cookie: owner,
					body: { emails: "x@academy.test", role: "owner" },
				})
			).status,
		).toBe(400);

		// Signing in with the invited email gives the role.
		const editor = await signIn("editor@academy.test");
		const me = await db
			.select()
			.from(users)
			.where(eq(users.email, "editor@academy.test"))
			.get();
		expect(me).toMatchObject({ role: "editor", courseAccess: [courseA] });
		const invite = await db
			.select()
			.from(teamInvites)
			.where(eq(teamInvites.email, "editor@academy.test"))
			.get();
		expect(invite?.acceptedAt).toBeTruthy();

		// Their course, yes; another course, no; new courses need all courses.
		expect(
			(
				await call(`/admin/courses/${courseA}`, {
					method: "PATCH",
					cookie: editor,
					body: { label: "New" },
				})
			).status,
		).toBe(200);
		expect(
			(
				await call(`/admin/courses/${courseB}`, {
					method: "PATCH",
					cookie: editor,
					body: { label: "New" },
				})
			).status,
		).toBe(403);
		expect(
			(await call("/admin/courses", { cookie: editor, body: { title: "Mine" } })).status,
		).toBe(403);
		// Editors build pages but can't write code or change the theme or the team.
		expect(
			(await call("/admin/components", { cookie: editor, body: { kind: "code", name: "x" } }))
				.status,
		).toBe(403);
		expect(
			(
				await call("/admin/appearance/template", {
					cookie: editor,
					body: { template: "classic" },
				})
			).status,
		).toBe(403);
		expect(
			(
				await call("/admin/team/invite", {
					cookie: editor,
					body: { emails: "y@academy.test", role: "viewer" },
				})
			).status,
		).toBe(403);

		// All courses, then removed from the team.
		await call(`/admin/team/members/${me!.id}`, {
			method: "PATCH",
			cookie: owner,
			body: { courseAccess: null },
		});
		expect(
			(
				await call(`/admin/courses/${courseB}`, {
					method: "PATCH",
					cookie: editor,
					body: { label: "Ok" },
				})
			).status,
		).toBe(200);
		expect(
			(await call(`/admin/team/members/${me!.id}`, { method: "DELETE", cookie: owner }))
				.status,
		).toBe(200);
		expect(
			(
				await call(`/admin/courses/${courseB}`, {
					method: "PATCH",
					cookie: editor,
					body: { label: "No" },
				})
			).status,
		).toBe(403);
	});

	it("protects the Owner and lets ownership move", async () => {
		await call("/admin/team/invite", {
			cookie: owner,
			body: { emails: "admin2@academy.test", role: "admin" },
		});
		const admin = await signIn("admin2@academy.test");
		const ownerRow = await db
			.select()
			.from(users)
			.where(eq(users.email, "m5-owner@academy.test"))
			.get();
		const adminRow = await db
			.select()
			.from(users)
			.where(eq(users.email, "admin2@academy.test"))
			.get();
		expect(adminRow?.role).toBe("admin");
		expect(
			(
				await call(`/admin/team/members/${ownerRow!.id}`, {
					method: "PATCH",
					cookie: admin,
					body: { role: "viewer" },
				})
			).status,
		).toBe(403);
		expect(
			(await call(`/admin/team/members/${ownerRow!.id}`, { method: "DELETE", cookie: admin }))
				.status,
		).toBe(403);
		expect(
			(await call(`/admin/team/members/${adminRow!.id}/owner`, { cookie: admin, body: {} }))
				.status,
		).toBe(403);
		expect(
			(await call(`/admin/team/members/${adminRow!.id}/owner`, { cookie: owner, body: {} }))
				.status,
		).toBe(200);
		expect((await db.select().from(users).where(eq(users.id, adminRow!.id)).get())?.role).toBe(
			"owner",
		);
		expect((await db.select().from(users).where(eq(users.id, ownerRow!.id)).get())?.role).toBe(
			"admin",
		);
	});

	it("doesn't give a role from an expired invite", async () => {
		await call("/admin/team/invite", {
			cookie: owner,
			body: { emails: "late@academy.test", role: "viewer" },
		});
		await db
			.update(teamInvites)
			.set({ createdAt: new Date(Date.now() - 8 * 86_400_000) })
			.where(eq(teamInvites.email, "late@academy.test"));
		await signIn("late@academy.test");
		expect(
			(await db.select().from(users).where(eq(users.email, "late@academy.test")).get())?.role,
		).toBeNull();
	});

	it("keeps built-in page blocks", async () => {
		const res = await call("/admin/pages/builtin", { cookie: owner, body: { slug: "@home" } });
		const { id } = await json<{ id: string }>(res);
		const row = await db.select().from(pages).where(eq(pages.id, id)).get();
		const doc = row!.draft as PageDoc;
		expect(doc.sections.map((s) => s.type)).toEqual([
			"home.hero",
			"home.paths",
			"home.courses",
			"home.cta",
		]);
		// Removing them in the builder only hides nothing: they come back.
		const saved = await call(`/admin/pages/${id}`, {
			method: "PUT",
			cookie: owner,
			body: { doc: { ...doc, sections: [newSection("text", { text: { heading: "Hi" } })] } },
		});
		const types = (await json<{ doc: PageDoc }>(saved)).doc.sections.map((s) => s.type);
		expect(types).toEqual(["text", "home.hero", "home.paths", "home.courses", "home.cta"]);
		expect((await call(`/admin/pages/${id}`, { method: "DELETE", cookie: owner })).status).toBe(
			409,
		);

		// Hiding a home section in the Appearance editor doesn't publish the builder's draft.
		const paths = doc.sections.find((x) => x.type === "home.paths")!;
		await call("/admin/appearance", {
			method: "PUT",
			cookie: owner,
			body: {
				theme: defaultTheme(),
				home: {
					sections: doc.sections.map((x) => ({
						id: x.id,
						hidden: x.id === paths.id || x.type === "home.cta",
					})),
				},
			},
		});
		const after = await db.select().from(pages).where(eq(pages.id, id)).get();
		const live = (after!.published as PageDoc).sections;
		expect(live.map((x) => x.type)).not.toContain("text");
		expect(live.find((x) => x.id === paths.id)?.hidden).toBe(true);
		const draftNow = (after!.draft as PageDoc).sections;
		expect(draftNow.map((x) => x.type)).toContain("text");
		expect(draftNow.find((x) => x.id === paths.id)?.hidden).toBe(true);
		expect((await publishedPage(env, db, "@home", "en"))?.sections.map((x) => x.type)).toEqual([
			"home.hero",
			"home.courses",
		]);
	});
});

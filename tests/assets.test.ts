import { env, exports } from "cloudflare:workers";
import staticFont from "@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2?inline";
import variableFont from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?inline";
import { desc, eq, inArray } from "drizzle-orm";
import { RouterContextProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loader as assetsPage } from "../app/routes/admin/settings/assets";
import {
	assets,
	auditLog,
	components,
	courses,
	courseTranslations,
	emailTemplates,
	languages,
	lessons,
	lessonTranslations,
	pages,
} from "../db/schema";
import { appContext } from "../server/context";
import { getDb } from "../server/db";
import {
	addressesOf,
	assetUrl,
	detectType,
	EMAIL_IMAGE_TYPES,
	isVariableFont,
	updateAddresses,
} from "../server/lib/asset-model";
import { validImage } from "../server/lib/email-model";
import { frameVars, normalizeTheme, themeCss } from "../server/lib/theme";
import { deleteAsset, replaceAsset } from "../server/services/assets";
import { publishedPage } from "../server/services/pages";
import { getSiteInfo } from "../server/services/site";
import { readTheme } from "../server/services/theme";
import { countWaits } from "./d1-waits";
import { call, json, ORIGIN } from "./helpers";
import { member, newKey, request } from "./key-helpers";

const db = getDb(env.DB);
const bytesOf = (data: string) =>
	Uint8Array.from(atob(data.slice(data.indexOf(",") + 1)), (ch) => ch.charCodeAt(0));
const encode = (text: string) => new TextEncoder().encode(text);

const PNG = bytesOf(
	"data:,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
);
const GIF = bytesOf("data:,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==");
const PDF = encode("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.domain)</script></svg>';
const VARIABLE = bytesOf(variableFont);
const STATIC = bytesOf(staticFont);

let owner = "";
let ownerId = "";
let editor = "";
let writeKey = "";

/** Sends a file the way the admin's forms do. */
async function send(
	path: string,
	file: Uint8Array | string,
	name: string,
	opts: { cookie?: string; method?: string; kinds?: string; types?: string; type?: string } = {},
) {
	const form = new FormData();
	form.set("file", new File([file as BlobPart], name, { type: opts.type ?? "" }));
	if (opts.kinds) form.set("kinds", opts.kinds);
	if (opts.types) form.set("types", opts.types);
	const res = await exports.default.fetch(
		new Request(`${ORIGIN}/api/admin${path}`, {
			method: opts.method ?? "POST",
			headers: { cookie: opts.cookie ?? owner, origin: ORIGIN },
			body: form,
		}),
	);
	return { status: res.status, body: (await res.json()) as Record<string, any> };
}

const upload = async (file: Uint8Array | string, name: string) => {
	const res = await send("/assets", file, name);
	expect(res.status).toBe(200);
	return res.body.asset;
};
const replace = (id: string, file: Uint8Array | string, name = "new") =>
	send(`/assets/${id}/file`, file, name, { method: "PUT" });
const open = (url: string, headers: Record<string, string> = {}) =>
	exports.default.fetch(new Request(`${ORIGIN}${url}`, { headers }));
const list = async () =>
	(await json(await call("/admin/assets", { cookie: owner }))).assets as Record<string, any>[];
const find = async (id: string) => (await list()).find((a) => a.id === id)!;

async function publish(slug: string, sections: unknown[]) {
	const made = await request(writeKey, "/v1/pages", { body: { name: slug, slug, sections } });
	expect(made.body, made.text).toMatchObject({ ok: true });
	const id = made.body.data.id as string;
	const res = await request(writeKey, `/v1/pages/${id}/publish`, {
		body: { publishAnyway: true },
	});
	expect(res.status).toBe(200);
	return id;
}
/** An email's template with only these blocks. */
const emailWith = (blocks: unknown[]) =>
	({ subject: { en: "Hello" }, preheader: {}, blocks }) as never;
const WEBP = encode("RIFF0000WEBPVP8 ");
const live = async (slug: string, locale = "en") =>
	(await publishedPage(env as never, db, slug, locale))!.sections;

beforeAll(async () => {
	const who = await member("owner", "assets-owner@academy.test");
	owner = who.cookie;
	ownerId = who.id;
	editor = (await member("editor", "assets-editor@academy.test")).cookie;
	writeKey = (await newKey(owner, "write")).token;
	await db
		.insert(languages)
		.values({ code: "es", enabled: true, position: 1 })
		.onConflictDoUpdate({ target: languages.code, set: { enabled: true } });
});
afterEach(() => vi.restoreAllMocks());

describe("what a file is", () => {
	it("goes by the content, not by the name or the type it was sent with", async () => {
		expect(detectType(PNG)).toBe("image/png");
		expect(detectType(GIF)).toBe("image/gif");
		expect(detectType(PDF)).toBe("application/pdf");
		expect(detectType(VARIABLE)).toBe("font/woff2");
		expect(detectType(encode(SVG))).toBe("image/svg+xml");
		expect(
			detectType(
				encode(`\uFEFF<?xml version="1.0"?>\n<!-- a <b> -->\n<!DOCTYPE svg>\n${SVG}`),
			),
		).toBe("image/svg+xml");
		for (const other of ["<html><svg></svg></html>", "<!-- <svg>", "hello", "", "<svgx>"])
			expect(detectType(encode(other))).toBeNull();

		const page = await send("/assets", "<html><script>1</script></html>", "logo.png", {
			type: "image/png",
		});
		expect([page.status, page.body.error]).toEqual([422, "unsupported_type"]);
		const named = await send("/assets", PNG, "photo.svg", { type: "image/svg+xml" });
		expect(named.body.asset).toMatchObject({ type: "image/png", kind: "image", name: "photo" });
		expect(named.body.asset.url).toMatch(/\/photo\.png\?v=\w+$/);
	});

	it("knows a font with every weight from one with a single weight", () => {
		expect(isVariableFont(VARIABLE)).toBe(true);
		expect(isVariableFont(STATIC)).toBe(false);
		expect(isVariableFont(VARIABLE.slice(0, 50))).toBe(false);
	});

	it("keeps to the size limits and to the kind the field takes", async () => {
		const big = new Uint8Array(4 * 1024 * 1024 + 1);
		big.set(PNG);
		const image = await send("/assets", big, "big.png");
		expect([image.status, image.body.error]).toEqual([422, "file_too_large"]);
		expect(image.body.maxBytes).toBe(4 * 1024 * 1024);
		big.set(PDF);
		expect((await send("/assets", big, "big.pdf")).status).toBe(200);
		const wrong = await send("/assets", PDF, "a.pdf", { kinds: "image" });
		expect(wrong.body.error).toBe("unsupported_type");
		expect((await send("/assets", "", "empty.png")).body.error).toBe("file_required");
	});
});

describe("who may use the library", () => {
	it("takes the team that edits pages, and no one else", async () => {
		expect((await send("/assets", PNG, "by-editor.png", { cookie: editor })).status).toBe(200);
		const asset = await upload(PNG, "private.png");
		for (const role of ["support", "viewer"] as const) {
			const { cookie } = await member(role, `assets-${role}@academy.test`);
			const tries = await Promise.all([
				call("/admin/assets", { cookie }),
				call(`/admin/assets/${asset.id}`, { cookie, method: "PATCH", body: { name: "x" } }),
				call(`/admin/assets/${asset.id}`, { cookie, method: "DELETE" }),
			]);
			expect(tries.map((r) => r.status)).toEqual([403, 403, 403]);
			expect((await send("/assets", PNG, "a.png", { cookie })).status).toBe(403);
			const change = await send(`/assets/${asset.id}/file`, PNG, "a.png", {
				cookie,
				method: "PUT",
			});
			expect(change.status).toBe(403);
		}
		expect((await call("/admin/assets")).status).toBe(401);
		expect((await find(asset.id)).name).toBe("private");
	});
});

describe("replacing a file as an Editor", () => {
	it("works on pages, but can't change an email, the fonts or code through it", async () => {
		const image = await upload(PNG, "shared.png");
		const as = (cookie: string, id: string, bytes: Uint8Array) =>
			send(`/assets/${id}/file`, bytes, "new", { cookie, method: "PUT" });
		await publish("editors", [{ type: "image", data: { image: image.url } }]);
		expect((await as(editor, image.id, GIF)).status).toBe(200);

		const { url } = await find(image.id);
		await db.insert(emailTemplates).values({
			kind: "code",
			doc: emailWith([{ id: "a", type: "image", data: { src: url } }]),
		});
		const inEmail = await as(editor, image.id, PNG);
		expect([inEmail.status, inEmail.body.error]).toEqual([403, "not_allowed_there"]);
		expect(inEmail.body.uses.map((u: any) => u.kind)).toEqual(["email"]);
		expect((await find(image.id)).url).toBe(url);
		expect((await as(owner, image.id, PNG)).status).toBe(200);
		await db.delete(emailTemplates).where(eq(emailTemplates.kind, "code"));

		const font = await upload(STATIC, "Site font.woff2");
		const theme = await readTheme(db);
		await call("/admin/appearance", {
			cookie: owner,
			method: "PUT",
			body: { theme: { ...theme, fonts: { heading: { url: font.url }, body: null } } },
		});
		expect((await as(editor, font.id, VARIABLE)).status).toBe(403);
		await call("/admin/appearance", { cookie: owner, method: "PUT", body: { theme } });
		expect((await as(editor, font.id, VARIABLE)).status).toBe(200);

		const code = await upload(PNG, "in-code.png");
		await request(writeKey, "/v1/components", {
			body: { name: "Code", kind: "code", html: `<img src="${code.url}">`, fields: [] },
		});
		expect((await as(editor, code.id, GIF)).status).toBe(403);
	});

	it("can't change custom HTML through it, in a page, its draft or a saved section", async () => {
		const as = (cookie: string, id: string) =>
			send(`/assets/${id}/file`, GIF, "new", { cookie, method: "PUT" });
		const html = (url: string) => ({
			type: "html",
			text: { en: { html: `<img src="${url}">` } },
		});
		const shown = await upload(PNG, "live.png");
		// The image section comes first, so it isn't only the first use that counts.
		await publish("editors-html", [
			{ type: "image", data: { image: shown.url } },
			html(shown.url),
		]);
		const draft = await upload(PNG, "draft.png");
		const pageId = await publish("editors-draft", [
			{ type: "image", data: { image: draft.url } },
		]);
		const changed = await request(writeKey, `/v1/pages/${pageId}`, {
			method: "PATCH",
			body: { sections: [html(draft.url)] },
		});
		expect(changed.status, changed.text).toBe(200);
		const saved = await upload(PNG, "saved.png");
		const component = await request(writeKey, "/v1/components", {
			body: { name: "Saved HTML", kind: "section", section: html(saved.url) },
		});
		expect(component.status, component.text).toBe(200);

		for (const { id, url } of [shown, draft, saved]) {
			const res = await as(editor, id);
			expect([res.status, res.body.error]).toEqual([403, "not_allowed_there"]);
			expect((await find(id)).url).toBe(url);
			expect((await as(owner, id)).status).toBe(200);
		}
	});

	it("keeps to the Editor's own courses", async () => {
		const image = await upload(PNG, "course.png");
		await db.insert(courses).values([
			{ id: "c-mine", slug: "c-mine", originalLocale: "en" },
			{ id: "c-other", slug: "c-other", originalLocale: "en" },
		]);
		await db.insert(courseTranslations).values({
			courseId: "c-mine",
			locale: "en",
			title: "Mine",
			description: `See ${ORIGIN}${image.url}`,
		});
		const { cookie } = await member("editor", "assets-limited@academy.test", ["c-mine"]);
		const change = () =>
			send(`/assets/${image.id}/file`, GIF, "new", { cookie, method: "PUT" });
		expect((await change()).status).toBe(200);

		const { url } = await find(image.id);
		await db.insert(lessons).values({ id: "l-other", courseId: "c-other", slug: "l-other" });
		await db.insert(lessonTranslations).values({
			lessonId: "l-other",
			locale: "en",
			title: "Theirs",
			description: `See ${ORIGIN}${url}`,
		});
		const refused = await change();
		expect([refused.status, refused.body.error]).toEqual([403, "not_allowed_there"]);
		expect(refused.body.uses.map((u: any) => u.id)).toEqual(["l-other"]);
		expect(
			(await send(`/assets/${image.id}/file`, GIF, "new", { cookie: editor, method: "PUT" }))
				.status,
		).toBe(200);
		await db.delete(courses).where(inArray(courses.id, ["c-mine", "c-other"]));
	});
});

describe("opening a file", () => {
	it("never lets an SVG run scripts, also when the browser keeps its copy", async () => {
		const { url } = await upload(SVG, "Our logo.svg");
		expect(url).toMatch(/^\/files\/assets\/[0-9a-f-]{36}\/our-logo\.svg\?v=\w{8}$/);
		const first = await open(url);
		expect(first.status).toBe(200);
		expect(first.headers.get("content-type")).toBe("image/svg+xml");
		const policy = first.headers.get("content-security-policy")!;
		expect(policy).toContain("default-src 'none'");
		expect(policy).toMatch(/(^|; )sandbox$/);
		expect(policy).not.toContain("allow-");
		expect(first.headers.get("x-content-type-options")).toBe("nosniff");
		expect(await first.text()).toBe(SVG);

		const again = await open(url, { "if-none-match": first.headers.get("etag")! });
		expect(again.status).toBe(304);
		expect(again.headers.get("content-security-policy")).toBe(policy);
		const part = await open(url, { range: "bytes=0-9" });
		expect(part.status).toBe(206);
		expect(part.headers.get("content-security-policy")).toBe(policy);
		await part.text();
	});

	it("does the same for SVG images from before the library", async () => {
		await env.FILES.put("pages/old-logo.svg", SVG, {
			httpMetadata: { contentType: "image/svg+xml" },
		});
		const res = await open("/files/pages/old-logo.svg");
		expect(res.headers.get("content-security-policy")).toMatch(/default-src 'none'.*sandbox$/);
		await res.text();
	});

	it("lets browsers keep the current version for good, and check any other", async () => {
		const { id, url } = await upload(PNG, "photo.png");
		const cache = async (u: string) => {
			const res = await open(u);
			await res.arrayBuffer();
			return res.headers.get("cache-control");
		};
		expect(await cache(url)).toContain("immutable");
		expect(await cache(url.split("?")[0])).toBe("public, max-age=300");
		const next = (await replace(id, GIF)).body.asset;
		expect(next.url).toMatch(/photo\.gif\?v=/);
		expect(await cache(next.url)).toContain("immutable");
		expect(await cache(url)).toBe("public, max-age=300");
		const old = await open(url);
		expect(old.headers.get("content-type")).toBe("image/gif");
		expect(new Uint8Array(await old.arrayBuffer())).toEqual(GIF);
	});

	it("lets a code component's sandbox load fonts, and finds only library files", async () => {
		const font = await open((await upload(STATIC, "Brand.woff2")).url);
		expect(font.headers.get("access-control-allow-origin")).toBe("*");
		await font.arrayBuffer();
		const pdf = await open((await upload(PDF, "Prices.pdf")).url);
		expect(pdf.headers.get("content-type")).toBe("application/pdf");
		expect(pdf.headers.get("access-control-allow-origin")).toBeNull();
		await pdf.arrayBuffer();
		for (const path of [
			`/files/assets/${crypto.randomUUID()}/a.png`,
			"/files/assets/nope/a.png",
			"/files/assets/..%2Fcertificates/a.png",
		])
			expect((await open(path)).status).toBe(404);
	});
});

describe("where files are used", () => {
	it("finds every place, and refuses to delete a file in use", async () => {
		const { id, url } = await upload(PNG, "everywhere.png");
		expect((await find(id)).uses).toEqual([]);
		const pageId = await publish("uses", [{ type: "image", data: { image: url } }]);
		const draft = await request(writeKey, "/v1/pages", {
			body: { name: "Draft", sections: [{ type: "image", data: { image: url } }] },
		});
		await db.insert(emailTemplates).values({
			kind: "code",
			doc: emailWith([{ id: "a", type: "image", data: { src: url } }]),
		});
		await db.insert(courses).values({ id: "c-assets", slug: "c-assets", originalLocale: "en" });
		await db.insert(courseTranslations).values([
			{ courseId: "c-assets", locale: "en", title: "Files", description: `See ${url}` },
			{ courseId: "c-assets", locale: "es", title: "Archivos", description: `Ver ${url}` },
		]);

		const { uses } = await find(id);
		expect(uses).toEqual([
			expect.objectContaining({ kind: "page", id: pageId, live: true }),
			expect.objectContaining({ kind: "page", id: draft.body.data.id, live: false }),
			expect.objectContaining({ kind: "email", to: "/admin/emails/code", live: true }),
			expect.objectContaining({ kind: "course", to: "/admin/courses/c-assets" }),
		]);
		const refused = await call(`/admin/assets/${id}`, { cookie: owner, method: "DELETE" });
		expect(refused.status).toBe(409);
		expect(await json(refused)).toMatchObject({ error: "in_use", uses });
		expect((await open(url)).status).toBe(200);

		// An email can't show a WebP or SVG.
		expect((await replace(id, WEBP)).body.error).toBe("not_for_email");
		expect((await replace(id, PDF)).body.error).toBe("wrong_kind");

		await db.delete(emailTemplates).where(eq(emailTemplates.kind, "code"));
		await db.delete(courses).where(eq(courses.id, "c-assets"));
		for (const p of [pageId, draft.body.data.id])
			expect((await request(writeKey, `/v1/pages/${p}`, { method: "DELETE" })).status).toBe(
				200,
			);
		const gone = await call(`/admin/assets/${id}`, { cookie: owner, method: "DELETE" });
		expect(gone.status).toBe(200);
		expect((await open(url)).status).toBe(404);
		expect(await env.FILES.head(`assets/${id}`)).toBeNull();
	});

	it("shows a replaced image on live pages, without publishing drafts", async () => {
		const { id, url } = await upload(PNG, "banner.png");
		const pageId = await publish("swap", [
			{ type: "image", data: { image: url } },
			{ type: "html", text: { en: { html: `<img src="${url}">` } } },
		]);
		// An edit that isn't published yet.
		const { draft } = (await db.select().from(pages).where(eq(pages.id, pageId)).get())!;
		const edited = { ...(draft as any), sections: (draft as any).sections.slice(0, 1) };
		await db.update(pages).set({ draft: edited }).where(eq(pages.id, pageId));

		const next = (await replace(id, GIF)).body.asset.url;
		expect(next).not.toBe(url);
		const sections = await live("swap");
		expect(sections).toHaveLength(2);
		expect(sections[0].values.image).toBe(next);
		expect(JSON.stringify(sections)).not.toContain(url);
		const after = (await db.select().from(pages).where(eq(pages.id, pageId)).get())!;
		expect(JSON.stringify(after.draft)).toContain(next);
		expect((after.draft as any).sections).toHaveLength(1);
		expect((await find(id)).uses).toHaveLength(1);
	});
});

describe("images from before the library", () => {
	it("are listed once, and can be replaced", async () => {
		// As in an academy that has just been updated.
		await db.delete(assets);
		await env.DB.prepare("DELETE FROM settings WHERE key = 'assets.importedAt'").run();
		const key = `pages/${crypto.randomUUID()}.png`;
		await env.FILES.put(key, PNG, {
			httpMetadata: {
				contentType: "image/png",
				cacheControl: "public, max-age=31536000, immutable",
			},
		});
		await env.FILES.put("pages/notes.txt", "x", {
			httpMetadata: { contentType: "text/plain" },
		});
		await publish("old", [{ type: "image", data: { image: `/files/${key}` } }]);

		const both = await Promise.all([list(), list()]);
		const old = both[0].filter((a) => a.url === `/files/${key}`);
		expect(old).toHaveLength(1);
		expect(old[0]).toMatchObject({ kind: "image", bytes: PNG.length, uploadedBy: null });
		expect(old[0].uses).toEqual([expect.objectContaining({ kind: "page", live: true })]);
		expect(await db.$count(assets, eq(assets.key, key))).toBe(1);
		expect((await list()).some((a) => a.url.includes("notes"))).toBe(false);

		// Browsers were told to keep the old address for a year, so the new file needs a new one.
		const next = (await replace(old[0].id, GIF)).body.asset.url;
		expect(next).toMatch(new RegExp(`^/files/${key}\\?v=\\w+$`));
		expect((await live("old"))[0].values.image).toBe(next);
		const again = (await replace(old[0].id, PNG)).body.asset.url;
		expect((await live("old"))[0].values.image).toBe(again);
	});
});

describe("a replaced file's address", () => {
	const rowOf = async (id: string) =>
		(await db.select().from(assets).where(eq(assets.id, id)).get())!;
	const actor = () => ({ id: ownerId, role: "owner", courseAccess: null }) as const;
	/** The database, but the nth time queries are sent together, it's down. */
	const failingAt = (n: number) => {
		let sent = 0;
		return getDb(
			new Proxy(env.DB, {
				get(d1, key) {
					if (key === "batch")
						return (all: D1PreparedStatement[]) =>
							++sent === n ? Promise.reject(new Error("D1 is down")) : d1.batch(all);
					const value = d1[key as keyof D1Database];
					return typeof value === "function" ? value.bind(d1) : value;
				},
			}),
		);
	};

	it("tells one file's addresses from others, and leaves those without a version", () => {
		const id = crypto.randomUUID();
		const own = `/files/assets/${id}/a.png`;
		const other = `/files/assets/${crypto.randomUUID()}/a.png?v=1`;
		const before = "/files/pages/old.png";
		const text = JSON.stringify([`<img src="${own}?v=1">`, own, `${own}?v=2`, other, before]);
		expect(addressesOf(`assets/${id}`, text)).toEqual([`${own}?v=1`, `${own}?v=2`]);
		expect(addressesOf("pages/old.png", text)).toEqual([before]);
		const now = new Map([
			[`assets/${id}`, `/files/assets/${id}/a.gif?v=3`],
			["pages/old.png", `${before}?v=3`],
		]);
		expect(JSON.parse(updateAddresses(text, now))).toEqual([
			`<img src="/files/assets/${id}/a.gif?v=3">`,
			own,
			`/files/assets/${id}/a.gif?v=3`,
			other,
			`${before}?v=3`,
		]);
	});

	it("comes back in no page, component or email that still had the old one", async () => {
		const { id, url: old } = await upload(PNG, "stale.png");
		const image = { type: "image", data: { image: old } };
		const pageId = await publish("stale", [image]);
		const made = await request(writeKey, "/v1/components", {
			body: { name: "Stale", kind: "code", html: "<p>Hi</p>", fields: [] },
		});
		const { url } = (await replace(id, GIF)).body.asset;
		expect(url).not.toBe(old);

		// What an editor that was open all along sends.
		const row = async () => (await db.select().from(pages).where(eq(pages.id, pageId)).get())!;
		const { draft } = await row();
		const saved = await call(`/admin/pages/${pageId}`, {
			cookie: owner,
			method: "PUT",
			body: { doc: JSON.parse(JSON.stringify(draft).replaceAll(url, old)), name: "Stale" },
		});
		expect(saved.status).toBe(200);
		expect((await row()).draft).toEqual(draft);
		await call(`/admin/pages/${pageId}/publish`, { cookie: owner, body: {} });
		expect((await live("stale"))[0].values.image).toBe(url);

		const code = await call(`/admin/components/${made.body.data.id}`, {
			cookie: owner,
			method: "PUT",
			body: { html: `<img src="${old}">`, css: `p{background:url(${old})}` },
		});
		expect(code.status).toBe(200);
		const section = await request(writeKey, "/v1/components", {
			body: { name: "Stale section", kind: "section", section: image },
		});
		expect(section.status, section.text).toBe(200);
		const email = await call("/admin/emails/welcome/template", {
			cookie: owner,
			method: "PUT",
			body: { doc: emailWith([{ id: "a", type: "image", data: { src: old }, text: {} }]) },
		});
		expect((await json(email)).doc.blocks[0].data.src).toBe(url);

		// So the next replacement finds them all.
		const next = (await replace(id, PNG)).body.asset.url;
		const places = JSON.stringify([
			await db.select().from(pages).all(),
			await db.select().from(components).all(),
			await db.select().from(emailTemplates).all(),
		]);
		expect(addressesOf(`assets/${id}`, places)).toEqual([next]);
		expect(places.split(next)).toHaveLength(7);
		await db.delete(emailTemplates).where(eq(emailTemplates.kind, "welcome"));
	});

	it("reaches every place after an attempt that failed", async () => {
		const { id, url } = await upload(PNG, "retried.png");
		await publish("retried", [{ type: "image", data: { image: url } }]);
		await expect(
			replaceAsset(env as never, failingAt(2), await rowOf(id), GIF, actor()),
		).rejects.toThrow();
		expect(assetUrl(await rowOf(id))).toBe(url);
		const next = (await replace(id, GIF)).body.asset.url;
		expect((await live("retried"))[0].values.image).toBe(next);

		// As an attempt left it that changed the file's version and nothing else.
		await db.update(assets).set({ version: "lost" }).where(eq(assets.id, id));
		const last = (await replace(id, PNG)).body.asset.url;
		expect((await live("retried"))[0].values.image).toBe(last);
	});

	it("is the same everywhere after two people replace it at once", async () => {
		const { id, url } = await upload(PNG, "twice.png");
		const pageId = await publish("twice", [{ type: "image", data: { image: url } }]);
		const row = await rowOf(id);
		await Promise.all(
			[GIF, PNG, GIF].map((bytes) => replaceAsset(env as never, db, row, bytes, actor())),
		);
		const page = await db.select().from(pages).where(eq(pages.id, pageId)).get();
		expect(addressesOf(row.key, JSON.stringify(page))).toEqual([assetUrl(await rowOf(id))]);
	});

	it("can go to any file an email only links to", async () => {
		const pdf = await upload(PDF, "Prices.pdf");
		const image = await upload(PNG, "linked.png");
		await db.insert(emailTemplates).values({
			kind: "code",
			doc: emailWith([
				{ id: "a", type: "button", data: { url: pdf.url }, text: {} },
				{ id: "b", type: "text", data: {}, text: { en: { text: `[See](${image.url})` } } },
			]),
		});
		const next = [await replace(pdf.id, PDF), await replace(image.id, WEBP)];
		expect(next.map((r) => r.status)).toEqual([200, 200]);
		const { doc } = (await db
			.select()
			.from(emailTemplates)
			.where(eq(emailTemplates.kind, "code"))
			.get())!;
		for (const r of next) expect(JSON.stringify(doc)).toContain(r.body.asset.url);
		await db.delete(emailTemplates).where(eq(emailTemplates.kind, "code"));
	});

	it("still opens nothing, and can be deleted again, after a delete that failed", async () => {
		const { id, url } = await upload(PDF, "Private.pdf");
		const FILES = { delete: () => Promise.reject(new Error("R2 is down")) };
		const broken = { ...env, FILES } as never;
		await expect(deleteAsset(broken, db, await rowOf(id), ownerId)).rejects.toThrow();
		expect(await find(id)).toBeDefined();
		const again = await call(`/admin/assets/${id}`, { cookie: owner, method: "DELETE" });
		expect(again.status).toBe(200);
		expect((await open(url)).status).toBe(404);
	});
});

describe("what an image shows", () => {
	it("follows the page's language, and updates live pages", async () => {
		const { id, url } = await upload(PNG, "team.png");
		const component = await request(writeKey, "/v1/components", {
			body: {
				name: "Photo",
				kind: "code",
				html: '<img src="{{ photo }}" alt="{{ photo.alt }}">',
				fields: [{ key: "photo", label: "Photo", type: "image" }],
			},
		});
		expect(component.status).toBe(200);
		await publish("alts", [
			{ type: "image", data: { image: url } },
			{ type: "image", data: { image: url }, text: { en: { alt: "Our own words" } } },
			{ type: "hero", data: { image: url } },
			{
				type: "component",
				componentId: component.body.data.id,
				data: { photo: url },
			},
		]);
		expect((await live("alts"))[0].values["image.alt"]).toBeUndefined();

		const saved = await call(`/admin/assets/${id}`, {
			cookie: owner,
			method: "PATCH",
			body: { name: "The team", alt: { en: 'The "team"', es: "El equipo", xx: "no" } },
		});
		expect((await json(saved)).asset).toMatchObject({
			name: "The team",
			alt: { en: 'The "team"', es: "El equipo" },
			url,
		});
		const en = await live("alts");
		expect(en[0].values["image.alt"]).toBe('The "team"');
		expect(en[1].values.alt).toBe("Our own words");
		expect(en[2].values["image.alt"]).toBe('The "team"');
		expect(en[3].code!.html).toContain('alt="The &quot;team&quot;"');
		expect((await live("alts", "es"))[0].values["image.alt"]).toBe("El equipo");
	});
});

describe("the academy's own fonts", () => {
	const putTheme = async (change: Record<string, unknown>) =>
		call("/admin/appearance", {
			cookie: owner,
			method: "PUT",
			body: { theme: { ...(await readTheme(db)), ...change } },
		});

	it("loads them on the learner site and in code components", async () => {
		const heading = await upload(STATIC, "Brand Serif.woff2");
		const body = await upload(VARIABLE, "Brand Sans.woff2");
		await putTheme({ fonts: { heading: { url: heading.url }, body: { url: body.url } } });
		const theme = await readTheme(db);
		expect(theme.fonts).toEqual({
			heading: { url: heading.url, name: "Brand Serif", variable: false },
			body: { url: body.url, name: "Brand Sans", variable: true },
		});
		for (const css of [themeCss(theme), frameVars(theme)]) {
			expect(css).toContain(`src:url("${heading.url}")`);
			expect(css).toContain(`src:url("${body.url}");font-display:swap;font-weight:100 900`);
			expect(css).toContain('--font-body:"Academy Body", ');
			expect(css).toContain('--font-heading:"Academy Heading", ');
		}
		expect((await find(body.id)).uses).toEqual([
			expect.objectContaining({ kind: "appearance", to: "/admin/appearance" }),
		]);
		expect(
			(await call(`/admin/assets/${body.id}`, { cookie: owner, method: "DELETE" })).status,
		).toBe(409);

		const next = (await replace(body.id, STATIC)).body.asset.url;
		expect((await readTheme(db)).fonts.body).toEqual({
			url: next,
			name: "Brand Sans",
			variable: false,
		});
		expect(await env.KV.get("theme:v2")).toBeNull();
	});

	it("has a font's new name, also when an editor still has the old one", async () => {
		const font = await upload(STATIC, "Brand.woff2");
		const old = { url: font.url, name: "Brand", variable: false };
		await putTheme({ fonts: { heading: old, body: null } });
		const renamed = await call(`/admin/assets/${font.id}`, {
			cookie: owner,
			method: "PATCH",
			body: { name: "Brand Serif" },
		});
		expect(renamed.status).toBe(200);
		expect((await readTheme(db)).fonts.heading?.name).toBe("Brand Serif");

		const { theme } = await json(await putTheme({ fonts: { heading: old, body: null } }));
		expect(theme.fonts.heading.name).toBe("Brand Serif");
		// The editor compares the two to know if there are unsaved changes.
		expect(JSON.stringify(theme)).toBe(JSON.stringify(await readTheme(db)));
		await putTheme({ fonts: { heading: null, body: null } });
	});

	it("takes only fonts from the library, and nothing that could leave the CSS", async () => {
		const image = await upload(PNG, "not-a-font.png");
		const gone = `/files/assets/${crypto.randomUUID()}/x.woff2`;
		for (const url of [image.url, gone]) {
			await putTheme({ fonts: { heading: null, body: { url } } });
			expect((await readTheme(db)).fonts.body).toBeNull();
		}
		for (const url of [
			"https://evil.example/x.woff2",
			`${gone}");}body{display:none}`,
			`${gone}?v=1</style>`,
			"/files/pages/a.woff2",
		])
			expect(normalizeTheme({ fonts: { body: { url } } }).fonts.body).toBeNull();
	});
});

describe("files with a key", () => {
	const rpc = async (token: string, name: string, args: Record<string, unknown>) => {
		const res = await request(token, "/mcp", {
			body: {
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name, arguments: args },
			},
		});
		return {
			failed: res.body.result.isError as boolean,
			...JSON.parse(res.body.result.content[0].text),
		};
	};

	it("uploads, lists and deletes", async () => {
		const svg = await request(writeKey, "/v1/assets", {
			body: { name: "Badge", svg: SVG, alt: { en: "A badge" } },
		});
		expect(svg.body.data).toMatchObject({
			kind: "image",
			name: "Badge",
			type: "image/svg+xml",
			alt: { en: "A badge" },
		});
		expect(svg.body.data.variable).toBeUndefined();
		// Larger than any other request may be.
		const large = new Uint8Array(1024 * 1024);
		large.set(PNG);
		let binary = "";
		for (let i = 0; i < large.length; i += 8192)
			binary += String.fromCharCode(...large.subarray(i, i + 8192));
		const data = await rpc(writeKey, "upload_asset", { name: "Large", data: btoa(binary) });
		expect(data).toMatchObject({ failed: false, data: { bytes: large.length } });

		const listed = await request(writeKey, "/v1/assets?kind=image&search=BADGE&unused=true");
		expect(listed.body.data).toEqual([{ ...svg.body.data, uses: [] }]);
		expect(listed.body.pagination.total).toBe(1);
		const entry = await db
			.select()
			.from(auditLog)
			.where(eq(auditLog.action, "asset.create"))
			.orderBy(desc(auditLog.createdAt))
			.get();
		expect(entry).toMatchObject({ actorId: ownerId });

		const id = svg.body.data.id;
		await publish("badge", [{ type: "image", data: { image: svg.body.data.url } }]);
		const used = await rpc(writeKey, "delete_asset", { assetId: id });
		expect(used).toMatchObject({ failed: true, error: "file_in_use" });
		expect(used.uses[0]).toMatchObject({ kind: "page", name: "badge" });
		expect(used.uses[0].to).toBeUndefined();
		const free = await rpc(writeKey, "delete_asset", { assetId: data.data.id });
		expect(free).toMatchObject({ failed: false, data: { deleted: true } });
		expect((await rpc(writeKey, "delete_asset", { assetId: data.data.id })).error).toBe(
			"not_found",
		);
	});

	it("keeps read-only keys, and other tools' sizes, as they were", async () => {
		const read = (await newKey(owner, "read")).token;
		expect((await request(read, "/v1/assets")).status).toBe(200);
		const denied = await request(read, "/v1/assets", { body: { svg: SVG } });
		expect([denied.status, denied.body.error]).toEqual([403, "read_only_key"]);
		const long = "x".repeat(300 * 1024);
		const page = await request(writeKey, "/v1/pages", { body: { name: long } });
		expect([page.status, page.body.error]).toEqual([413, "too_large"]);
		const viaMcp = await request(read, "/mcp", { body: { long } });
		expect(viaMcp.status).toBe(413);
	});

	it("copies a file from a public address, and from no other", async () => {
		const seen: string[] = [];
		vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
			const url = String(input);
			seen.push(url);
			if (url.endsWith("/moved"))
				return Response.redirect("https://cdn.example.com/Big%20logo.png");
			if (url.endsWith("/inside"))
				return new Response(null, {
					status: 302,
					headers: { location: "https://10.0.0.1/x" },
				});
			if (url.endsWith("/loop")) return Response.redirect(url);
			if (url.endsWith("/missing")) return new Response("secret", { status: 404 });
			if (url.endsWith("/page")) return new Response("<html></html>");
			return new Response(PNG);
		});
		const from = async (url: string) =>
			(await request(writeKey, "/v1/assets", { body: { url } })).body;

		expect((await from("https://example.com/moved")).data).toMatchObject({
			name: "Big logo",
			type: "image/png",
		});
		expect((await from("https://example.com/inside")).error).toBe("bad_address");
		expect((await from("https://example.com/loop")).error).toBe("download_failed");
		const missing = await from("https://example.com/missing");
		expect(missing).toMatchObject({ error: "download_failed", status: 404 });
		expect(JSON.stringify(missing)).not.toContain("secret");
		expect((await from("https://example.com/page")).error).toBe("unsupported_type");

		seen.length = 0;
		for (const url of [
			"http://example.com/a.png",
			"https://localhost/a.png",
			"https://127.0.0.1/a.png",
			"https://2130706433/a.png",
			"https://[::1]/a.png",
			"https://db.internal/a.png",
			"https://example.com:8443/a.png",
			"https://me:pass@example.com/a.png",
			"file:///etc/passwd",
			"nonsense",
		])
			expect((await from(url)).error, url).toBe("bad_address");
		expect(seen).toEqual([]);
	});

	it("says what's wrong with the input", async () => {
		const none = await request(writeKey, "/v1/assets", { body: { name: "x" } });
		expect(none.body.issues).toEqual(["Send exactly one of url, svg and data."]);
		const bad = await request(writeKey, "/v1/assets", { body: { data: "not base64!" } });
		expect(bad.body.error).toBe("invalid_data");
	});

	it("sets the fonts by ID", async () => {
		const font = await upload(VARIABLE, "Key font.woff2");
		const image = await upload(PNG, "key.png");
		const patch = (body: unknown) =>
			request(writeKey, "/v1/appearance", { method: "PATCH", body });
		expect((await patch({ headingFont: image.id })).body.error).toBe("font_not_found");
		const set = await patch({ headingFont: font.id, bodyFont: null });
		expect(set.body.data.themeFile.theme.fonts).toEqual({
			heading: { url: font.url, name: "Key font", variable: true },
			body: null,
		});
		expect(set.body.data.asDesigned).toBe(false);

		const file = structuredClone(set.body.data.themeFile);
		file.theme.fonts.body = {
			url: `/files/assets/${crypto.randomUUID()}/else.woff2`,
			name: "Elsewhere",
			variable: false,
		};
		const back = await request(writeKey, "/v1/appearance/import", {
			body: { themeFile: file },
		});
		expect(back.body.data).toMatchObject({ fontsSkipped: ["Elsewhere"] });
		expect((await patch({ headingFont: null })).body.data.asDesigned).toBe(true);
	});
});

it("opens the Assets page with one trip to the database, however much is in it", async () => {
	const site = await getSiteInfo(db);
	const { db: counted, stats } = countWaits(env.DB);
	const context = new RouterContextProvider(
		new Map([
			[
				appContext,
				{
					env: { ...env, DB: counted },
					db: getDb(counted),
					session: { user: { id: ownerId, role: "owner" } },
					site,
				},
			],
		]) as never,
	);
	const page = await assetsPage({ context } as never);
	expect(page.assets.length).toBeGreaterThan(5);
	expect(stats).toEqual({ waits: 1, connections: 1 });
});

it("lets emails use only library images that show in email apps", async () => {
	const types = EMAIL_IMAGE_TYPES.join(",");
	const webp = await send("/assets", WEBP, "logo.png", { kinds: "image", types });
	expect([webp.status, webp.body.error]).toEqual([422, "unsupported_type"]);
	expect((await send("/assets", PNG, "logo.png", { kinds: "image", types })).status).toBe(200);

	const id = crypto.randomUUID();
	for (const ext of ["webp", "ico"])
		expect(validImage(`/files/assets/${id}/logo.${ext}?v=1a2b3c4d`)).toBe(false);
	expect(validImage(`/files/pages/${id}.webp`)).toBe(false);
	expect(validImage(`/files/assets/${id}/logo.png?v=1a2b3c4d`)).toBe(true);
	expect(validImage(`/files/pages/${id}.png?v=1a2b3c4d`)).toBe(true);
	expect(validImage(`/files/assets/${id}/logo.svg?v=1a2b3c4d`)).toBe(false);
	expect(validImage(`/files/assets/${id}/../../x.png`)).toBe(false);
});

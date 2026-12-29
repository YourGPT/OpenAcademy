import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { RouterContextProvider } from "react-router";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { loader as coursePage, meta } from "../app/routes/site/course";
import { loader as learningPage } from "../app/routes/site/my-learning";
import {
	courses,
	courseTranslations,
	lessons,
	lessonTranslations,
	progress,
	users,
} from "../db/schema";
import { appContext } from "../server/context";
import { getDb } from "../server/db";
import { courseCards } from "../server/services/page-render";
import { getSiteInfo } from "../server/services/site";
import { teamActivity } from "../server/services/team";
import { call, ORIGIN } from "./helpers";
import { member, newKey, request } from "./key-helpers";

const db = getDb(env.DB);
const encode = (text: string) => new TextEncoder().encode(text);
const WEBP = encode("RIFF0000WEBPVP8 one");
const OTHER = encode("RIFF0000WEBPVP8 two");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let owner = { cookie: "", id: "" };
let token = "";

/** A course with one published video, which has a cover of its own. */
async function course(slug: string) {
	const id = crypto.randomUUID();
	const lessonId = crypto.randomUUID();
	await db.insert(courses).values({ id, slug, visibility: "public" });
	await db.insert(courseTranslations).values({ courseId: id, locale: "en", title: slug });
	await db.insert(lessons).values({
		id: lessonId,
		courseId: id,
		slug: `${slug}-1`,
		status: "published",
		posterKey: `uploads/${lessonId}/poster.webp`,
	});
	await db.insert(lessonTranslations).values({ lessonId, locale: "en", title: "First" });
	return { id, slug, lessonId };
}

/** Sends a cover the way the admin does. */
async function send(id: string, file: Uint8Array | string, cookie = owner.cookie) {
	const body = new FormData();
	body.set("file", new File([file as BlobPart], "cover.png", { type: "image/png" }));
	const res = await exports.default.fetch(
		new Request(`${ORIGIN}/api/admin/courses/${id}/cover`, {
			method: "PUT",
			headers: { cookie, origin: ORIGIN },
			body,
		}),
	);
	return { status: res.status, body: (await res.json()) as Record<string, any> };
}

const keyOf = async (id: string) =>
	(await db.select({ key: courses.coverKey }).from(courses).where(eq(courses.id, id)).get())?.key;
const files = async (id: string) =>
	(await env.FILES.list({ prefix: `courses/${id}/` })).objects.map((o) => o.key);
const cardOf = async (id: string) =>
	(await courseCards(env as never, db, "en", ["en"])).find((c) => c.id === id)!;
const open = (url: string) => exports.default.fetch(new Request(new URL(url, ORIGIN)));

async function page<T>(loader: (args: never) => Promise<T>, params = {}, user = owner.id) {
	const context = new RouterContextProvider(
		new Map([
			[
				appContext,
				{
					env,
					db,
					session: { user: { id: user, role: "owner" } },
					site: await getSiteInfo(db),
				},
			],
		]) as never,
	);
	return loader({ context, params, request: new Request(ORIGIN) } as never);
}

beforeAll(async () => {
	owner = await member("owner", "covers-owner@academy.test");
	token = (await newKey(owner.cookie, "write")).token;
});
afterEach(() => vi.restoreAllMocks());

it("shows a course's own cover on its card, its page, My learning and shared links", async () => {
	const c = await course("own-cover");
	expect((await cardOf(c.id)).posterUrl).toContain(`/media/uploads/${c.lessonId}/poster.webp`);
	const before = await page(coursePage, { courseSlug: c.slug });
	expect(before.course.coverUrl).toBeNull();
	expect(JSON.stringify(meta({ loaderData: before } as never))).not.toContain("og:image");

	expect((await send(c.id, WEBP)).status).toBe(200);
	const key = (await keyOf(c.id))!;
	expect(key).toMatch(new RegExp(`^courses/${c.id}/cover-\\w{8}\\.webp$`));
	const { posterUrl } = await cardOf(c.id);
	expect(posterUrl).toContain(`/media/${key}?`);

	const file = await open(posterUrl!);
	expect([file.status, file.headers.get("content-type")]).toEqual([200, "image/webp"]);
	expect(new Uint8Array(await file.arrayBuffer())).toEqual(WEBP);
	expect((await open(`/media/${key}`)).status).toBe(403);

	const after = await page(coursePage, { courseSlug: c.slug });
	expect(after.course.coverUrl).toContain(`/media/${key}?`);
	expect(meta({ loaderData: after } as never)).toContainEqual({
		property: "og:image",
		content: `${ORIGIN}${after.course.coverUrl}`,
	});

	await db.insert(progress).values({ userId: owner.id, lessonId: c.lessonId, watchedSec: 1 });
	const { going } = await page(learningPage);
	expect(going.find((g) => g.course === c.slug)?.posterUrl).toContain(`/media/${key}?`);
});

it("deletes the old file when a cover is replaced or removed, or its course deleted", async () => {
	const c = await course("clean-up");
	await send(c.id, WEBP);
	await send(c.id, PNG);
	expect(await files(c.id)).toEqual([await keyOf(c.id)]);
	expect(await keyOf(c.id)).toMatch(/\.png$/);

	// Two people at once: one cover stays, and it has its file.
	await Promise.all([send(c.id, WEBP), send(c.id, OTHER), send(c.id, PNG)]);
	expect(await files(c.id)).toEqual([await keyOf(c.id)]);

	const remove = () =>
		call(`/admin/courses/${c.id}/cover`, { method: "DELETE", cookie: owner.cookie });
	expect((await remove()).status).toBe(200);
	expect([await keyOf(c.id), await files(c.id)]).toEqual([null, []]);
	expect((await cardOf(c.id)).posterUrl).toContain("/poster.webp");
	expect((await remove()).status).toBe(200);

	await send(c.id, WEBP);
	const drop = () => call(`/admin/courses/${c.id}`, { method: "DELETE", cookie: owner.cookie });
	expect((await drop()).status).toBe(409);
	expect(await files(c.id)).toHaveLength(1);
	await db.delete(lessons).where(eq(lessons.id, c.lessonId));
	expect((await drop()).status).toBe(200);
	expect(await files(c.id)).toEqual([]);

	expect((await send(c.id, WEBP)).status).toBe(404);
	expect(await files(c.id)).toEqual([]);
	const said = (await teamActivity(db, 50)).map((a) => a.what);
	expect(said).toContain("changed a course's cover");
	expect(said).toContain("removed a course's cover");
});

it("takes only pictures, and only from someone who may edit the course", async () => {
	const c = await course("limits");
	const mine = await course("mine");
	for (const [file, error] of [
		["<svg xmlns='http://www.w3.org/2000/svg'></svg>", "unsupported_type"],
		["GIF89a", "unsupported_type"],
		["<html></html>", "unsupported_type"],
		["", "file_required"],
	])
		expect(await send(c.id, file)).toMatchObject({ status: 422, body: { error } });
	const large = new Uint8Array(4 * 1024 * 1024 + 1);
	large.set(PNG);
	expect((await send(c.id, large)).body.error).toBe("file_too_large");

	const editor = await member("editor", "covers-editor@academy.test", [mine.id]);
	expect((await send(mine.id, WEBP, editor.cookie)).status).toBe(200);
	expect((await send(c.id, WEBP, editor.cookie)).body.error).toBe("not_your_course");
	const support = await member("support", "covers-support@academy.test");
	expect((await send(mine.id, WEBP, support.cookie)).status).toBe(403);
	expect(await files(c.id)).toEqual([]);

	// A key does what the role of the person who made it allows now.
	const setRole = (role: "admin" | "editor") =>
		db.update(users).set({ role }).where(eq(users.id, editor.id));
	await setRole("admin");
	const key = (await newKey(editor.cookie, "write")).token;
	await setRole("editor");
	const patch = (id: string) =>
		request(key, `/v1/courses/${id}`, { method: "PATCH", body: { coverUrl: null } });
	expect((await patch(c.id)).body.error).toBe("not_your_course");
	expect((await patch(mine.id)).status).toBe(200);
	expect(await keyOf(mine.id)).toBeNull();
});

it("can be set, read and removed with an API key", async () => {
	const c = await course("with-a-key");
	const patch = (body: Record<string, unknown>) =>
		request(token, `/v1/courses/${c.id}`, { method: "PATCH", body });
	const read = async () => (await request(token, `/v1/courses/${c.id}`)).body.data;
	expect((await read()).coverUrl).toBeNull();

	const fetched = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
		const { pathname } = new URL(String(input));
		if (pathname === "/cover.webp") return new Response(WEBP);
		if (pathname === "/page") return new Response("<html></html>");
		return new Response(null, { status: 404 });
	});
	const set = await patch({ title: "Renamed", coverUrl: "https://files.example.com/cover.webp" });
	expect(set.status, set.text).toBe(200);
	const key = (await keyOf(c.id))!;
	const now = await read();
	expect(now).toMatchObject({ title: "Renamed", coverUrl: expect.stringContaining(key) });
	expect((await open(now.coverUrl)).status).toBe(200);
	const listed = await request(token, "/v1/courses?perPage=100");
	const row = listed.body.data.find((r: { id: string }) => r.id === c.id);
	expect(row.coverUrl).toBe(now.coverUrl);
	expect(listed.text).not.toContain("coverKey");

	// A refused picture changes nothing, and says why.
	for (const [coverUrl, error] of [
		["https://files.example.com/page", "unsupported_type"],
		["https://files.example.com/gone", "download_failed"],
		["http://files.example.com/cover.webp", "bad_address"],
		["https://127.0.0.1/cover.webp", "bad_address"],
		["/api/v1/courses", "bad_address"],
		["/media/uploads/x/video.mp4", "bad_address"],
	]) {
		const res = await patch({ title: "Refused", coverUrl });
		expect([coverUrl, res.status, res.body.error]).toEqual([coverUrl, 422, error]);
		expect(res.body.message).toMatch(/cover/i);
	}
	expect(await read()).toMatchObject({ title: "Renamed", coverUrl: now.coverUrl });

	// The address it answers with is the cover it has. Sending it back changes nothing.
	const calls = fetched.mock.calls.length;
	expect((await patch({ coverUrl: now.coverUrl })).status).toBe(200);
	expect([await keyOf(c.id), fetched.mock.calls.length]).toEqual([key, calls]);

	// A file in the library is copied, so it can still be deleted there.
	const asset = await request(token, "/v1/assets", {
		body: { name: "Cover", data: btoa(String.fromCharCode(...PNG)) },
	});
	expect((await patch({ coverUrl: asset.body.data.url })).status).toBe(200);
	expect(fetched.mock.calls.length).toBe(calls);
	const gone = await request(token, `/v1/assets/${asset.body.data.id}`, { method: "DELETE" });
	expect(gone.status).toBe(200);
	expect((await open((await read()).coverUrl)).headers.get("content-type")).toBe("image/png");

	expect((await patch({ coverUrl: null })).status).toBe(200);
	expect([(await read()).coverUrl, await files(c.id)]).toEqual([null, []]);
});

/**
 * Public files from R2: the academy's logo, the asset library, and certificate files (PDF, image for
 * posts, preview). Mounted at /files by the Worker. Course media is at /media, with signed links.
 */
import { eq } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { certificates } from "../db/schema";
import { getDb } from "./db";
import type { AppEnv } from "./env";
import { ASSET_TYPES } from "./lib/asset-model";
import { contentTypeFor } from "./lib/folder";
import { mediaPolicy, serveObject, verifyMediaSignature } from "./lib/media";
import { ensureFiles, normalizeCertificateId, previewKeyFor } from "./services/certificates";

export const files = new Hono<{ Bindings: AppEnv }>();

const FOREVER = "public, max-age=31536000, immutable";

/**
 * An SVG can hold scripts. In an <img> they never run; opened on its own it would be a page of this
 * site, so it gets no scripts, no origin and nothing from elsewhere.
 */
const SVG_POLICY =
	"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox";

/** A file someone on the team uploaded. */
async function serveUpload(c: Context<{ Bindings: AppEnv }>, key: string): Promise<Response> {
	const response = await serveObject(
		c.env.FILES,
		key,
		c.req.raw,
		({ customMetadata, httpMetadata }) => {
			// Logos, and images from before the asset library, never change.
			if (!customMetadata?.version)
				return httpMetadata?.cacheControl ?? "public, max-age=3600";
			// The current version's address can be kept for good. Any other must notice a replacement.
			return c.req.query("v") === customMetadata.version ? FOREVER : "public, max-age=300";
		},
		// The library's files have no name in their key, or an old one after a replacement. The
		// Worker read their type from the file itself, so it's one of the library's own.
		({ customMetadata, httpMetadata }) => {
			if (!customMetadata?.version) return contentTypeFor(key);
			const type = httpMetadata?.contentType ?? "";
			return Object.hasOwn(ASSET_TYPES, type) ? type : contentTypeFor(key);
		},
	);
	const { headers } = response;
	const type = headers.get("content-type") ?? "";
	// Also with a 304: the browser takes its headers for the copy it kept.
	if (type === "image/svg+xml") headers.set("content-security-policy", SVG_POLICY);
	// Code components run in a sandbox without an origin, and fonts need permission to load there.
	if (type.startsWith("font/")) headers.set("access-control-allow-origin", "*");
	return response;
}

/** The academy's logo and favicon, and images from before the asset library. */
files.get("/:folder{branding|pages}/:name", (c) => {
	const name = c.req.param("name");
	return name.includes("..") ? c.notFound() : serveUpload(c, `${c.req.param("folder")}/${name}`);
});

/** The asset library. The ID finds the file; the name after it is for people. */
files.get("/assets/:id{[0-9a-f-]{36}}/:name", (c) => serveUpload(c, `assets/${c.req.param("id")}`));

/**
 * Certificate files: the PDF, the full-size image for posts and the verify page's preview. Anyone
 * with the ID can see them, like the verify page. They're drawn on first request.
 */
files.get("/certificates/:id/:file", async (c) => {
	const file = c.req.param("file");
	if (!["certificate.pdf", "certificate.png", "preview.png"].includes(file)) return c.notFound();
	const id = normalizeCertificateId(c.req.param("id"));
	if (!id) return c.notFound();
	const db = getDb(c.env.DB);
	const found = await db
		.select({ revokedAt: certificates.revokedAt })
		.from(certificates)
		.where(eq(certificates.id, id))
		.get();
	if (!found) return c.notFound();
	if (found.revokedAt) return c.text("This certificate was revoked.", 410);
	const cert = await ensureFiles(c.env, db, id, c.req.raw);
	if (!cert?.imageKey || !cert.pdfKey) return c.notFound();
	const key =
		file === "certificate.pdf"
			? cert.pdfKey
			: file === "certificate.png"
				? cert.imageKey
				: previewKeyFor(cert.imageKey);
	const response = await serveObject(c.env.FILES, key, c.req.raw, "public, max-age=300");
	if (c.req.query("download") !== undefined && response.ok) {
		const headers = new Headers(response.headers);
		headers.set(
			"content-disposition",
			`attachment; filename="${id}.${file.endsWith(".pdf") ? "pdf" : "png"}"`,
		);
		return new Response(response.body, { status: response.status, headers });
	}
	return response;
});

/** Course media from R2, with range requests for seeking. Links are signed by the pages. */
export const media = new Hono<{ Bindings: AppEnv }>();

media.get("/*", async (c) => {
	const key = decodeURIComponent(new URL(c.req.url).pathname.slice("/media/".length));
	const db = getDb(c.env.DB);
	if (!/^(uploads|courses)\//.test(key) || key.includes("..")) return c.notFound();
	if (
		!(await verifyMediaSignature(
			c.env,
			db,
			key,
			c.req.query("e") ?? null,
			c.req.query("s") ?? null,
		))
	) {
		return c.text("This link has expired. Reload the page.", 403);
	}
	// Captions can be edited in place, so browsers ask each time whether they changed.
	const response = await serveObject(
		c.env.FILES,
		key,
		c.req.raw,
		key.endsWith(".vtt") ? "private, no-cache" : undefined,
	);
	const type = response.headers.get("content-type") ?? "";
	response.headers.set("content-security-policy", mediaPolicy(type));
	return response;
});

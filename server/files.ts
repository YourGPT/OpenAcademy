/**
 * Public files from R2: the academy's logo, and certificate files (PDF, image for posts, preview).
 * Mounted at /files by the Worker.
 */
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { certificates } from "../db/schema";
import { getDb } from "./db";
import type { AppEnv } from "./env";
import { serveObject } from "./lib/media";
import { ensureFiles, normalizeCertificateId, previewKeyFor } from "./services/certificates";

export const files = new Hono<{ Bindings: AppEnv }>();

/** The academy's logo and favicon, and images used on pages. */
files.get("/:folder{branding|pages}/:name", async (c) => {
	const name = c.req.param("name");
	if (name.includes("..")) return c.notFound();
	const object = await c.env.FILES.get(`${c.req.param("folder")}/${name}`);
	if (!object) return c.notFound();
	const headers = new Headers();
	object.writeHttpMetadata(headers);
	headers.set("etag", object.httpEtag);
	if (!headers.has("cache-control")) headers.set("cache-control", "public, max-age=3600");
	if (headers.get("content-type") === "image/svg+xml") {
		headers.set(
			"content-security-policy",
			"default-src 'none'; style-src 'unsafe-inline'; sandbox",
		);
	}
	return new Response(object.body, { headers });
});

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

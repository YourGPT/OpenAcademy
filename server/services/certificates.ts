/**
 * Certificates: random IDs (YGA-XXXX-XXXX) stored in D1, where the lookup is the proof. One
 * renderer (Satori → resvg → pdf-lib) makes the PDF, the 3508 × 2480 social image and the smaller
 * preview the verify page shows. Files are made on first request and kept in R2.
 */
import { and, eq } from "drizzle-orm";
import { certificates, courses, courseTranslations, exams, users } from "../../db/schema";
import { isLocale, type Locale, translate } from "../../locales";
import {
	type CertificateDesign,
	DEFAULT_DESIGN,
	expiryDate,
	normalizeDesign,
} from "../certificates/design";
import type { CertificateView } from "../certificates/templates";
import type { Db } from "../db";
import { type AppEnv, siteOrigin } from "../env";
import { noticeEmail, sendEmail } from "../lib/email";
import { getSetting } from "../lib/settings";
import { track } from "./analytics";
import { pick } from "./catalog";
import { courseWatch } from "./exams";

export type Certificate = typeof certificates.$inferSelect;

/** No I or O, so IDs read back without mix-ups. */
export const ID_ALPHABET = "0123456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const ID_PREFIX = "YGA";
export const NAME_EDIT_DAYS = 7;

export function newCertificateId(): string {
	const n = ID_ALPHABET.length;
	const limit = Math.floor(256 / n) * n;
	let out = "";
	while (out.length < 8) {
		for (const b of crypto.getRandomValues(new Uint8Array(16))) {
			if (b < limit && out.length < 8) out += ID_ALPHABET[b % n];
		}
	}
	return `${ID_PREFIX}-${out.slice(0, 4)}-${out.slice(4)}`;
}

/** Reads an ID the way people type it: any case, spaces or no dashes, O for 0, I or L for 1. */
export function normalizeCertificateId(input: string): string | null {
	const raw = input.toUpperCase().replace(/[^0-9A-Z]/g, "");
	const body = raw.startsWith(ID_PREFIX) ? raw.slice(ID_PREFIX.length) : raw;
	if (body.length !== 8) return null;
	const fixed = body.replace(/O/g, "0").replace(/I/g, "1");
	if (![...fixed].every((ch) => ID_ALPHABET.includes(ch))) return null;
	return `${ID_PREFIX}-${fixed.slice(0, 4)}-${fixed.slice(4)}`;
}

export type CertificateStatus = "valid" | "revoked" | "expired";

export function certificateStatus(
	cert: Pick<Certificate, "revokedAt" | "expiresAt">,
	now = Date.now(),
): CertificateStatus {
	if (cert.revokedAt) return "revoked";
	if (cert.expiresAt && cert.expiresAt.getTime() <= now) return "expired";
	return "valid";
}

/** The course's own design, else the academy's, else the built-in default. */
export async function loadDesign(db: Db, courseId: string | null): Promise<CertificateDesign> {
	if (courseId) {
		const exam = await db
			.select({ design: exams.design })
			.from(exams)
			.where(eq(exams.courseId, courseId))
			.get();
		if (exam?.design) return normalizeDesign(exam.design);
	}
	const academy = await getSetting(db, "certificates.design");
	return academy ? normalizeDesign(academy) : DEFAULT_DESIGN;
}

/** Creates the certificate for a passed attempt. One per learner and course. */
export async function issueCertificate(
	db: Db,
	input: {
		userId: string;
		courseId: string;
		attemptId: string;
		score: number;
		total: number;
		name: string;
		locale: string;
	},
): Promise<Certificate> {
	const existing = await db
		.select()
		.from(certificates)
		.where(
			and(eq(certificates.userId, input.userId), eq(certificates.courseId, input.courseId)),
		)
		.get();
	if (existing) return existing;
	const design = await loadDesign(db, input.courseId);
	const issuedAt = new Date();
	for (let tries = 0; tries < 5; tries++) {
		const id = newCertificateId();
		try {
			const [row] = await db
				.insert(certificates)
				.values({
					id,
					userId: input.userId,
					courseId: input.courseId,
					attemptId: input.attemptId,
					nameOnCertificate: input.name,
					nameEditableUntil: new Date(issuedAt.getTime() + NAME_EDIT_DAYS * 86_400_000),
					locale: input.locale,
					score: input.score,
					total: input.total,
					expiresAt: expiryDate(design, issuedAt),
					issuedAt,
				})
				.returning();
			return row;
		} catch (error) {
			// An ID collision (vanishingly rare) tries a new ID; a second pass by the same learner
			// returns the certificate the first one made.
			const again = await db
				.select()
				.from(certificates)
				.where(
					and(
						eq(certificates.userId, input.userId),
						eq(certificates.courseId, input.courseId),
					),
				)
				.get();
			if (again) return again;
			if (tries === 4) throw error;
		}
	}
	throw new Error("unreachable");
}

function base64(bytes: Uint8Array): string {
	let out = "";
	for (let i = 0; i < bytes.length; i += 0x8000) {
		out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(out);
}

async function dataUri(bucket: R2Bucket, key: string | null): Promise<string | null> {
	if (!key) return null;
	const object = await bucket.get(key);
	if (!object) return null;
	const type =
		object.httpMetadata?.contentType ??
		(key.endsWith(".svg")
			? "image/svg+xml"
			: key.endsWith(".jpg") || key.endsWith(".jpeg")
				? "image/jpeg"
				: "image/png");
	if (!/^image\/(png|jpeg|svg\+xml)$/.test(type)) return null;
	return `data:${type};base64,${base64(new Uint8Array(await object.arrayBuffer()))}`;
}

export function formatDate(date: Date, locale: string, timeZone: string): string {
	try {
		return new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone }).format(date);
	} catch {
		return new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(date);
	}
}

export function durationText(locale: Locale, seconds: number): string {
	const total = Math.round(seconds / 60);
	const h = Math.floor(total / 60);
	const m = total % 60;
	return h
		? translate(locale, "certificate.hoursMinutes", { h, m })
		: translate(locale, "certificate.minutes", { m });
}

export function verifyUrl(env: AppEnv, id: string, request?: Request): string {
	return `${siteOrigin(env, request)}/verify/${id}`;
}

/** Everything the template prints, in the certificate's language. */
export async function certificateView(
	env: AppEnv,
	db: Db,
	cert: Pick<
		Certificate,
		"id" | "courseId" | "nameOnCertificate" | "locale" | "score" | "total" | "issuedAt"
	>,
	design: CertificateDesign,
	request?: Request,
): Promise<CertificateView> {
	const locale: Locale = isLocale(cert.locale) ? cert.locale : "en";
	const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) =>
		translate(locale, key, vars);
	const [academy, logoKey, course, tr, watch] = await Promise.all([
		getSetting(db, "academy"),
		getSetting(db, "branding.logoKey"),
		db.select().from(courses).where(eq(courses.id, cert.courseId)).get(),
		db
			.select()
			.from(courseTranslations)
			.where(eq(courseTranslations.courseId, cert.courseId))
			.all(),
		courseWatch(db, cert.courseId, null),
	]);
	const courseText = pick(tr, locale, course?.originalLocale ?? "en");
	const courseTitle = courseText?.title ?? course?.slug ?? "";
	const pct = cert.total ? Math.round(((cert.score ?? 0) / cert.total) * 100) : 0;
	const custom = design.text[locale] ?? {};
	const url = verifyUrl(env, cert.id, request);
	const lessonsText = t("certificate.lessons", { count: watch.total });
	const meta = watch.durationSec
		? `${lessonsText} · ${durationText(locale, watch.durationSec)}`
		: lessonsText;
	const [logo, background, ...signatures] = await Promise.all([
		dataUri(env.FILES, logoKey),
		design.template === "custom"
			? dataUri(env.FILES, design.custom.backgroundKey)
			: Promise.resolve(null),
		...design.signers.map((s) => dataUri(env.FILES, s.imageKey)),
	]);
	return {
		id: cert.id,
		name: cert.nameOnCertificate,
		course: courseTitle,
		meta,
		scorePct: pct,
		date: formatDate(cert.issuedAt, locale, academy.timeZone),
		year: cert.issuedAt.getUTCFullYear(),
		academy: academy.name,
		logo,
		verifyUrl: url,
		verifyHost: new URL(url).host,
		text: {
			title: custom.title || t("certificate.title"),
			intro: custom.intro || t("certificate.intro"),
			completed: custom.completed || t("certificate.completed"),
			awarded: t("certificate.awarded"),
			passed: t("certificate.passed"),
			passedWith: t("certificate.passedWith", { pct }),
			desc: custom.desc || t("certificate.desc", { count: watch.total }),
			issued: t("certificate.issued"),
			issuedShort: t("certificate.issuedShort"),
			id: t("certificate.id"),
			score: t("certificate.score"),
			scan: t("certificate.scan"),
			certified: t("certificate.certified"),
			badge: custom.badge || courseText?.label || courseTitle,
			skills: custom.skills ?? [],
			issuedBy: t("certificate.issuedBy"),
		},
		signers: design.signers.map((s, i) => ({
			name: s.name,
			title: s.title,
			image: signatures[i] ?? null,
		})),
		background,
	};
}

export const fileKeys = (id: string, version: string) => ({
	image: `certificates/${id}/${version}.png`,
	pdf: `certificates/${id}/${version}.pdf`,
	preview: `certificates/${id}/${version}-preview.png`,
});

export function previewKeyFor(imageKey: string): string {
	return imageKey.replace(/\.png$/, "-preview.png");
}

const rendering = new Map<string, Promise<Certificate>>();

/** Makes and stores the files if they're missing. Safe to call twice at once. */
export async function ensureFiles(
	env: AppEnv,
	db: Db,
	id: string,
	request?: Request,
): Promise<Certificate | null> {
	const cert = await db.select().from(certificates).where(eq(certificates.id, id)).get();
	if (!cert) return null;
	if (cert.imageKey && cert.pdfKey) return cert;
	const running = rendering.get(id);
	if (running) return running;
	const job = (async () => {
		const design = await loadDesign(db, cert.courseId);
		const view = await certificateView(env, db, cert, design, request);
		const { renderCertificate } = await import("../certificates/render");
		const files = await renderCertificate(view, design);
		const keys = fileKeys(id, Date.now().toString(36));
		const name = `${id}`;
		await Promise.all([
			env.FILES.put(keys.image, files.png, {
				httpMetadata: {
					contentType: "image/png",
					contentDisposition: `inline; filename="${name}.png"`,
				},
			}),
			env.FILES.put(keys.pdf, files.pdf, {
				httpMetadata: {
					contentType: "application/pdf",
					contentDisposition: `inline; filename="${name}.pdf"`,
				},
			}),
			env.FILES.put(keys.preview, files.preview, {
				httpMetadata: { contentType: "image/png" },
			}),
		]);
		await db
			.update(certificates)
			.set({ imageKey: keys.image, pdfKey: keys.pdf })
			.where(eq(certificates.id, id));
		return { ...cert, imageKey: keys.image, pdfKey: keys.pdf };
	})();
	rendering.set(id, job);
	try {
		return await job;
	} finally {
		rendering.delete(id);
	}
}

/** Forgets the stored files so the next request draws them again (after a name fix). */
export async function clearFiles(
	env: AppEnv,
	db: Db,
	cert: Pick<Certificate, "id" | "imageKey" | "pdfKey">,
) {
	const keys = [
		cert.imageKey,
		cert.pdfKey,
		cert.imageKey ? previewKeyFor(cert.imageKey) : null,
	].filter((k): k is string => !!k);
	await db
		.update(certificates)
		.set({ imageKey: null, pdfKey: null })
		.where(eq(certificates.id, cert.id));
	if (keys.length) await env.FILES.delete(keys);
}

export function cleanName(input: unknown): string | null {
	if (typeof input !== "string") return null;
	const name = input.replace(/\s+/g, " ").trim();
	if (name.length < 2 || name.length > 80) return null;
	return name;
}

/** Fixes the name within the edit window. Returns false when the window has closed. */
export async function renameCertificate(
	env: AppEnv,
	db: Db,
	cert: Certificate,
	name: string,
	now = Date.now(),
): Promise<boolean> {
	if (cert.nameEditableUntil.getTime() < now || cert.revokedAt) return false;
	await db
		.update(certificates)
		.set({ nameOnCertificate: name })
		.where(eq(certificates.id, cert.id));
	await db.update(users).set({ name }).where(eq(users.id, cert.userId));
	await clearFiles(env, db, cert);
	return true;
}

export const SHARE_CHANNELS = [
	"linkedin-profile",
	"linkedin",
	"x",
	"facebook",
	"link",
	"image",
	"pdf",
] as const;
export type ShareChannel = (typeof SHARE_CHANNELS)[number];

export async function recordShare(db: Db, cert: Certificate, via: ShareChannel) {
	const list = new Set(cert.sharedVia ?? []);
	if (list.has(via)) return;
	list.add(via);
	await db
		.update(certificates)
		.set({ sharedVia: [...list] })
		.where(eq(certificates.id, cert.id));
	await track(db, "certificate_shared", {
		userId: cert.userId,
		courseId: cert.courseId,
		data: { via, certificateId: cert.id },
	});
}

/** Revokes, keeps the record, and emails the learner. */
export async function revokeCertificate(env: AppEnv, db: Db, cert: Certificate, reason: string) {
	const revokedAt = new Date();
	await db
		.update(certificates)
		.set({ revokedAt, revokedReason: reason || null })
		.where(eq(certificates.id, cert.id));
	const user = await db.select().from(users).where(eq(users.id, cert.userId)).get();
	if (!user) return;
	const locale: Locale = isLocale(user.locale)
		? user.locale
		: isLocale(cert.locale)
			? cert.locale
			: "en";
	const [academy, tr, course] = await Promise.all([
		getSetting(db, "academy"),
		db
			.select()
			.from(courseTranslations)
			.where(eq(courseTranslations.courseId, cert.courseId))
			.all(),
		db.select().from(courses).where(eq(courses.id, cert.courseId)).get(),
	]);
	const courseTitle = pick(tr, locale, course?.originalLocale ?? "en")?.title ?? "";
	const vars = { academy: academy.name, course: courseTitle, id: cert.id, reason };
	const lines = [translate(locale, "emailCert.revokedIntro", vars)];
	if (reason) lines.push(translate(locale, "emailCert.revokedReason", vars));
	lines.push(translate(locale, "emailCert.revokedHelp", vars));
	const message = noticeEmail({
		locale,
		academy: academy.name,
		subject: translate(locale, "emailCert.revokedSubject", vars),
		lines,
	});
	await sendEmail(
		env,
		db,
		{ to: user.email, ...message, replyTo: academy.contactEmail || undefined },
		`[certificates] ${cert.id} revoked; would email ${user.email}`,
	).catch((error) => console.error("[certificates] revoke email", error));
}

/** LinkedIn's "Add licence or certification" form, filled in. */
export function linkedInAddUrl(opts: {
	course: string;
	academy: string;
	issuedAt: Date;
	expiresAt: Date | null;
	url: string;
	id: string;
}) {
	const p = new URLSearchParams({
		startTask: "CERTIFICATION_NAME",
		name: opts.course,
		organizationName: opts.academy,
		issueYear: String(opts.issuedAt.getUTCFullYear()),
		issueMonth: String(opts.issuedAt.getUTCMonth() + 1),
		certUrl: opts.url,
		certId: opts.id,
	});
	if (opts.expiresAt) {
		p.set("expirationYear", String(opts.expiresAt.getUTCFullYear()));
		p.set("expirationMonth", String(opts.expiresAt.getUTCMonth() + 1));
	}
	return `https://www.linkedin.com/profile/add?${p}`;
}

export function shareUrls(opts: { url: string; text: string }) {
	const u = encodeURIComponent(opts.url);
	return {
		linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${u}`,
		x: `https://x.com/intent/post?text=${encodeURIComponent(opts.text)}&url=${u}`,
		facebook: `https://www.facebook.com/sharer/sharer.php?u=${u}`,
	};
}

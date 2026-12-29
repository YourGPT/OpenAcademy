/** Secrets and vars that are optional until the admin sets them. */
interface OptionalEnv {
	/** Signs session cookies. Made by `npm run deploy`; a D1-stored key stands in until then. */
	SESSION_SECRET?: string;
	R2_ACCOUNT_ID?: string;
	/** R2 API token, for presigned uploads and setting the bucket's CORS rule. */
	R2_ACCESS_KEY_ID?: string;
	R2_SECRET_ACCESS_KEY?: string;
	/** smtp://user:pass@host:587 (STARTTLS) or smtps://user:pass@host:465 (TLS). */
	SMTP_URL?: string;
	STREAM_API_TOKEN?: string;
	TURNSTILE_SITE_KEY?: string;
	TURNSTILE_SECRET?: string;
	/** Cloudflare API token with Workers Scripts: Edit, for one-click updates. */
	CLOUDFLARE_API_TOKEN?: string;
	/** Set by a one-click update, because a release's files are the same for every academy. */
	R2_BUCKET_NAME?: string;
	GITHUB_REPO?: string;
	/** For testing: the tag of a test release to update to, instead of the latest one. */
	UPDATE_RELEASE?: string;
}

/**
 * The Worker's environment: bindings and vars from wrangler.jsonc (typed by `wrangler types`)
 * plus the optional ones. Those stay optional when they're in a developer's .dev.vars, which
 * `wrangler types` reads too.
 */
export type AppEnv = Omit<Env, keyof OptionalEnv> & OptionalEnv;

declare global {
	/** Replaced at build time (vite.config.ts `define`). */
	const __R2_BUCKET__: string;
	const __APP_VERSION__: string;
	const __MIGRATIONS__: number;
	const __GITHUB_REPO__: string;
	const __MISSING_WORKFLOW__: string;
	const __RELEASE_KEYS__: string[];
	const __SOURCE_HASH__: string;
}

/** The R2 bucket's name: from wrangler.jsonc at build time, or set by a one-click update. */
export function bucketName(env: AppEnv): string {
	return (typeof __R2_BUCKET__ === "string" && __R2_BUCKET__) || env.R2_BUCKET_NAME || "";
}
export const APP_VERSION: string = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0";
/** Migrations in db/migrations when this version was built. */
export const BUNDLED_MIGRATIONS: number = typeof __MIGRATIONS__ === "number" ? __MIGRATIONS__ : 0;

/** "owner/name" of this academy's own GitHub repo, or "" when it isn't known. */
export function githubRepo(env: AppEnv): string {
	return (typeof __GITHUB_REPO__ === "string" && __GITHUB_REPO__) || env.GITHUB_REPO || "";
}

/** Public keys that sign releases (server/release-keys.json). None: one-click updates are off. */
export const RELEASE_KEYS: string[] = typeof __RELEASE_KEYS__ === "object" ? __RELEASE_KEYS__ : [];

/** A fingerprint of the code this was built from (scripts/release/source-hash.mjs). */
export const SOURCE_HASH: string = typeof __SOURCE_HASH__ === "string" ? __SOURCE_HASH__ : "";

/** The update workflow for GitHub's new-file page, or "" when the repo has it. */
export const MISSING_WORKFLOW: string =
	typeof __MISSING_WORKFLOW__ === "string" ? __MISSING_WORKFLOW__ : "";

/** The academy's public origin, from SITE_URL, falling back to the request's origin. */
export function siteOrigin(env: AppEnv, request?: Request): string {
	try {
		const url = new URL(env.SITE_URL);
		if (!isPlaceholderSiteUrl(env.SITE_URL)) return url.origin;
	} catch {
		// fall through
	}
	return request ? new URL(request.url).origin : "http://localhost:5173";
}

/** The example values in wrangler.jsonc, which mean "not set yet". */
export const EXAMPLE_VALUES = {
	ADMIN_EMAIL: "you@example.com",
	SITE_URL: "https://academy.example.com",
	EMAIL_FROM: "academy@example.com",
} as const;

export function isPlaceholderSiteUrl(value: string | undefined): boolean {
	if (!value) return true;
	try {
		return new URL(value).origin === new URL(EXAMPLE_VALUES.SITE_URL).origin;
	} catch {
		return true;
	}
}

/** Whether an email var is missing, malformed, or still the example from wrangler.jsonc. */
export function isPlaceholderEmail(value: string | undefined, example?: string): boolean {
	const v = value?.trim().toLowerCase() ?? "";
	if (!isValidEmail(v)) return true;
	return example
		? v === example
		: v === EXAMPLE_VALUES.ADMIN_EMAIL || v === EXAMPLE_VALUES.EMAIL_FROM;
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export function isValidEmail(email: string): boolean {
	return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

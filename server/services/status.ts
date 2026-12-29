/**
 * What's set up and working: shown on the setup wizard's first step and on Settings › System.
 */
import { desc } from "drizzle-orm";
import { jobRuns } from "../../db/schema";
import type { Db } from "../db";
import {
	APP_VERSION,
	type AppEnv,
	BUNDLED_MIGRATIONS,
	EXAMPLE_VALUES,
	isPlaceholderEmail,
	isPlaceholderSiteUrl,
	RELEASE_KEYS,
} from "../env";
import { emailSenders } from "../lib/email";
import { r2KeyPresence } from "../lib/r2";
import { getSettings, type SettingKey, type SettingValues } from "../lib/settings";
import { signingKeySource } from "../lib/signing-key";
import { turnstileEnabled } from "../lib/turnstile";

export type Tone = "ok" | "warn" | "off" | "error";

export interface ServiceRow {
	id: string;
	name: string;
	cf: string;
	usedFor: string;
	status: string;
	tone: Tone;
	detail?: string | null;
}

async function probe<T>(fn: () => Promise<T>): Promise<{ ok: boolean; error?: string; value?: T }> {
	try {
		return { ok: true, value: await fn() };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

type Stored<K extends SettingKey> = SettingValues[K] | undefined;

function emailRow(env: AppEnv, emailStatus: Stored<"email.status">): ServiceRow {
	const base = {
		id: "email",
		name: "Email",
		cf: "Email Sending or SMTP",
		usedFor: "Sign-in codes",
	};
	if (isPlaceholderEmail(env.EMAIL_FROM, EXAMPLE_VALUES.EMAIL_FROM)) {
		return {
			...base,
			status: "Needs setup",
			tone: "warn",
			detail: "EMAIL_FROM is still the example address.",
		};
	}
	if (emailStatus?.lastSentAt && emailStatus.via && emailStatus.via !== "log") {
		return {
			...base,
			cf: emailStatus.via === "smtp" ? "SMTP" : "Email Sending",
			status: "Sending",
			tone: "ok",
			detail: null,
		};
	}
	if (emailStatus?.lastError) {
		return {
			...base,
			status: "Needs setup",
			tone: "warn",
			detail: emailStatus.lastError,
		};
	}
	return {
		...base,
		cf: emailSenders(env).includes("smtp") ? "Email Sending, then SMTP" : base.cf,
		status: "Not tested yet",
		tone: "warn",
		detail: null,
	};
}

function uploadKeysRow(env: AppEnv, r2Status: Stored<"r2.status">): ServiceRow {
	const keys = r2KeyPresence(env);
	return {
		id: "r2keys",
		name: "Upload keys",
		cf: "R2 API token",
		usedFor: "Uploads straight from the browser to R2",
		status: !keys.all
			? "Needs setup"
			: r2Status?.ok
				? "Ready, CORS set"
				: r2Status?.checkedAt
					? "Check failed"
					: "Set, not checked yet",
		tone: !keys.all ? "warn" : r2Status?.ok ? "ok" : r2Status?.checkedAt ? "error" : "warn",
		detail: keys.all
			? (r2Status?.error ?? null)
			: `${[
					!keys.accountId && "R2_ACCOUNT_ID",
					!keys.accessKeyId && "R2_ACCESS_KEY_ID",
					!keys.secretAccessKey && "R2_SECRET_ACCESS_KEY",
				]
					.filter(Boolean)
					.join(", ")} not set.`,
	};
}

const widgetRow = (tutor: SettingValues["tutor"]): HealthRow => ({
	label: "Chatbot widget",
	value: tutor.widgetId ? `Widget ${tutor.widgetId}` : "Not added yet",
	tone: tutor.widgetId ? "ok" : "warn",
});

/** The setup that can hold an academy back, for the Overview: one read, and no health checks. */
export async function getSetupGaps(env: AppEnv, db: Db) {
	const stored = await getSettings(db, ["email.status", "r2.status", "tutor"]);
	return {
		services: [
			emailRow(env, stored["email.status"]),
			uploadKeysRow(env, stored["r2.status"]),
		].filter((s) => s.tone !== "ok"),
		widget: stored.tutor.widgetId ? null : widgetRow(stored.tutor),
	};
}

export async function getServices(env: AppEnv, db: Db): Promise<ServiceRow[]> {
	const [d1, r2, kv, stored] = await Promise.all([
		probe(async () => {
			const found = await env.DB.prepare(
				"SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('users', 'sessions', 'settings')",
			).first<{ n: number }>();
			return found?.n ?? 0;
		}),
		probe(() => env.FILES.head("__academy_probe")),
		probe(() => env.KV.get("__academy_probe")),
		getSettings(db, ["email.status", "r2.status", "video.delivery"]).catch(() => null),
	]);

	const videoDelivery = stored?.["video.delivery"] ?? "r2";
	const tablesReady = d1.ok && (d1.value ?? 0) >= 3;

	return [
		{
			id: "worker",
			name: "App",
			cf: "Worker",
			usedFor: "The academy itself",
			status: "Running",
			tone: "ok",
		},
		{
			id: "d1",
			name: "Database",
			cf: "D1",
			usedFor: "Learners, progress, settings, exams",
			status: tablesReady
				? "Created, tables ready"
				: d1.ok
					? "Tables missing"
					: "Not reachable",
			tone: tablesReady ? "ok" : "error",
			detail: tablesReady
				? null
				: (d1.error ?? "Run the migrations: npm run db:migrate:remote"),
		},
		{
			id: "r2",
			name: "Files",
			cf: "R2",
			usedFor: "Videos, captions, audio, images",
			status: r2.ok ? "Created" : "Not reachable",
			tone: r2.ok ? "ok" : "error",
			detail: r2.ok ? null : (r2.error ?? null),
		},
		uploadKeysRow(env, stored?.["r2.status"]),
		{
			id: "kv",
			name: "Fast settings",
			cf: "KV",
			usedFor: "Theme, menus, cached pages",
			status: kv.ok ? "Created" : "Not reachable",
			tone: kv.ok ? "ok" : "error",
			detail: kv.ok ? null : (kv.error ?? null),
		},
		emailRow(env, stored?.["email.status"]),
		{
			id: "stream",
			name: "Video streaming",
			cf: "Stream",
			usedFor: "Adaptive video, audio tracks",
			status:
				videoDelivery === "stream" && env.STREAM_API_TOKEN
					? "Plays lessons"
					: env.STREAM_API_TOKEN
						? "Token set · R2 plays lessons"
						: "Optional · off",
			tone: videoDelivery === "stream" && env.STREAM_API_TOKEN ? "ok" : "off",
		},
		{
			id: "turnstile",
			name: "Bot check",
			cf: "Turnstile",
			usedFor: "Stops bots on the sign-in form",
			status: turnstileEnabled(env)
				? "On"
				: env.TURNSTILE_SECRET || env.TURNSTILE_SITE_KEY
					? "Needs both keys"
					: "Optional · off",
			tone: turnstileEnabled(env)
				? "ok"
				: env.TURNSTILE_SECRET || env.TURNSTILE_SITE_KEY
					? "warn"
					: "off",
		},
	];
}

export interface EnvRow {
	name: string;
	kind: string;
	what: string;
	set: boolean;
	value: string;
}

/** The "Set at deploy" table. Secret values are never shown. */
export function getEnvRows(env: AppEnv): EnvRow[] {
	const shown = (v: string | undefined, placeholder: boolean) =>
		v ? (placeholder ? `${v} (example value)` : v) : "";
	const rows = [
		{
			name: "ADMIN_EMAIL",
			kind: "Variable · required",
			what: "The first admin. Only this email can finish setup.",
			set: !isPlaceholderEmail(env.ADMIN_EMAIL, EXAMPLE_VALUES.ADMIN_EMAIL),
			value: shown(
				env.ADMIN_EMAIL,
				isPlaceholderEmail(env.ADMIN_EMAIL, EXAMPLE_VALUES.ADMIN_EMAIL),
			),
		},
		{
			name: "SITE_URL",
			kind: "Variable · required",
			what: "Your academy's address, used in emails and certificate links.",
			set: !isPlaceholderSiteUrl(env.SITE_URL),
			value: shown(env.SITE_URL, isPlaceholderSiteUrl(env.SITE_URL)),
		},
		{
			name: "SESSION_SECRET",
			kind: "Secret · made for you",
			what: "Signs sign-in sessions. Changing it signs everyone out.",
			set: signingKeySource(env) === "secret",
			value: signingKeySource(env) === "secret" ? "hidden" : "Using a key kept in D1",
		},
		{
			name: "EMAIL_FROM",
			kind: "Variable · required",
			what: "Sender for sign-in codes and reminders.",
			set: !isPlaceholderEmail(env.EMAIL_FROM, EXAMPLE_VALUES.EMAIL_FROM),
			value: shown(
				env.EMAIL_FROM,
				isPlaceholderEmail(env.EMAIL_FROM, EXAMPLE_VALUES.EMAIL_FROM),
			),
		},
		{
			name: "R2_ACCOUNT_ID",
			kind: "Variable · required for uploads",
			what: "Your Cloudflare account ID, for presigned uploads to R2.",
			set: Boolean(env.R2_ACCOUNT_ID?.trim()),
			value: env.R2_ACCOUNT_ID?.trim() ? `${env.R2_ACCOUNT_ID.trim().slice(0, 6)}…` : "",
		},
		{
			name: "R2_ACCESS_KEY_ID",
			kind: "Secret · required for uploads",
			what: "R2 API token's access key ID. Uploads stay off until it's set.",
			set: Boolean(env.R2_ACCESS_KEY_ID),
			value: env.R2_ACCESS_KEY_ID ? "hidden" : "",
		},
		{
			name: "R2_SECRET_ACCESS_KEY",
			kind: "Secret · required for uploads",
			what: "R2 API token's secret access key.",
			set: Boolean(env.R2_SECRET_ACCESS_KEY),
			value: env.R2_SECRET_ACCESS_KEY ? "hidden" : "",
		},
		{
			name: "SMTP_URL",
			kind: "Secret · optional",
			what: "Cloudflare Email Sending is tried first. SMTP is the fallback if it’s unavailable or fails.",
			set: Boolean(env.SMTP_URL),
			value: env.SMTP_URL ? "hidden" : "Not configured",
		},
		{
			name: "STREAM_API_TOKEN",
			kind: "Secret · optional",
			what: "Lets lessons play from Cloudflare Stream (choose it under Video delivery). Without it, videos play from R2.",
			set: Boolean(env.STREAM_API_TOKEN),
			value: env.STREAM_API_TOKEN ? "hidden" : "",
		},
		{
			name: "CLOUDFLARE_API_TOKEN",
			kind: "Secret · optional",
			what: "Lets the Owner update the academy with one click, in Settings › System.",
			set: Boolean(env.CLOUDFLARE_API_TOKEN),
			value: env.CLOUDFLARE_API_TOKEN ? "hidden" : "",
		},
		{
			name: "TURNSTILE_SITE_KEY",
			kind: "Variable · optional",
			what: "Turnstile's public site key, shown on the sign-in form.",
			set: Boolean(env.TURNSTILE_SITE_KEY),
			value: env.TURNSTILE_SITE_KEY ?? "",
		},
		{
			name: "TURNSTILE_SECRET",
			kind: "Secret · optional",
			what: "Stops bots from requesting sign-in codes.",
			set: Boolean(env.TURNSTILE_SECRET),
			value: env.TURNSTILE_SECRET ? "hidden" : "",
		},
	];
	// No use to anyone while this build knows no key that signs releases.
	return RELEASE_KEYS.length ? rows : rows.filter((r) => r.name !== "CLOUDFLARE_API_TOKEN");
}

export interface SetupVariable {
	name: string;
	secret: boolean;
	need: "required" | "uploads" | "optional";
	what: string;
	state: "set" | "example" | "missing";
}

/**
 * The same variables for the setup wizard. It's open to anyone until setup is finished, so it
 * says which ones are set and never their values. SESSION_SECRET is made by the deploy.
 */
export function getSetupVariables(env: AppEnv): SetupVariable[] {
	return getEnvRows(env)
		.filter((row) => row.name !== "SESSION_SECRET")
		.map((row) => ({
			name: row.name,
			secret: row.kind.startsWith("Secret"),
			need: row.kind.endsWith("uploads")
				? "uploads"
				: row.kind.endsWith("optional")
					? "optional"
					: "required",
			what: row.what,
			state: row.set ? "set" : row.value.endsWith("(example value)") ? "example" : "missing",
		}));
}

export interface HealthRow {
	label: string;
	value: string;
	tone: Tone;
}

export async function getHealth(env: AppEnv, db: Db): Promise<HealthRow[]> {
	const [applied, stored, lastJob] = await Promise.all([
		env.DB.prepare("SELECT COUNT(*) AS n FROM d1_migrations")
			.first<{ n: number }>()
			.then((r) => r?.n ?? 0)
			.catch(() => -1),
		getSettings(db, ["email.status", "tutor"]),
		db.select().from(jobRuns).orderBy(desc(jobRuns.startedAt)).get(),
	]);
	const email = stored["email.status"];
	const ago = (ms: number) => {
		const min = Math.round((Date.now() - ms) / 60000);
		if (min < 1) return "just now";
		if (min < 60) return `${min} min ago`;
		const h = Math.round(min / 60);
		return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
	};
	const site = (() => {
		try {
			return new URL(env.SITE_URL);
		} catch {
			return null;
		}
	})();
	return [
		{
			label: "Database tables up to date",
			value:
				applied < 0
					? "Migrations table missing"
					: applied >= BUNDLED_MIGRATIONS
						? `v${APP_VERSION} · ${applied} migrations`
						: `${applied} of ${BUNDLED_MIGRATIONS} migrations applied`,
			tone: applied >= BUNDLED_MIGRATIONS ? "ok" : "error",
		},
		{
			label: "Last sign-in code delivered",
			value: email.lastSentAt
				? `${ago(email.lastSentAt)} · ${email.via === "smtp" ? "SMTP" : "Email Sending"}`
				: email.via === "log"
					? "Codes go to the Worker's logs"
					: "None yet",
			tone: email.lastSentAt ? "ok" : "warn",
		},
		widgetRow(stored.tutor),
		{
			label: "Hourly jobs",
			value: lastJob ? `Last queued ${ago(lastJob.startedAt.getTime())}` : "Not run yet",
			tone: lastJob ? (lastJob.status === "failed" ? "error" : "ok") : "warn",
		},
		{
			label: "Custom domain and HTTPS",
			value: site ? site.host : "SITE_URL isn't a valid address",
			tone:
				site &&
				site.protocol === "https:" &&
				!site.hostname.endsWith("workers.dev") &&
				!isPlaceholderSiteUrl(env.SITE_URL)
					? "ok"
					: "warn",
		},
	];
}

import { eq, inArray } from "drizzle-orm";
import { settings } from "../../db/schema";
import type { Db } from "../db";
import { DEFAULT_BRAND, type EmailBrand, INACTIVE_DAYS } from "./email-model";
import type { Theme } from "./theme";

export type Template = "classic" | "editorial" | "studio";
export type AccessMode = "public" | "email" | "invite";

/** Every setting the admin can change, with its type and default. */
export interface SettingValues {
	"setup.completedAt": number | null;
	academy: { name: string; contactEmail: string; timeZone: string };
	"appearance.template": Template;
	/** The published look: template, colors, header, footer, menus, custom code. Null: the template's. */
	"appearance.theme": Theme | null;
	"branding.logoKey": string | null;
	/** Used on dark backgrounds (the Studio template, dark footers). */
	"branding.logoDarkKey": string | null;
	"branding.faviconKey": string | null;
	/** Addresses that pages had before, and the page each one now leads to. */
	"pages.redirects": Record<string, string>;
	/** Addresses that courses had before, and the course each one belongs to. */
	"courses.redirects": Record<string, string>;
	/** When images uploaded before the asset library were added to it. */
	"assets.importedAt": number | null;
	/** Let code components run scripts (Owner only, in System). Still sandboxed. */
	"components.scripts": boolean;
	"access.mode": AccessMode;
	notifications: { upload: boolean; missing: boolean; weekly: boolean };
	tutor: {
		widgetId: string | null;
		/** Send the lesson, chapter, time and language with each question. */
		sendContext: boolean;
	};
	/** What a learner gets when a video has no audio in their language. */
	"languages.fallback": "captions" | "hide" | "original";
	"languages.options": { matchBrowser: boolean; keepProgress: boolean };
	"email.status": {
		via: "email-sending" | "smtp" | "log" | null;
		lastSentAt: number | null;
		lastError: string | null;
		lastErrorAt: number | null;
	};
	/** The look every email shares: colors, logo and footer. */
	"emails.brand": EmailBrand;
	/** Days without a visit before the inactivity reminder. */
	"emails.options": { inactiveDays: number };
	"r2.status": {
		checkedAt: number | null;
		ok: boolean;
		error: string | null;
		corsOrigin: string | null;
	};
	/** Where lessons play from: R2 (the uploaded MP4) or Cloudflare Stream (adaptive HLS). */
	"video.delivery": "r2" | "stream";
	/**
	 * Cloudflare Stream: the account, the key that signs playback tokens, the customer host that
	 * serves them, and the last check. Holds a private key, so it's never exported.
	 */
	"video.stream": {
		accountId: string | null;
		keyId: string | null;
		/** The signing key's JWK, base64-encoded as Stream returns it. */
		jwk: string | null;
		/** customer-<code>.cloudflarestream.com, learned from the first video that's ready. */
		customerHost: string | null;
		checkedAt: number | null;
		ok: boolean;
		error: string | null;
	};
	/** The last check of CLOUDFLARE_API_TOKEN, for one-click updates. Never the token itself. */
	"update.token": {
		/** When a check was queued that hasn't answered yet. */
		checking: number | null;
		checkedAt: number | null;
		error: string | null;
		/** The Worker it can update. */
		worker: string | null;
	};
	/** Stands in for SESSION_SECRET until it is set as a Worker secret. */
	"auth.fallbackSecret": string | null;
	/** The academy's certificate design (see server/certificates/design.ts). Courses can override it. */
	"certificates.design": Record<string, unknown> | null;
	/** The "Before your call" page. Empty text uses the built-in wording in each language. */
	beforeCall: {
		/** The course whose videos are the pre-call primer. */
		courseId: string | null;
		headline: Record<string, string>;
		intro: Record<string, string>;
		/** Topics the invitee can ask the host to focus on. */
		topics: string[];
		/** What the call covers: "0–5", "Your goals", "What you want the agent to handle." */
		agenda: { time: string; title: string; detail: string }[];
		hostName: string;
		hostRole: string;
	};
	/** Calendly and Cal.com send booked calls here, and each invitee gets a personal link. */
	booking: {
		/** Part of the webhook URL, so random posts are turned away. */
		token: string | null;
		calendlySigningKey: string;
		calSecret: string;
		/** Email each invitee their personal link (needs working email). */
		emailInvitees: boolean;
	};
	/** Learner events sent on to a webhook every hour (signed_up, video_completed and so on). */
	"events.webhook": { url: string; secret: string; enabled: boolean; cursor: number };
}

export type SettingKey = keyof SettingValues;

export const SETTING_DEFAULTS: SettingValues = {
	"setup.completedAt": null,
	academy: { name: "YourGPT Academy", contactEmail: "", timeZone: "UTC" },
	"appearance.template": "classic",
	"appearance.theme": null,
	"branding.logoKey": null,
	"branding.logoDarkKey": null,
	"branding.faviconKey": null,
	"pages.redirects": {},
	"courses.redirects": {},
	"assets.importedAt": null,
	"components.scripts": false,
	"access.mode": "public",
	notifications: { upload: true, missing: true, weekly: false },
	tutor: {
		widgetId: null,
		sendContext: true,
	},
	"languages.fallback": "captions",
	"languages.options": { matchBrowser: true, keepProgress: true },
	"email.status": { via: null, lastSentAt: null, lastError: null, lastErrorAt: null },
	"emails.brand": DEFAULT_BRAND,
	"emails.options": { inactiveDays: INACTIVE_DAYS.default },
	"r2.status": { checkedAt: null, ok: false, error: null, corsOrigin: null },
	"video.delivery": "r2",
	"video.stream": {
		accountId: null,
		keyId: null,
		jwk: null,
		customerHost: null,
		checkedAt: null,
		ok: false,
		error: null,
	},
	"update.token": { checking: null, checkedAt: null, error: null, worker: null },
	"auth.fallbackSecret": null,
	"certificates.design": null,
	beforeCall: {
		courseId: null,
		headline: {},
		intro: {},
		topics: [],
		agenda: [],
		hostName: "",
		hostRole: "",
	},
	booking: { token: null, calendlySigningKey: "", calSecret: "", emailInvitees: true },
	"events.webhook": { url: "", secret: "", enabled: false, cursor: 0 },
};

export async function getSetting<K extends SettingKey>(db: Db, key: K): Promise<SettingValues[K]> {
	const row = await db.select().from(settings).where(eq(settings.key, key)).get();
	if (!row) return SETTING_DEFAULTS[key];
	const def = SETTING_DEFAULTS[key];
	if (
		def &&
		typeof def === "object" &&
		!Array.isArray(def) &&
		row.value &&
		typeof row.value === "object"
	) {
		return { ...def, ...(row.value as object) } as SettingValues[K];
	}
	return row.value as SettingValues[K];
}

export async function getSettings<K extends SettingKey>(
	db: Db,
	keys: K[],
): Promise<Pick<SettingValues, K>> {
	const rows = await db.select().from(settings).where(inArray(settings.key, keys)).all();
	const out = {} as Pick<SettingValues, K>;
	for (const key of keys) {
		const row = rows.find((r) => r.key === key);
		const def = SETTING_DEFAULTS[key];
		if (!row) out[key] = def;
		else if (
			def &&
			typeof def === "object" &&
			!Array.isArray(def) &&
			row.value &&
			typeof row.value === "object"
		)
			out[key] = { ...def, ...(row.value as object) } as SettingValues[K];
		else out[key] = row.value as SettingValues[K];
	}
	return out;
}

export async function setSetting<K extends SettingKey>(
	db: Db,
	key: K,
	value: SettingValues[K],
	updatedBy?: string | null,
): Promise<void> {
	await db
		.insert(settings)
		.values({ key, value, updatedBy: updatedBy ?? null })
		.onConflictDoUpdate({
			target: settings.key,
			set: { value, updatedBy: updatedBy ?? null, updatedAt: new Date() },
		});
}

/** Inserts only when the key is absent; returns the stored value either way. */
export async function setSettingIfAbsent<K extends SettingKey>(
	db: Db,
	key: K,
	value: SettingValues[K],
): Promise<SettingValues[K]> {
	await db.insert(settings).values({ key, value }).onConflictDoNothing();
	return getSetting(db, key);
}

export async function isSetupComplete(db: Db): Promise<boolean> {
	return Boolean(await getSetting(db, "setup.completedAt"));
}

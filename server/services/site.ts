import { asc } from "drizzle-orm";
import { languages } from "../../db/schema";
import { FALLBACK_LOCALE, isLocale, LOCALES, type Locale } from "../../locales";
import type { Db } from "../db";
import { getSettings, type Template } from "../lib/settings";

export interface SiteInfo {
	setupComplete: boolean;
	academyName: string;
	contactEmail: string;
	template: Template;
	logoUrl: string | null;
	/** For dark backgrounds; falls back to the logo. */
	logoDarkUrl: string | null;
	faviconUrl: string | null;
	/** The YourGPT chatbot that is the tutor, and whether it gets session data. */
	tutor: { widgetId: string | null; sendContext: boolean };
	/** Languages learners can pick, default first. */
	locales: Locale[];
	defaultLocale: Locale;
}

/** The academy's public basics, read on every page. */
export async function getSiteInfo(db: Db): Promise<SiteInfo> {
	const [stored, langs] = await Promise.all([
		getSettings(db, [
			"setup.completedAt",
			"academy",
			"appearance.template",
			"branding.logoKey",
			"branding.logoDarkKey",
			"branding.faviconKey",
			"tutor",
		]),
		db.select().from(languages).orderBy(asc(languages.position)).all(),
	]);
	const enabled = langs.filter((l) => l.enabled && isLocale(l.code));
	const def = enabled.find((l) => l.isDefault)?.code;
	const defaultLocale: Locale = isLocale(def) ? def : FALLBACK_LOCALE;
	const locales: Locale[] = enabled.length
		? [
				defaultLocale,
				...enabled.map((l) => l.code as Locale).filter((c) => c !== defaultLocale),
			]
		: LOCALES;
	const logoKey = stored["branding.logoKey"];
	return {
		setupComplete: Boolean(stored["setup.completedAt"]),
		academyName: stored.academy.name,
		contactEmail: stored.academy.contactEmail,
		template: stored["appearance.template"],
		logoUrl: logoKey ? `/files/${logoKey}` : null,
		logoDarkUrl: stored["branding.logoDarkKey"]
			? `/files/${stored["branding.logoDarkKey"]}`
			: logoKey
				? `/files/${logoKey}`
				: null,
		faviconUrl: stored["branding.faviconKey"]
			? `/files/${stored["branding.faviconKey"]}`
			: null,
		tutor: {
			widgetId: stored.tutor.widgetId,
			sendContext: stored.tutor.sendContext,
		},
		locales,
		defaultLocale,
	};
}

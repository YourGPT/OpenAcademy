import type { Db } from "../db";
import {
	type AppEnv,
	EXAMPLE_VALUES,
	isPlaceholderEmail,
	normalizeEmail,
	siteOrigin,
} from "../env";
import { maskEmail } from "../lib/email";
import { r2KeyPresence } from "../lib/r2";
import type { CurrentSession } from "../lib/session";
import { getSettings, isSetupComplete } from "../lib/settings";
import { getSiteInfo } from "./site";
import { getServices } from "./status";

/** Everything the setup wizard shows. The admin's address is masked until they confirm it. */
export async function getSetupState(
	env: AppEnv,
	db: Db,
	session: CurrentSession | null,
	request: Request,
) {
	const isOwner = session?.user.role === "owner";
	const adminEmail = normalizeEmail(env.ADMIN_EMAIL ?? "");
	const [complete, services, site, stored] = await Promise.all([
		isSetupComplete(db),
		getServices(env, db),
		getSiteInfo(db),
		getSettings(db, ["tutor", "r2.status"]),
	]);
	return {
		complete,
		ownerSignedIn: isOwner,
		adminEmail: isOwner ? adminEmail : maskEmail(adminEmail),
		adminEmailIsExample: isPlaceholderEmail(env.ADMIN_EMAIL, EXAMPLE_VALUES.ADMIN_EMAIL),
		emailFrom: env.EMAIL_FROM,
		siteOrigin: siteOrigin(env, request),
		services,
		r2Keys: r2KeyPresence(env),
		r2Status: stored["r2.status"],
		academy: {
			name: site.academyName,
			template: site.template,
			logoUrl: site.logoUrl,
			locales: site.locales,
			defaultLocale: site.defaultLocale,
		},
		tutor: {
			widgetId: stored.tutor.widgetId,
			widgetCode: isOwner ? stored.tutor.widgetCode : null,
		},
	};
}

export type SetupState = Awaited<ReturnType<typeof getSetupState>>;

import { type Locale, localeDir } from "@locales/index";
import { getAppContext } from "@server/context";
import { siteOrigin } from "@server/env";
import { defaultEmail, EMAIL_TEXTS } from "@server/lib/email-defaults";
import { emailDef, isEmailKind } from "@server/lib/email-model";
import { can } from "@server/lib/permissions";
import { getSetting } from "@server/lib/settings";
import { emailLogo, emailOn, savedEmail } from "@server/services/emails";
import { data } from "react-router";
import { EmailEditor } from "@/components/admin/email-editor";
import type { Route } from "./+types/email-editor";

export async function loader({ params, request, context }: Route.LoaderArgs) {
	const { db, env, session, site } = getAppContext(context);
	if (!can(session?.user.role, "emails.edit")) throw data(null, { status: 403 });
	const kind = params.kind;
	if (!isEmailKind(kind)) throw data(null, { status: 404 });
	const [saved, brand, enabled] = await Promise.all([
		savedEmail(db, kind),
		getSetting(db, "emails.brand"),
		emailOn(db, kind),
	]);
	const locales = site.locales as Locale[];
	return {
		kind,
		saved,
		builtIn: defaultEmail(kind),
		brand,
		enabled,
		logo: emailLogo(site),
		academy: site.academyName,
		origin: siteOrigin(env, request),
		me: session!.user.email,
		defaultLocale: site.defaultLocale as Locale,
		languages: locales.map((code) => ({
			code,
			dir: localeDir(code),
			...EMAIL_TEXTS[code].shared,
		})),
	};
}

export function meta({ params }: Route.MetaArgs) {
	const name = isEmailKind(params.kind) ? emailDef(params.kind).name : "Email";
	return [{ title: `${name} · Emails` }, { name: "robots", content: "noindex" }];
}

export default function EmailEditorRoute({ loaderData }: Route.ComponentProps) {
	return <EmailEditor key={loaderData.kind} {...loaderData} />;
}

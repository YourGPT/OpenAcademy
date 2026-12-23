import { getAppContext } from "@server/context";
import { can } from "@server/lib/permissions";
import { data } from "react-router";
import { SETTINGS_SECTIONS } from "@/components/admin/nav";
import { ComingLater } from "@/components/admin/shell";
import type { Route } from "./+types/later";

export function loader({ params, context }: Route.LoaderArgs) {
	const { session } = getAppContext(context);
	const section = SETTINGS_SECTIONS.find((s) => s.slug === params.section && s.arrives);
	if (!section) throw data(null, { status: 404 });
	if (!section.permissions.some((p) => can(session?.user.role, p)))
		throw data(null, { status: 403 });
	return { slug: section.slug };
}

export default function SettingsLater({ loaderData }: Route.ComponentProps) {
	const section = SETTINGS_SECTIONS.find((s) => s.slug === loaderData.slug)!;
	return <ComingLater section={section} />;
}

import { getAppContext } from "@server/context";
import { can } from "@server/lib/permissions";
import { data } from "react-router";
import { ADMIN_SECTIONS } from "@/components/admin/nav";
import { AdminHeader, ComingLater } from "@/components/admin/shell";
import type { Route } from "./+types/later";

export function loader({ params, context }: Route.LoaderArgs) {
	const { session } = getAppContext(context);
	const section = ADMIN_SECTIONS.find((s) => s.slug === params.section && s.arrives);
	if (!section) throw data(null, { status: 404 });
	if (!section.permissions.some((p) => can(session?.user.role, p)))
		throw data(null, { status: 403 });
	return { slug: section.slug };
}

export default function Later({ loaderData }: Route.ComponentProps) {
	const section = ADMIN_SECTIONS.find((s) => s.slug === loaderData.slug)!;
	return (
		<>
			<AdminHeader crumbs={[{ label: section.label }]} />
			<main className="flex flex-col gap-6 px-8 pb-12 pt-7 max-sm:px-4">
				<h1 className="m-0 text-2xl font-semibold tracking-[-0.02em]">{section.label}</h1>
				<ComingLater section={section} />
			</main>
		</>
	);
}

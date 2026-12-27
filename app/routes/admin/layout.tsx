import { getAppContext } from "@server/context";
import { can } from "@server/lib/permissions";
import { data, Outlet, redirect } from "react-router";
import { PageOrSkeleton } from "@/components/admin/loading";
import { AdminShell } from "@/components/admin/shell";
import { pagePath } from "@/lib/paths";
import type { Route } from "./+types/layout";

export async function loader({ request, context }: Route.LoaderArgs) {
	const { session, site } = getAppContext(context);
	if (!site.setupComplete) throw redirect("/setup");
	if (!session) {
		const path = pagePath(new URL(request.url).pathname);
		throw redirect(`/sign-in?next=${encodeURIComponent(path)}`);
	}
	// Learners have no role, so they can't open the admin.
	if (!can(session.user.role, "admin.access")) throw data(null, { status: 403 });
	return { user: session.user, academyName: site.academyName, logoUrl: site.logoUrl };
}

export function meta({ loaderData }: Route.MetaArgs) {
	return [
		{ title: `Admin · ${loaderData?.academyName ?? "Academy"}` },
		{ name: "robots", content: "noindex" },
	];
}

export default function AdminLayout({ loaderData }: Route.ComponentProps) {
	return (
		<AdminShell
			user={loaderData.user}
			academyName={loaderData.academyName}
			logoUrl={loaderData.logoUrl}
		>
			<PageOrSkeleton frame="admin">
				<Outlet />
			</PageOrSkeleton>
		</AdminShell>
	);
}

import { getAppContext } from "@server/context";
import { can } from "@server/lib/permissions";
import { data, Outlet, redirect } from "react-router";
import { pagePath } from "@/lib/paths";
import type { Route } from "./+types/editor-layout";

/** The full-screen editors (Appearance, the page builder, the component editor): team only. */
export async function loader({ request, context }: Route.LoaderArgs) {
	const { session, site } = getAppContext(context);
	if (!site.setupComplete) throw redirect("/setup");
	if (!session) {
		const path = pagePath(new URL(request.url).pathname);
		throw redirect(`/sign-in?next=${encodeURIComponent(path)}`);
	}
	if (!can(session.user.role, "admin.access")) throw data(null, { status: 403 });
	return null;
}

export function meta() {
	return [{ name: "robots", content: "noindex" }];
}

export default function EditorLayout() {
	return <Outlet />;
}

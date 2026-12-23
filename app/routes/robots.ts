import { getAppContext } from "@server/context";
import { siteOrigin } from "@server/env";
import type { Route } from "./+types/robots";

export function loader({ request, context }: Route.LoaderArgs) {
	const { env } = getAppContext(context);
	const origin = siteOrigin(env, request);
	const body = [
		"User-agent: *",
		"Disallow: /admin",
		"Disallow: /setup",
		"Disallow: /api/",
		"",
		`Sitemap: ${origin}/sitemap.xml`,
		"",
	].join("\n");
	return new Response(body, { headers: { "content-type": "text/plain; charset=utf-8" } });
}

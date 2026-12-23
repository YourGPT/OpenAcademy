import type { Config } from "@react-router/dev/config";

export default {
	appDirectory: "app",
	// Pages render on the server (for search engines and link previews), then hydrate.
	ssr: true,
} satisfies Config;

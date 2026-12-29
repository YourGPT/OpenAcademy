declare namespace Cloudflare {
	interface Env {
		TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
		TEST_RELEASE_KEY: JsonWebKey;
		CLOUDFLARE_API_TOKEN: string;
		EMPTY_DB: D1Database;
	}
	interface GlobalProps {
		mainModule: typeof import("./worker");
	}
}

// Builds the files that an academy downloads when its Owner presses "Update now":
//
//   manifest.json   what's in the release: checksums, database migrations, bindings, schedule
//   worker.json     the Worker's modules, ready to send to Cloudflare
//   assets.bin      the static files, one after the other, ready to send to Cloudflare
//
// The files are Base64 already, so the academy only passes them on. It has little CPU time.
// `.github/workflows/release.yml` runs this for each tag. Try it with `npm run release:package`.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hashHistory, hashSource } from "./source-hash.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

/** Raised when an older academy couldn't read the manifest. It then says to update through GitHub. */
export const FORMAT = 1;

/** What the update's API token has to be allowed to do. */
const PERMISSIONS = ["workers_scripts:edit"];

const TYPES = {
	".css": "text/css; charset=utf-8",
	".html": "text/html; charset=utf-8",
	".ico": "image/vnd.microsoft.icon",
	".jpg": "image/jpeg",
	".js": "text/javascript; charset=utf-8",
	".json": "application/json",
	".mjs": "text/javascript; charset=utf-8",
	".mp4": "video/mp4",
	".png": "image/png",
	".svg": "image/svg+xml",
	".txt": "text/plain; charset=utf-8",
	".wasm": "application/wasm",
	".webmanifest": "application/manifest+json",
	".webp": "image/webp",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".xml": "text/xml; charset=utf-8",
};

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** One statement each, as drizzle-kit separates them. */
export function readMigrations(dir = join(root, "db/migrations")) {
	return readdirSync(dir)
		.filter((name) => name.endsWith(".sql"))
		.sort()
		.map((name) => ({
			name,
			statements: readFileSync(join(dir, name), "utf8")
				.split("--> statement-breakpoint")
				.map((s) => s.trim())
				.filter(Boolean),
		}));
}

/** Every static file, except the ones that `.assetsignore` names. */
export function packAssets(dir) {
	const ignoreFile = join(dir, ".assetsignore");
	const ignored = new Set([".assetsignore"]);
	if (existsSync(ignoreFile)) {
		for (const line of readFileSync(ignoreFile, "utf8")
			.split("\n")
			.map((l) => l.trim())) {
			if (!line || line.startsWith("#")) continue;
			if (/[*!/?[\]]/.test(line))
				throw new Error(`Can't read this .assetsignore line: ${line}`);
			ignored.add(line);
		}
	}
	const list = [];
	const parts = [];
	let offset = 0;
	const names = readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && !ignored.has(entry.name))
		.map((entry) => join(entry.parentPath, entry.name).slice(dir.length).replaceAll("\\", "/"))
		.map((path) => (path.startsWith("/") ? path : `/${path}`))
		.sort();
	for (const path of names) {
		// These set headers and redirects, and go to Cloudflare in another way.
		if (path === "/_headers" || path === "/_redirects")
			throw new Error(`One-click updates don't support ${path} yet.`);
		const ext = extname(path);
		const type = TYPES[ext];
		if (!type)
			throw new Error(
				`Add the content type of ${ext || path} to scripts/release/package.mjs.`,
			);
		const content = readFileSync(join(dir, path));
		const encoded = Buffer.from(content.toString("base64"), "latin1");
		// Cloudflare asks for 32 hex characters that change with the content and its type.
		const hash = sha256(Buffer.concat([content, Buffer.from(ext)])).slice(0, 32);
		list.push({ path, hash, size: content.length, type, offset, length: encoded.length });
		parts.push(encoded);
		offset += encoded.length;
	}
	return { list, data: Buffer.concat(parts) };
}

/** The upload that `wrangler deploy` would send: its settings, and the Worker's modules. */
export async function readBundle(bundle) {
	const boundary = /^--([^\r\n]+)\r?\n/.exec(bundle.subarray(0, 200).toString("latin1"))?.[1];
	if (!boundary) throw new Error("Wrangler wrote a bundle this script can't read.");
	const form = await new Response(bundle, {
		headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
	}).formData();
	const metadata = JSON.parse(await textOf(form.get("metadata")));
	const modules = [];
	for (const [name, part] of form) {
		// Source maps would double the size, and only make error traces easier to read.
		if (name === "metadata" || typeof part === "string") continue;
		if (part.type === "application/source-map") continue;
		modules.push({
			name,
			content_type: part.type,
			content_base64: Buffer.from(await part.arrayBuffer()).toString("base64"),
		});
	}
	if (!modules.some((m) => m.name === metadata.main_module))
		throw new Error("The Worker's main module is missing from the bundle.");
	return { metadata, modules };
}

const textOf = async (part) => (typeof part === "string" ? part : part.text());

/** What the Worker needs from Cloudflare, by the names Cloudflare's API uses. */
export function describeBindings(metadata, config) {
	const inherited = new Map([
		...(config.kv_namespaces ?? []).map((b) => [b.binding, "kv_namespace"]),
		...(config.d1_databases ?? []).map((b) => [b.binding, "d1"]),
		...(config.r2_buckets ?? []).map((b) => [b.binding, "r2_bucket"]),
	]);
	return metadata.bindings.map((b) => {
		const type = b.type === "inherit" ? inherited.get(b.name) : b.type;
		if (!type) throw new Error(`Can't tell what the binding ${b.name} is.`);
		return type === "plain_text"
			? { name: b.name, type, text: b.text }
			: { name: b.name, type };
	});
}

/** The job queue's settings. The academy knows its own queue's name. */
export function describeConsumer(config) {
	const consumers = config.queues?.consumers ?? [];
	if (consumers.length !== 1) throw new Error("One-click updates expect one queue consumer.");
	const c = consumers[0];
	const settings = {
		batch_size: c.max_batch_size,
		max_retries: c.max_retries,
		max_wait_time_ms:
			c.max_batch_timeout === undefined ? undefined : c.max_batch_timeout * 1000,
		max_concurrency: c.max_concurrency,
		retry_delay: c.retry_delay,
	};
	return Object.fromEntries(Object.entries(settings).filter(([, v]) => v !== undefined));
}

/**
 * @param {{ version: string, sources: string[], bundle: Buffer, config: any,
 *   assetsDir: string, migrations: { name: string, statements: string[] }[] }} input
 */
export async function buildRelease(input) {
	const { metadata, modules } = await readBundle(input.bundle);
	if (metadata.migrations || metadata.exports)
		throw new Error("One-click updates don't support Durable Objects yet.");
	const worker = Buffer.from(JSON.stringify(modules));
	const assets = packAssets(input.assetsDir);
	const manifest = {
		format: FORMAT,
		repo: "YourGPT/OpenAcademy",
		version: input.version,
		permissions: PERMISSIONS,
		worker: {
			file: "worker.json",
			size: worker.length,
			sha256: sha256(worker),
			mainModule: metadata.main_module,
			compatibilityDate: metadata.compatibility_date,
			compatibilityFlags: metadata.compatibility_flags ?? [],
		},
		assets: {
			file: "assets.bin",
			size: assets.data.length,
			sha256: sha256(assets.data),
			config: metadata.assets?.config ?? {},
			list: assets.list,
		},
		bindings: describeBindings(metadata, input.config),
		crons: input.config.triggers?.crons ?? [],
		consumer: describeConsumer(input.config),
		migrations: input.migrations,
		sources: input.sources,
	};
	return { manifest: Buffer.from(JSON.stringify(manifest)), worker, assets: assets.data };
}

async function main() {
	const out = join(root, "release");
	const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
	const tag = process.env.RELEASE_TAG;
	if (tag && tag !== `v${version}`)
		throw new Error(`The tag is ${tag}, but package.json says ${version}.`);

	const sources = hashHistory();
	if (!sources.includes(hashSource()))
		throw new Error("Commit your changes first, or academies would look customized.");

	const env = { ...process.env, ACADEMY_RELEASE: "1" };
	execFileSync("npm", ["run", "build"], { cwd: root, stdio: "inherit", env });
	const temp = mkdtempSync(join(tmpdir(), "academy-release-"));
	try {
		const bundle = join(temp, "bundle");
		execFileSync("npx", ["wrangler", "deploy", "--dry-run", "--outfile", bundle], {
			cwd: root,
			stdio: "inherit",
			env,
		});
		const release = await buildRelease({
			version,
			sources,
			bundle: readFileSync(bundle),
			config: JSON.parse(readFileSync(join(root, "build/server/wrangler.json"), "utf8")),
			assetsDir: join(root, "build/client"),
			migrations: readMigrations(),
		});
		rmSync(out, { recursive: true, force: true });
		mkdirSync(out);
		writeFileSync(join(out, "manifest.json"), release.manifest);
		writeFileSync(join(out, "worker.json"), release.worker);
		writeFileSync(join(out, "assets.bin"), release.assets);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
	console.log(`Wrote the files of ${version} to release/. They aren't signed yet.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
	await main();
}

/**
 * A release's files on GitHub. The manifest is signed, and lists the SHA-256 of the others, so
 * nothing is installed that a maintainer didn't sign (scripts/release/).
 */
import { type AppEnv, RELEASE_KEYS } from "../env";
import { UpdateError } from "./cloudflare";
import { fromBase64, toHex } from "./crypto";

/** Where releases are published. Copies check this repo for newer versions, and use no other. */
export const UPSTREAM_REPO = "YourGPT/OpenAcademy";

/** The newest manifest format this version can read. */
const FORMAT = 1;
/** What this version can check a token for. A release that needs more has to go through GitHub. */
const KNOWN_PERMISSIONS = ["workers_scripts:edit"];

interface ReleaseFile {
	file: string;
	size: number;
	sha256: string;
}

export interface ReleaseManifest {
	format: number;
	repo: string;
	version: string;
	permissions: string[];
	/** Its modules as JSON, ready for Cloudflare. */
	worker: ReleaseFile & {
		mainModule: string;
		compatibilityDate: string;
		compatibilityFlags: string[];
	};
	/** Every static file in Base64, one after the other. */
	assets: ReleaseFile & {
		config: Record<string, unknown>;
		list: {
			path: string;
			hash: string;
			size: number;
			type: string;
			offset: number;
			length: number;
		}[];
	};
	bindings: { name: string; type: string; text?: string }[];
	crons: string[];
	/** The job queue's settings, by the names Cloudflare's API uses. */
	consumer: Record<string, number>;
	migrations: { name: string; statements: string[] }[];
	/** Fingerprints of the official code up to this release. */
	sources: string[];
}

export type ReleaseCheck =
	| { state: "ready"; manifest: ReleaseManifest }
	/** The release has no files for one-click updates, or not yet. */
	| { state: "no-files" }
	/** The signature isn't from a key this academy knows. */
	| { state: "unsigned" }
	/** Made for a newer updater than this one. */
	| { state: "unsupported" };

const releaseUrl = (version: string, file: string) =>
	`https://github.com/${UPSTREAM_REPO}/releases/download/v${version}/${file}`;

const folder = (version: string) => `_updates/${version}/`;

async function isSigned(manifest: ArrayBuffer, signature: string): Promise<boolean> {
	for (const text of RELEASE_KEYS) {
		const key = await crypto.subtle.importKey("raw", fromBase64(text), "Ed25519", false, [
			"verify",
		]);
		try {
			const bytes = fromBase64(signature.trim());
			if (await crypto.subtle.verify("Ed25519", key, bytes, manifest)) return true;
		} catch {
			// Not even the shape of a signature.
			return false;
		}
	}
	return false;
}

/** Reads a manifest, trusting nothing in it before its signature is checked. */
async function open(
	version: string,
	manifest: ArrayBuffer,
	signature: string,
): Promise<ReleaseCheck> {
	if (!(await isSigned(manifest, signature))) return { state: "unsigned" };
	const parsed = JSON.parse(new TextDecoder().decode(manifest)) as ReleaseManifest;
	// Signed, but for another version: someone swapped the files of two releases.
	if (parsed.repo !== UPSTREAM_REPO || parsed.version !== version) return { state: "unsigned" };
	if (
		parsed.format !== FORMAT ||
		parsed.permissions.some((permission) => !KNOWN_PERMISSIONS.includes(permission))
	)
		return { state: "unsupported" };
	return { state: "ready", manifest: parsed };
}

async function get(url: string, timeoutMs: number): Promise<Response> {
	return fetch(url, {
		headers: { "user-agent": "yourgpt-academy" },
		signal: AbortSignal.timeout(timeoutMs),
	});
}

/** Downloads a release's manifest and checks it. Throws when GitHub can't be reached. */
export async function checkRelease(
	version: string,
	timeoutMs = 4000,
	save?: (manifest: ArrayBuffer, signature: string) => Promise<unknown>,
): Promise<ReleaseCheck> {
	const [manifest, signature] = await Promise.all([
		get(releaseUrl(version, "manifest.json"), timeoutMs),
		get(releaseUrl(version, "manifest.json.sig"), timeoutMs),
	]);
	if (manifest.status === 404 || signature.status === 404) return { state: "no-files" };
	if (!manifest.ok || !signature.ok)
		throw new Error(`GitHub answered ${manifest.ok ? signature.status : manifest.status}.`);
	const [bytes, text] = [await manifest.arrayBuffer(), await signature.text()];
	const checked = await open(version, bytes, text);
	if (checked.state === "ready") await save?.(bytes, text);
	return checked;
}

const PROBLEMS: Record<Exclude<ReleaseCheck["state"], "ready">, string> = {
	"no-files": "This release has no files for one-click updates yet. Try again in a few minutes.",
	unsigned:
		"The release's signature doesn't match, so nothing was installed. Please open an issue in YourGPT/OpenAcademy on GitHub.",
	unsupported: "This release can't be installed with one click. Update through GitHub.",
};

/**
 * The manifest for an update. Each step reads the saved copy, and checks its signature again. The
 * first step gets a `fresh` one, in case a maintainer replaced the release's files.
 */
export async function loadManifest(
	env: AppEnv,
	version: string,
	fresh = false,
): Promise<ReleaseManifest> {
	const key = `${folder(version)}manifest.json`;
	const [manifest, signature] = fresh
		? []
		: await Promise.all([env.FILES.get(key), env.FILES.get(`${key}.sig`)]);
	let checked: ReleaseCheck | null =
		manifest && signature
			? await open(version, await manifest.arrayBuffer(), await signature.text())
			: null;
	if (checked?.state !== "ready")
		checked = await checkRelease(version, 30_000, (bytes, text) =>
			Promise.all([env.FILES.put(key, bytes), env.FILES.put(`${key}.sig`, text)]),
		);
	if (checked.state !== "ready") throw new UpdateError(PROBLEMS[checked.state]);
	return checked.manifest;
}

const isComplete = (object: R2Object, file: ReleaseFile) =>
	object.size === file.size &&
	object.checksums.sha256 !== undefined &&
	toHex(object.checksums.sha256) === file.sha256;

/** Copies one of the release's files to R2, which refuses it if the checksum is wrong. */
export async function downloadFile(env: AppEnv, version: string, file: ReleaseFile): Promise<void> {
	const key = `${folder(version)}${file.file}`;
	const saved = await env.FILES.head(key);
	if (saved && isComplete(saved, file)) return;
	const res = await get(releaseUrl(version, file.file), 300_000);
	if (res.status === 404) throw new UpdateError(PROBLEMS["no-files"]);
	if (!res.ok || !res.body) throw new Error(`GitHub answered ${res.status}.`);
	const damaged = () =>
		new UpdateError(
			`The download of ${file.file} was damaged or isn't the file that was signed.`,
		);
	const size = Number(res.headers.get("content-length") ?? file.size);
	if (size !== file.size) {
		await res.body.cancel();
		throw damaged();
	}
	const sized = new FixedLengthStream(file.size);
	const copy = res.body.pipeTo(sized.writable);
	copy.catch(() => {});
	try {
		await env.FILES.put(key, sized.readable, { sha256: file.sha256 });
	} catch (error) {
		// Either the bytes don't match, or the connection broke. Only the second is worth a retry.
		const reason = error instanceof Error ? error.message : String(error);
		if (/checksum|sha-?256|digest/i.test(reason)) throw damaged();
		console.warn(`Download of ${file.file}: ${reason}`);
		throw new Error(`The download of ${file.file} was cut off.`);
	}
	await copy;
}

/** A downloaded file. Its checksum was checked by R2 when it was saved. */
export async function openFile(
	env: AppEnv,
	version: string,
	file: ReleaseFile,
): Promise<R2ObjectBody> {
	const object = await env.FILES.get(`${folder(version)}${file.file}`);
	if (object && isComplete(object, file)) return object;
	await object?.body.cancel();
	throw new UpdateError(`The downloaded ${file.file} is gone or was changed. Try again.`);
}

/** Removes the downloads of every update. */
export async function deleteDownloads(env: AppEnv): Promise<void> {
	const { objects } = await env.FILES.list({ prefix: "_updates/", limit: 1000 });
	if (objects.length) await env.FILES.delete(objects.map((o) => o.key));
}

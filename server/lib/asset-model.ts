/**
 * Files in the asset library: images, PDFs and fonts. Shared by the Worker and the browser (no
 * server-only imports).
 *
 * A file's address keeps its ID for good and carries its version: /files/assets/<id>/logo.png?v=…
 * Replacing the file gives it a new version, and the places that use it get the new address. An
 * old address still opens the file as it is now. Images uploaded before the library existed keep
 * their /files/pages/… address.
 */
import type { Permission } from "./permissions";
import type { Text } from "./theme";

export const ASSET_KINDS = ["image", "document", "font"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export const ASSET_TYPES: Record<string, { kind: AssetKind; ext: string; name: string }> = {
	"image/png": { kind: "image", ext: "png", name: "PNG" },
	"image/jpeg": { kind: "image", ext: "jpg", name: "JPEG" },
	"image/webp": { kind: "image", ext: "webp", name: "WebP" },
	"image/gif": { kind: "image", ext: "gif", name: "GIF" },
	"image/svg+xml": { kind: "image", ext: "svg", name: "SVG" },
	"image/x-icon": { kind: "image", ext: "ico", name: "ICO" },
	"application/pdf": { kind: "document", ext: "pdf", name: "PDF" },
	"font/woff2": { kind: "font", ext: "woff2", name: "WOFF2" },
	"font/woff": { kind: "font", ext: "woff", name: "WOFF" },
	"font/ttf": { kind: "font", ext: "ttf", name: "TTF" },
	"font/otf": { kind: "font", ext: "otf", name: "OTF" },
};

const MB = 1024 * 1024;
export const ASSET_LIMITS: Record<AssetKind, number> = {
	image: 4 * MB,
	document: 20 * MB,
	font: 4 * MB,
};
export const MAX_ASSET_BYTES = Math.max(...Object.values(ASSET_LIMITS));

/** What email apps can show. */
export const EMAIL_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif"];

/** For a file input: the types of these kinds, and their extensions (fonts often have no type). */
export const acceptFor = (kinds: readonly AssetKind[]) =>
	Object.entries(ASSET_TYPES)
		.filter(([, t]) => kinds.includes(t.kind))
		.flatMap(([type, t]) => [type, `.${t.ext}`])
		.join(",");

/** A place that uses a file. */
export interface AssetUse {
	kind: "page" | "component" | "email" | "appearance" | "course" | "lesson" | "settings";
	id: string;
	name: string;
	/** Its editor in the admin. */
	to: string;
	/** False: only in a page's unpublished changes. */
	live: boolean;
	/** What someone must be allowed to do to change this place, by replacing the file too. */
	needs: Permission;
	/** A course's and a video's course: an Editor can be limited to some. */
	courseId?: string;
}

/** A file as the admin's pages get it. */
export interface AssetInfo {
	id: string;
	kind: AssetKind;
	name: string;
	type: string;
	bytes: number;
	url: string;
	/** What an image shows, per language, for people who can't see it. */
	alt: Text;
	/** A font with every weight in one file. */
	variable: boolean;
	uploadedBy: string | null;
	createdAt: number;
}

export interface AssetWithUses extends AssetInfo {
	uses: AssetUse[];
}

/** The addresses of library files in a text. The first group is the file's key in R2. */
const FILE_ADDRESS = /\/files\/(assets\/[0-9a-f-]{36}|pages\/[\w-]+\.\w+)/g;

/** The keys of the library files a text mentions, in a page's JSON, HTML or CSS. */
export const assetKeysIn = (text: string): string[] => [
	...new Set([...text.matchAll(FILE_ADDRESS)].map((m) => m[1])),
];

/** A whole address: a file's key (one group for each kind of key) and its version. */
const WHOLE_ADDRESS =
	/\/files\/(?:(assets\/[0-9a-f-]{36})\/[\w.-]+|(pages\/[\w-]+\.\w+))(\?v=\w+)?/g;

/**
 * The addresses of one file in a text that have to change when it's replaced. One without a version
 * always opens the file as it is and can stay, except an image's from before the library: browsers
 * were told to keep that for a year.
 */
export const addressesOf = (key: string, text: string): string[] => [
	...new Set(
		[...text.matchAll(WHOLE_ADDRESS)]
			.filter(([, asset, page, version]) => (asset ?? page) === key && (version || page))
			.map(([address]) => address),
	),
];

/** Those addresses in a text as they are now. `current`: each file's address, by its key. */
export const updateAddresses = (text: string, current: Map<string, string>): string =>
	text.replace(WHOLE_ADDRESS, (address, asset, page, version) =>
		version || page ? (current.get(asset ?? page) ?? address) : address,
	);

/** "Price list 2026.pdf" → "price-list-2026.pdf", the readable end of the address. */
export function fileNameFor(name: string, type: string): string {
	const base = name
		.normalize("NFKD")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 60);
	return `${base || ASSET_TYPES[type].kind}.${ASSET_TYPES[type].ext}`;
}

/** "Price list.pdf" → "Price list". */
export const nameFromFile = (file: string) => file.replace(/\.[a-z0-9]{1,5}$/i, "");

export function assetUrl(a: { key: string; fileName: string; version: string }): string {
	const path = a.key.startsWith("assets/") ? `${a.key}/${a.fileName}` : a.key;
	return `/files/${path}${a.version ? `?v=${a.version}` : ""}`;
}

/**
 * An address to use outside the academy's own pages, which get a new one when the file is replaced.
 * Without the version it always opens the file as it is. Browsers may have kept an image from
 * before the library for a year, though, so its new address has to stay as it is.
 */
export const lastingUrl = (url: string) =>
	url.startsWith("/files/assets/") ? url.split("?")[0] : url;

// --- What a file is, from its first bytes ----------------------------------------------------------

const ascii = (bytes: Uint8Array, from: number, to: number) =>
	String.fromCharCode(...bytes.subarray(from, to));

/** Whether a text file is an SVG: <svg> comes first, after any XML header, comments and doctype. */
function isSvg(bytes: Uint8Array): boolean {
	let text = new TextDecoder().decode(bytes.subarray(0, 64 * 1024));
	for (;;) {
		text = text.trimStart();
		const end = text.startsWith("<?")
			? "?>"
			: text.startsWith("<!--")
				? "-->"
				: /^<!doctype[^>[]*\[/i.test(text)
					? "]>"
					: /^<!doctype/i.test(text)
						? ">"
						: null;
		if (!end) return /^<svg[\s/>]/.test(text);
		const at = text.indexOf(end);
		if (at === -1) return false;
		text = text.slice(at + end.length);
	}
}

/**
 * The file's type, or null when the library doesn't take it. Read from the content: what a browser
 * or an API says about a file can be wrong, and many send nothing for fonts.
 */
export function detectType(bytes: Uint8Array): string | null {
	const head = ascii(bytes, 0, 12);
	if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
	if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
	if (/^GIF8[79]a/.test(head)) return "image/gif";
	if (head.startsWith("RIFF") && head.endsWith("WEBP")) return "image/webp";
	if (head.startsWith("\x00\x00\x01\x00")) return "image/x-icon";
	if (head.startsWith("%PDF-")) return "application/pdf";
	if (head.startsWith("wOF2")) return "font/woff2";
	if (head.startsWith("wOFF")) return "font/woff";
	if (head.startsWith("OTTO")) return "font/otf";
	if (head.startsWith("\x00\x01\x00\x00") || head.startsWith("true")) return "font/ttf";
	return isSvg(bytes) ? "image/svg+xml" : null;
}

/** In WOFF2, common tables are numbers: https://www.w3.org/TR/WOFF2/#table_dir_format */
const WOFF2 = { glyf: 10, loca: 11, fvar: 47, named: 63 };

/** Whether a font is variable, so one file has every weight: it lists an "fvar" table. */
export function isVariableFont(bytes: Uint8Array): boolean {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	try {
		const type = detectType(bytes);
		if (type === "font/woff2") {
			let at = 48;
			const skipLength = () => {
				while (view.getUint8(at++) & 0x80);
			};
			for (let i = view.getUint16(12); i > 0; i--) {
				const flags = view.getUint8(at++);
				const table = flags & 63;
				const transform = flags >> 6;
				if (table === WOFF2.fvar) return true;
				if (table === WOFF2.named) {
					if (ascii(bytes, at, at + 4) === "fvar") return true;
					at += 4;
				}
				skipLength();
				const plain = table === WOFF2.glyf || table === WOFF2.loca ? 3 : 0;
				if (transform !== plain) skipLength();
			}
			return false;
		}
		const [count, start, size] = type === "font/woff" ? [12, 44, 20] : [4, 12, 16];
		for (let i = 0; i < view.getUint16(count); i++) {
			const at = start + i * size;
			if (ascii(bytes, at, at + 4) === "fvar") return true;
		}
	} catch {
		// Cut short. The browser won't load it either.
	}
	return false;
}

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < MB) return `${Math.round(bytes / 1024)} KB`;
	return `${(bytes / MB).toFixed(1).replace(/\.0$/, "")} MB`;
}

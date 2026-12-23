// Turns the @fontsource WOFF files into TrueType for certificates/fonts/. resvg (which shapes
// Devanagari and lays out Hebrew right to left) reads TrueType, not WOFF. Run after updating fonts:
//   node scripts/woff-to-ttf.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const root = fileURLToPath(new URL("..", import.meta.url));
const F = `${root}node_modules/@fontsource`;
const FONTS = {
	"geist-400": ["geist/files/geist-latin-400-normal.woff", "Geist", 400],
	"geist-600": ["geist/files/geist-latin-600-normal.woff", "Geist", 600],
	"geist-mono-500": ["geist-mono/files/geist-mono-latin-500-normal.woff", "Geist Mono", 500],
	"instrument-serif-400": [
		"instrument-serif/files/instrument-serif-latin-400-normal.woff",
		"Instrument Serif",
		400,
	],
	"instrument-serif-400-italic": [
		"instrument-serif/files/instrument-serif-latin-400-italic.woff",
		"Instrument Serif",
		400,
		true,
	],
	"noto-sans-devanagari-400": [
		"noto-sans-devanagari/files/noto-sans-devanagari-devanagari-400-normal.woff",
		"Noto Sans Devanagari",
		400,
	],
	"noto-sans-devanagari-600": [
		"noto-sans-devanagari/files/noto-sans-devanagari-devanagari-600-normal.woff",
		"Noto Sans Devanagari",
		600,
	],
	"noto-sans-hebrew-400": [
		"noto-sans-hebrew/files/noto-sans-hebrew-hebrew-400-normal.woff",
		"Noto Sans Hebrew",
		400,
	],
	"noto-sans-hebrew-600": [
		"noto-sans-hebrew/files/noto-sans-hebrew-hebrew-600-normal.woff",
		"Noto Sans Hebrew",
		600,
	],
};

const WEIGHT_NAMES = { 400: "Regular", 500: "Medium", 600: "SemiBold" };

/**
 * A small name table where every weight shares one family name. The @fontsource files name their
 * family "Geist SemiBold" and so on, which resvg can't match to `font-weight: 600`.
 */
function nameTable(family, weight, italic) {
	const style = `${WEIGHT_NAMES[weight]}${italic ? " Italic" : ""}`.replace(
		"Regular Italic",
		"Italic",
	);
	const records = [
		[1, family],
		[2, italic ? "Italic" : "Regular"],
		[4, `${family} ${style}`],
		[6, `${family.replace(/ /g, "")}-${style.replace(/ /g, "")}`],
		[16, family],
		[17, style],
	];
	const strings = records.map(([, text]) => Buffer.from(text, "utf16le").swap16());
	const header = Buffer.alloc(6 + records.length * 12);
	header.writeUInt16BE(0, 0);
	header.writeUInt16BE(records.length, 2);
	header.writeUInt16BE(header.length, 4);
	let offset = 0;
	records.forEach(([id], i) => {
		const at = 6 + i * 12;
		header.writeUInt16BE(3, at); // Windows
		header.writeUInt16BE(1, at + 2); // Unicode BMP
		header.writeUInt16BE(0x409, at + 4); // English (US)
		header.writeUInt16BE(id, at + 6);
		header.writeUInt16BE(strings[i].length, at + 8);
		header.writeUInt16BE(offset, at + 10);
		offset += strings[i].length;
	});
	return Buffer.concat([header, ...strings]);
}

function checksum(data) {
	const padded = Buffer.alloc((data.length + 3) & ~3);
	data.copy(padded);
	let sum = 0;
	for (let i = 0; i < padded.length; i += 4) sum = (sum + padded.readUInt32BE(i)) >>> 0;
	return sum;
}

/** WOFF 1.0 → SFNT: each table is stored zlib-compressed (or raw when that isn't smaller). */
export function woffToSfnt(woff, replace = {}) {
	if (woff.toString("ascii", 0, 4) !== "wOFF") throw new Error("Not a WOFF 1.0 file");
	const flavor = woff.readUInt32BE(4);
	const numTables = woff.readUInt16BE(12);
	const tables = [];
	for (let i = 0; i < numTables; i++) {
		const at = 44 + i * 20;
		const tag = woff.toString("ascii", at, at + 4);
		const offset = woff.readUInt32BE(at + 4);
		const compLength = woff.readUInt32BE(at + 8);
		const origLength = woff.readUInt32BE(at + 12);
		const checksum = woff.readUInt32BE(at + 16);
		const raw = woff.subarray(offset, offset + compLength);
		let data = compLength < origLength ? inflateSync(raw) : Buffer.from(raw);
		let sum = checksum;
		if (replace[tag]) {
			data = replace[tag];
			sum = checksumOf(data);
		}
		tables.push({ tag, checksum: sum, data });
	}
	tables.sort((a, b) => (a.tag < b.tag ? -1 : 1));
	const pow = 2 ** Math.floor(Math.log2(numTables));
	const header = Buffer.alloc(12 + numTables * 16);
	header.writeUInt32BE(flavor, 0);
	header.writeUInt16BE(numTables, 4);
	header.writeUInt16BE(pow * 16, 6);
	header.writeUInt16BE(Math.log2(pow), 8);
	header.writeUInt16BE(numTables * 16 - pow * 16, 10);
	let offset = header.length;
	const bodies = [];
	tables.forEach((t, i) => {
		const at = 12 + i * 16;
		header.write(t.tag, at, "ascii");
		header.writeUInt32BE(t.checksum, at + 4);
		header.writeUInt32BE(offset, at + 8);
		header.writeUInt32BE(t.data.length, at + 12);
		const padded = Buffer.alloc((t.data.length + 3) & ~3);
		t.data.copy(padded);
		bodies.push(padded);
		offset += padded.length;
	});
	return Buffer.concat([header, ...bodies]);
}

const checksumOf = checksum;

for (const [name, [path, family, weight, italic]] of Object.entries(FONTS)) {
	const ttf = woffToSfnt(readFileSync(`${F}/${path}`), {
		name: nameTable(family, weight, !!italic),
	});
	writeFileSync(`${root}certificates/fonts/${name}.bin`, ttf);
	console.log(`${name}.bin  ${ttf.length} bytes`);
}

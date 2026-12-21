/**
 * Draws certificates inside the Worker: Satori lays the template out as SVG, resvg turns it into
 * a PNG, and pdf-lib wraps that PNG in an A4 PDF. Both WebAssembly modules are imported
 * statically, because Workers can't compile WebAssembly from bytes at run time.
 */
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import { PDFDocument } from "pdf-lib";
import type { ReactNode } from "react";
import layoutWasm from "satori/layout.wasm";
import satori, { init as initSatori } from "satori/standalone";
import geist400 from "../../certificates/fonts/geist-400.bin";
import geist600 from "../../certificates/fonts/geist-600.bin";
import mono500 from "../../certificates/fonts/geist-mono-500.bin";
import serif400 from "../../certificates/fonts/instrument-serif-400.bin";
import serifItalic from "../../certificates/fonts/instrument-serif-400-italic.bin";
import deva400 from "../../certificates/fonts/noto-sans-devanagari-400.bin";
import deva600 from "../../certificates/fonts/noto-sans-devanagari-600.bin";
import hebrew400 from "../../certificates/fonts/noto-sans-hebrew-400.bin";
import hebrew600 from "../../certificates/fonts/noto-sans-hebrew-600.bin";

/** A4 at 300 dpi. */
export const LANDSCAPE = { width: 3508, height: 2480 } as const;
export const PORTRAIT = { width: 2480, height: 3508 } as const;

let ready: Promise<void> | null = null;

function ensureReady(): Promise<void> {
	if (!ready) {
		ready = Promise.all([initSatori(layoutWasm), initWasm(resvgWasm)]).then(() => undefined);
		ready.catch(() => {
			ready = null;
		});
	}
	return ready;
}

const FONTS = [
	{ name: "Geist", data: geist400, weight: 400 as const, style: "normal" as const },
	{ name: "Geist", data: geist600, weight: 600 as const, style: "normal" as const },
	{ name: "Geist Mono", data: mono500, weight: 500 as const, style: "normal" as const },
	{ name: "Instrument Serif", data: serif400, weight: 400 as const, style: "normal" as const },
	{ name: "Instrument Serif", data: serifItalic, weight: 400 as const, style: "italic" as const },
	{ name: "Noto Sans Devanagari", data: deva400, weight: 400 as const, style: "normal" as const },
	{ name: "Noto Sans Devanagari", data: deva600, weight: 600 as const, style: "normal" as const },
	{ name: "Noto Sans Hebrew", data: hebrew400, weight: 400 as const, style: "normal" as const },
	{ name: "Noto Sans Hebrew", data: hebrew600, weight: 600 as const, style: "normal" as const },
];

export async function renderSvg(
	element: ReactNode,
	size: { width: number; height: number },
	embedFont = true,
): Promise<string> {
	await ensureReady();
	return satori(element, { width: size.width, height: size.height, fonts: FONTS, embedFont });
}

/** Satori writes family names in lower case; resvg matches them exactly. */
const FAMILY_NAMES = [...new Set(FONTS.map((f) => f.name))];
function properFamilies(svg: string): string {
	return svg.replace(/font-family="([^"]+)"/g, (_, list: string) => {
		const fixed = list
			.split(",")
			.map((name) => {
				const clean = name.trim().replace(/^['"]|['"]$/g, "");
				return FAMILY_NAMES.find((f) => f.toLowerCase() === clean.toLowerCase()) ?? clean;
			})
			.join(", ");
		return `font-family="${fixed}"`;
	});
}

/** TrueType copies of the fonts, for resvg's text shaping. */
const FONT_BUFFERS = FONTS.map((f) => new Uint8Array(f.data));

/**
 * The certificate as a PNG, at `width` pixels wide (full size by default). Satori lays out the
 * page and places each word; resvg shapes the words (Devanagari, Hebrew) with these fonts.
 */
export async function renderPng(
	element: ReactNode,
	size: { width: number; height: number },
	width = size.width,
): Promise<Uint8Array> {
	const svg = properFamilies(await renderSvg(element, size, false));
	const resvg = new Resvg(svg, {
		fitTo: { mode: "width", value: width },
		background: "#ffffff",
		font: { fontBuffers: FONT_BUFFERS, loadSystemFonts: false, defaultFontFamily: "Geist" },
	});
	const png = resvg.render().asPng();
	resvg.free();
	return png;
}

/** A one-page A4 PDF holding the PNG edge to edge. */
export async function renderPdf(
	png: Uint8Array,
	meta: { title: string; author: string; subject: string; portrait?: boolean },
): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	doc.setTitle(meta.title);
	doc.setAuthor(meta.author);
	doc.setSubject(meta.subject);
	doc.setCreator("YourGPT Academy");
	const [w, h] = meta.portrait ? [595.28, 841.89] : [841.89, 595.28];
	const page = doc.addPage([w, h]);
	const image = await doc.embedPng(png);
	page.drawImage(image, { x: 0, y: 0, width: w, height: h });
	return doc.save();
}

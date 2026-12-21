import qrcode from "qrcode-generator";

/** A QR code for `text`, as an SVG data URI (one path), ready for an <img>. */
export function qrDataUri(text: string, color = "#09090B", background = "#FFFFFF"): string {
	const qr = qrcode(0, "M");
	qr.addData(text);
	qr.make();
	const n = qr.getModuleCount();
	const quiet = 2;
	let d = "";
	for (let r = 0; r < n; r++) {
		for (let c = 0; c < n; c++) {
			if (qr.isDark(r, c)) d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
		}
	}
	const size = n + quiet * 2;
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="${background}"/><path d="${d}" fill="${color}"/></svg>`;
	return `data:image/svg+xml;base64,${btoa(svg)}`;
}

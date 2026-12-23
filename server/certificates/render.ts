/**
 * Draws a certificate: the full-size PNG, its PDF and a preview for the web. Loaded on demand
 * (`await import(...)`) so the WebAssembly renderer stays out of ordinary requests.
 */
import type { CertificateDesign } from "./design";
import { renderPdf, renderPng } from "./engine";
import { type CertificateView, certificateElement, pageSize } from "./templates";

export const PREVIEW_WIDTH = 1600;

export interface RenderedFiles {
	png: Uint8Array;
	pdf: Uint8Array;
	preview: Uint8Array;
}

export async function renderCertificate(
	view: CertificateView,
	design: CertificateDesign,
): Promise<RenderedFiles> {
	const element = certificateElement(view, design);
	const size = pageSize(design);
	const png = await renderPng(element, size);
	const [pdf, preview] = await Promise.all([
		renderPdf(png, {
			title: `${view.text.title} · ${view.course}`,
			author: view.academy,
			subject: `${view.name} · ${view.id}`,
			portrait: design.layout === "portrait",
		}),
		renderPng(element, size, PREVIEW_WIDTH),
	]);
	return { png, pdf, preview };
}

/** One image at `width` pixels, for the admin's live preview. */
export async function renderPreview(
	view: CertificateView,
	design: CertificateDesign,
	width: number,
): Promise<Uint8Array> {
	return renderPng(certificateElement(view, design), pageSize(design), width);
}

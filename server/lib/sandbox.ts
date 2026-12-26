/**
 * Code components and custom HTML run in a sandboxed iframe (srcdoc) with a strict content
 * policy: no same-origin access (so no cookies, sessions or admin), no network requests, and no
 * scripts. A tiny script of ours, allowed by a one-time nonce, reports the content's height so
 * the frame fits it. When the Owner turns scripts on in System, inline scripts run too, still
 * without same-origin access. Shared by the Worker and the browser.
 */
import type { ComponentField } from "./page-model";
import { safeHref } from "./theme";

export const SANDBOX_ATTR =
	"allow-scripts allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation";

export const FRAME_MESSAGE = "academy-frame-height";

const ESC: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

/**
 * Puts field values into a component's HTML: `{{ key }}` or `{{ key: fallback }}`. For an image
 * field, `{{ key.alt }}` is what the library says the image shows. Values are escaped; link fields
 * must be site paths or http(s) addresses.
 */
export function fillTemplate(
	html: string,
	values: Record<string, unknown>,
	fields: Pick<ComponentField, "key" | "type">[] = [],
): string {
	return html.replace(
		/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*(?:\.alt)?)\s*(?::\s*([^}]*?))?\s*\}\}/g,
		(_, key, fb) => {
			const field = fields.find((f) => f.key === key);
			let v = values[key];
			if (field?.type === "link" || field?.type === "image") v = safeHref(v);
			if (v == null || v === "") v = fb ?? "";
			if (typeof v === "boolean") v = v ? "yes" : "";
			return escapeHtml(String(v));
		},
	);
}

/** Whether a component with a "hide_after" date field should be hidden now. */
export function hiddenByDate(values: Record<string, unknown>, now = Date.now()): boolean {
	const v = values.hide_after;
	if (typeof v !== "string" || !v) return false;
	const t = Date.parse(v.length === 10 ? `${v}T23:59:59Z` : v);
	return Number.isFinite(t) && t < now;
}

function randomNonce(): string {
	const bytes = new Uint8Array(12);
	crypto.getRandomValues(bytes);
	return btoa(String.fromCharCode(...bytes)).replace(/[^a-zA-Z0-9]/g, "");
}

/**
 * The whole document for an iframe's srcdoc. `themeVars` is a `:root{…}` rule with the
 * template's colors, so components can use var(--primary), var(--accent), var(--radius-lg)…
 */
export function sandboxDocument(opts: {
	html: string;
	css?: string;
	frameId: string;
	themeVars?: string;
	scripts?: boolean;
	/** The site's origin, so images and fonts from /files/… load. */
	origin?: string;
	dir?: "ltr" | "rtl";
	lang?: string;
}): string {
	const nonce = randomNonce();
	const imgSrc = ["https:", "data:", opts.origin].filter(Boolean).join(" ");
	const scriptSrc = opts.scripts ? "'unsafe-inline' https:" : `'nonce-${nonce}'`;
	const csp = [
		"default-src 'none'",
		`img-src ${imgSrc}`,
		`media-src ${imgSrc}`,
		"style-src 'unsafe-inline' https://fonts.googleapis.com",
		`font-src ${imgSrc}`,
		`script-src ${scriptSrc}`,
		"connect-src 'none'",
		"form-action 'none'",
		`base-uri ${opts.origin ?? "'none'"}`,
		"frame-src 'none'",
	].join("; ");
	const id = JSON.stringify(opts.frameId);
	// Reports the content's height; again shortly after load, in case the page wasn't listening yet.
	const resize = `(function(){var id=${id};var last=0;function s(force){var h=Math.ceil(document.documentElement.getBoundingClientRect().height);if(force||h!==last){last=h;parent.postMessage({type:${JSON.stringify(FRAME_MESSAGE)},id:id,height:h},"*")}}if(window.ResizeObserver){new ResizeObserver(function(){s(false)}).observe(document.documentElement)}addEventListener("load",function(){s(true)});[0,150,600,1500,3000].forEach(function(t){setTimeout(function(){s(true)},t)})})();`;
	const css = (opts.css ?? "").replace(/<\/style/gi, "<\\/style");
	const base = opts.origin
		? `<base href="${escapeHtml(`${opts.origin}/`)}" target="_top">`
		: `<base target="_top">`;
	return `<!doctype html><html lang="${escapeHtml(opts.lang ?? "en")}" dir="${opts.dir ?? "ltr"}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">${base}<meta name="viewport" content="width=device-width, initial-scale=1"><style>${opts.themeVars ?? ""}html,body{margin:0;padding:0;background:transparent;color:var(--foreground,#09090B);font-family:var(--font-body,ui-sans-serif,system-ui,sans-serif);font-size:14px;line-height:1.5}*{box-sizing:border-box}img{max-width:100%}a{color:inherit}</style><style>${css}</style></head><body>${opts.html}<script nonce="${nonce}">${resize}</script></body></html>`;
}

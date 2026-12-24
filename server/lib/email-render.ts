/**
 * Draws a template as an email: the subject, HTML that email apps can show (tables and inline
 * styles) and plain text. Pure, so the editor's preview is exactly what gets sent.
 *
 * Everything typed in the editor and every variable is escaped. The markup is split into parts
 * before the variables go in, so a learner's name can't add a link or formatting.
 */
import {
	type EmailBlock,
	type EmailBrand,
	type EmailDoc,
	oneLine,
	safeUrl,
	VAR_PATTERN,
} from "./email-model";

export interface RenderOptions {
	locale: string;
	dir: "ltr" | "rtl";
	/** Used when a text is missing in `locale`. */
	defaultLocale: string;
	vars: Record<string, string>;
	brand: EmailBrand;
	/** The academy's address, for its own images. */
	origin: string;
	/** The logo's path or address; null shows the academy's name. */
	logo: string | null;
	/** Only on emails learners can turn off. */
	unsubscribe?: { reason: string; label: string; url: string };
	/** Marks each block for the editor (data-block). */
	mark?: boolean;
}

export interface RenderedEmail {
	subject: string;
	text: string;
	html: string;
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Puts the variables in, as plain text. A name that isn't a variable stays as typed. */
function fill(text: string, vars: Record<string, string>): string {
	return text.replace(VAR_PATTERN, (all, key: string) =>
		Object.hasOwn(vars, key) ? vars[key] : all,
	);
}

/** An address with its variables: {link} whole, anything else encoded. Null when it isn't safe. */
function fillUrl(value: string, vars: Record<string, string>): string | null {
	const text = value.trim();
	const whole = /^\{(\w+)\}$/.exec(text);
	if (whole) return safeUrl(Object.hasOwn(vars, whole[1]) ? vars[whole[1]] : "");
	return safeUrl(
		text.replace(VAR_PATTERN, (all, key: string) =>
			Object.hasOwn(vars, key) ? encodeURIComponent(vars[key]) : all,
		),
	);
}

/** Drops lines with an empty variable: "Hi {name}," when there's no name, "Reason: {reason}". */
function dropEmptyLines(text: string, vars: Record<string, string>): string {
	return text
		.split("\n")
		.filter(
			(line) =>
				![...line.matchAll(VAR_PATTERN)].some(
					([, key]) => Object.hasOwn(vars, key) && !vars[key].trim(),
				),
		)
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

type Inline = { text: string; bold?: boolean; italic?: boolean; href?: string };

const INLINE =
	/\*\*(?=\S)([^\n]+?)(?<=\S)\*\*|\*(?=[^\s*])([^\n*]+?)(?<=\S)\*|\[([^\]\n]+)\]\(([^)\s]+)\)/g;

function inline(line: string, vars: Record<string, string>): Inline[] {
	const out: Inline[] = [];
	let at = 0;
	const push = (part: Inline) => {
		const text = fill(part.text, vars);
		if (text) out.push({ ...part, text });
	};
	for (const m of line.matchAll(INLINE)) {
		push({ text: line.slice(at, m.index) });
		if (m[1] !== undefined) push({ text: m[1], bold: true });
		else if (m[2] !== undefined) push({ text: m[2], italic: true });
		else push({ text: m[3], href: fillUrl(m[4], vars) ?? undefined });
		at = m.index + m[0].length;
	}
	push({ text: line.slice(at) });
	return out;
}

/** Black or white, whichever reads better on `color`. */
export function textOn(color: string): string {
	const channel = (i: number) => {
		const c = Number.parseInt(color.slice(i, i + 2), 16) / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	};
	const l = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
	return 1.05 / (l + 0.05) >= (l + 0.05) / 0.053 ? "#FFFFFF" : "#09090B";
}

const FONT =
	"-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,'Noto Sans Hebrew','Noto Sans Devanagari',sans-serif";
const SPACE = { s: 8, m: 20, l: 40 } as Record<string, number>;

export function renderEmail(doc: EmailDoc, opts: RenderOptions): RenderedEmail {
	const { vars, brand } = opts;
	const own = (texts: Record<string, string>) =>
		texts[opts.locale] || texts[opts.defaultLocale] || texts.en || "";
	const field = (b: EmailBlock, key: string) =>
		b.text[opts.locale]?.[key] || b.text[opts.defaultLocale]?.[key] || b.text.en?.[key] || "";
	const start = opts.dir === "rtl" ? "right" : "left";
	const end = opts.dir === "rtl" ? "left" : "right";
	const absolute = (src: string) =>
		safeUrl(src.startsWith("/") && !src.startsWith("//") ? `${opts.origin}${src}` : src);

	const html: string[] = [];
	const plain: string[] = [];

	const inlineHtml = (line: string) =>
		inline(line, vars)
			.map((p) => {
				// A variable may hold several lines, such as a learner's question.
				const text = escapeHtml(p.text).replace(/\r?\n/g, "<br>");
				if (p.href)
					return `<a href="${escapeHtml(p.href)}" style="color:${brand.accent};text-decoration:underline">${text}</a>`;
				if (p.bold) return `<strong>${text}</strong>`;
				if (p.italic) return `<em>${text}</em>`;
				return text;
			})
			.join("");
	const inlineText = (line: string) =>
		inline(line, vars)
			.map((p) => (p.href && p.href !== p.text ? `${p.text} (${p.href})` : p.text))
			.join("");
	const paragraphs = (raw: string, style: string) => {
		const list = dropEmptyLines(raw, vars)
			.split(/\n{2,}/)
			.filter(Boolean);
		return {
			html: list
				.map(
					(p, i) =>
						`<p style="margin:0${i < list.length - 1 ? " 0 12px" : ""};${style}">${p.split("\n").map(inlineHtml).join("<br>")}</p>`,
				)
				.join(""),
			text: list.map((p) => p.split("\n").map(inlineText).join("\n")).join("\n\n"),
		};
	};
	const row = (b: EmailBlock, content: string, padding = "0 0 16px") => {
		const align = b.align === "center" ? "center" : start;
		html.push(
			`<tr${opts.mark ? ` data-block="${escapeHtml(b.id)}"` : ""}><td align="${align}" style="padding:${padding};text-align:${align}">${content}</td></tr>`,
		);
	};

	for (const b of doc.blocks) {
		switch (b.type) {
			case "logo": {
				const src = brand.showLogo && opts.logo ? absolute(opts.logo) : null;
				const name = escapeHtml(vars.academy ?? "");
				row(
					b,
					src
						? `<img src="${escapeHtml(src)}" alt="${name}" height="32" style="display:inline-block;height:32px;max-width:200px;border:0;font-size:15px;font-weight:600">`
						: `<span style="font-size:15px;font-weight:600">${name}</span>`,
					"0 0 20px",
				);
				break;
			}
			case "heading": {
				const raw = dropEmptyLines(field(b, "text"), vars);
				if (!raw) break;
				row(
					b,
					`<h1 style="margin:0;font-size:22px;line-height:1.3;font-weight:600;color:#09090B">${inlineHtml(raw)}</h1>`,
				);
				plain.push(inlineText(raw));
				break;
			}
			case "text": {
				const small = b.data.size === "small";
				const p = paragraphs(
					field(b, "text"),
					small
						? "font-size:13px;line-height:1.55;color:#71717A"
						: "font-size:15px;line-height:1.55;color:#3F3F46",
				);
				if (!p.html) break;
				row(b, p.html);
				plain.push(p.text);
				break;
			}
			case "quote": {
				const p = paragraphs(
					field(b, "text"),
					"font-size:15px;line-height:1.55;color:#09090B",
				);
				if (!p.html) break;
				row(
					b,
					`<div style="background:#F4F4F5;border-radius:8px;padding:14px 16px">${p.html}</div>`,
				);
				plain.push(p.text);
				break;
			}
			case "button": {
				const label = fill(field(b, "label"), vars);
				const url = fillUrl(b.data.url ?? "", vars);
				if (!label || !url) break;
				row(
					b,
					`<a href="${escapeHtml(url)}" style="display:inline-block;background:${brand.accent};color:${textOn(brand.accent)};text-decoration:none;font-size:15px;font-weight:600;padding:11px 18px;border-radius:8px">${escapeHtml(label)}</a>`,
					"4px 0 20px",
				);
				plain.push(`${label}: ${url}`);
				break;
			}
			case "code":
				if (!vars.code) break;
				row(
					b,
					`<span dir="ltr" style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:30px;font-weight:600;letter-spacing:4px;color:#09090B">${escapeHtml(vars.code)}</span>`,
				);
				plain.push(vars.code);
				break;
			case "image": {
				const src = b.data.src ? absolute(b.data.src) : null;
				if (!src) break;
				const alt = fill(field(b, "alt"), vars);
				const width = ["25", "50"].includes(b.data.width) ? b.data.width : "100";
				const img = `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" width="${width}%" style="display:inline-block;width:${width}%;height:auto;border:0;border-radius:8px">`;
				const url = b.data.url ? fillUrl(b.data.url, vars) : null;
				row(b, url ? `<a href="${escapeHtml(url)}">${img}</a>` : img);
				if (alt || url) plain.push([alt, url].filter(Boolean).join(": "));
				break;
			}
			case "columns": {
				const style = "font-size:15px;line-height:1.55;color:#3F3F46";
				const first = paragraphs(field(b, "first"), style);
				const second = paragraphs(field(b, "second"), style);
				if (!first.html && !second.html) break;
				const align = b.align === "center" ? "center" : start;
				row(
					b,
					`<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td class="col" width="50%" valign="top" align="${align}" style="padding-${end}:10px;text-align:${align}">${first.html}</td><td class="col" width="50%" valign="top" align="${align}" style="padding-${start}:10px;text-align:${align}">${second.html}</td></tr></table>`,
				);
				plain.push(...[first.text, second.text].filter(Boolean));
				break;
			}
			case "divider":
				row(
					b,
					`<div style="border-top:1px solid #E4E4E7;font-size:0;line-height:0">&nbsp;</div>`,
					"4px 0 20px",
				);
				plain.push("---");
				break;
			case "spacer": {
				const h = SPACE[b.data.size] ?? SPACE.m;
				row(
					b,
					`<div style="height:${h}px;font-size:0;line-height:${h}px">&nbsp;</div>`,
					"0",
				);
				break;
			}
		}
	}

	const small = "font-size:12px;line-height:1.6;color:#71717A";
	const foot = paragraphs(own(brand.footer), small);
	const footer: string[] = [];
	if (foot.html) {
		footer.push(foot.html);
		plain.push(foot.text);
	}
	if (opts.unsubscribe) {
		const u = opts.unsubscribe;
		footer.push(
			`<p style="margin:${foot.html ? "12px" : "0"} 0 0;${small}">${escapeHtml(fill(u.reason, vars))} <a href="${escapeHtml(u.url)}" style="color:#52525B;text-decoration:underline">${escapeHtml(u.label)}</a></p>`,
		);
		plain.push(`${fill(u.reason, vars)}\n${u.label}: ${u.url}`);
	}

	const subject = oneLine(fill(own(doc.subject), vars)).slice(0, 250);
	const preheader = oneLine(fill(own(doc.preheader), vars));
	return {
		subject,
		text: `${plain.join("\n\n")}\n`,
		html: `<!doctype html><html lang="${escapeHtml(opts.locale)}" dir="${opts.dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(subject)}</title><style>@media (max-width:480px){.col{display:block!important;width:100%!important;padding:0 0 12px!important}}</style></head><body dir="${opts.dir}" style="margin:0;background:${brand.background};font-family:${FONT};color:#09090B">
${preheader ? `<div style="display:none;max-height:0;overflow:hidden">${escapeHtml(preheader)}</div>\n` : ""}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${brand.background}" style="padding:32px 16px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#FFFFFF" style="max-width:520px;background:#FFFFFF;border:1px solid #E4E4E7;border-radius:12px;padding:28px 28px 12px">
${html.join("\n")}
</table>
${footer.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px"><tr><td align="${start}" style="padding:16px 28px 0;text-align:${start}">${footer.join("")}</td></tr></table>\n` : ""}</td></tr></table></body></html>`,
	};
}

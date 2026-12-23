/** Splits text into plain parts and web addresses (http and https only). */
export function splitLinks(text: string): { text: string; href?: string }[] {
	const parts: { text: string; href?: string }[] = [];
	let end = 0;
	for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>"]+/gi)) {
		// Punctuation after an address belongs to the sentence, as does a bracket around it.
		let url = match[0];
		for (;;) {
			const last = url.at(-1) ?? "";
			const extraBracket = last === ")" && url.split(")").length > url.split("(").length;
			if (!/[.,;:!?'\]}»”’。،]/.test(last) && !extraBracket) break;
			url = url.slice(0, -1);
		}
		if (!URL.canParse(url)) continue;
		if (match.index > end) parts.push({ text: text.slice(end, match.index) });
		parts.push({ text: url, href: url });
		end = match.index + url.length;
	}
	if (end < text.length) parts.push({ text: text.slice(end) });
	return parts;
}

/** Text written by the team, with its web addresses as links. */
export function LinkedText({ text }: { text: string }) {
	return splitLinks(text).map((part, i) =>
		part.href ? (
			<a
				// biome-ignore lint/suspicious/noArrayIndexKey: the parts never reorder
				key={i}
				href={part.href}
				target="_blank"
				rel="noopener noreferrer"
				className="text-link underline underline-offset-2"
			>
				{part.text}
			</a>
		) : (
			part.text
		),
	);
}

/**
 * Before React hydrates, people (and browser tests) can already type into the server-drawn
 * page. React keeps that text in the field but not in its state, so the next render empties it.
 * `markHydrated` hands the text to each field's onChange, then sets data-hydrated on <html>.
 */

const NOT_TEXT = new Set([
	"button",
	"checkbox",
	"color",
	"file",
	"hidden",
	"image",
	"radio",
	"range",
	"reset",
	"submit",
]);

/** Replays text typed before hydration as a change, so controlled fields keep it. */
export function keepTypedText(root: ParentNode = document): number {
	let replayed = 0;
	for (const el of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
		"input, textarea",
	)) {
		if (el instanceof HTMLInputElement && NOT_TEXT.has(el.type)) continue;
		if (el.value === el.defaultValue) continue;
		const typed = el.value;
		const proto =
			el instanceof HTMLTextAreaElement
				? HTMLTextAreaElement.prototype
				: HTMLInputElement.prototype;
		const setValue = Object.getOwnPropertyDescriptor(proto, "value")?.set;
		if (!setValue) continue;
		// React watches the field's value: set the server's text through that, then the typed
		// text past it, so React sees a change and calls onChange with what was typed.
		el.value = el.defaultValue;
		setValue.call(el, typed);
		el.dispatchEvent(new Event("input", { bubbles: true }));
		replayed++;
	}
	return replayed;
}

/** Runs once, after the first render in the browser. Browser tests wait for data-hydrated. */
export function markHydrated(): void {
	keepTypedText();
	document.documentElement.dataset.hydrated = "true";
}

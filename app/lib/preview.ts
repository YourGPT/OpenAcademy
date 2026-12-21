/**
 * The live preview in the Appearance editor and the page builder: the admin page shows the real
 * site in an iframe (?preview=1) and sends it unsaved changes with postMessage. The site applies
 * them on top of what it loaded, so the preview uses the same code as the live site.
 */

import type { PageDoc } from "@server/lib/page-model";
import type { ComponentLookup } from "@server/lib/page-resolve";
import type { Theme } from "@server/lib/theme";
import { useEffect, useSyncExternalStore } from "react";

export const PREVIEW_MESSAGE = "academy-preview";
export const PREVIEW_READY = "academy-preview-ready";
export const PREVIEW_SELECT = "academy-preview-select";

export interface PreviewState {
	theme: Theme | null;
	/** The academy's name as typed in the editor. */
	name: string | null;
	/** The unsaved page, with the components it uses (some may be newer than the preview). */
	page: { id: string; doc: PageDoc; components?: ComponentLookup } | null;
	selected: string | null;
}

let state: PreviewState = { theme: null, name: null, page: null, selected: null };
const listeners = new Set<() => void>();

function set(next: Partial<PreviewState>) {
	state = { ...state, ...next };
	for (const l of listeners) l();
}

function subscribe(l: () => void) {
	listeners.add(l);
	return () => listeners.delete(l);
}

const empty: PreviewState = { theme: null, name: null, page: null, selected: null };

export function usePreviewState(): PreviewState {
	return useSyncExternalStore(
		subscribe,
		() => state,
		() => empty,
	);
}

/** Inside the preview iframe: listen to the editor, block navigation, report clicks on sections. */
export function usePreviewBridge(active: boolean) {
	useEffect(() => {
		if (!active || window.parent === window) return;
		const onMessage = (e: MessageEvent) => {
			if (e.origin !== window.location.origin || e.source !== window.parent) return;
			const d = e.data as { type?: string } & Partial<PreviewState>;
			if (d?.type !== PREVIEW_MESSAGE) return;
			const next: Partial<PreviewState> = {};
			if ("theme" in d) next.theme = d.theme ?? null;
			if ("name" in d) next.name = d.name ?? null;
			if ("page" in d) next.page = d.page ?? null;
			if ("selected" in d) next.selected = d.selected ?? null;
			set(next);
			if (d.selected) {
				document
					.querySelector(`[data-section-id="${CSS.escape(d.selected)}"]`)
					?.scrollIntoView({ block: "nearest", behavior: "smooth" });
			}
		};
		const onClick = (e: MouseEvent) => {
			const target = e.target as HTMLElement | null;
			const section = target?.closest<HTMLElement>("[data-section-id]");
			if (target?.closest("a, button, form, summary")) {
				// A preview, not the site: links and buttons don't go anywhere.
				e.preventDefault();
			}
			if (section) {
				window.parent.postMessage(
					{ type: PREVIEW_SELECT, id: section.dataset.sectionId },
					window.location.origin,
				);
			}
		};
		window.addEventListener("message", onMessage);
		document.addEventListener("click", onClick, true);
		window.parent.postMessage({ type: PREVIEW_READY }, window.location.origin);
		return () => {
			window.removeEventListener("message", onMessage);
			document.removeEventListener("click", onClick, true);
		};
	}, [active]);
}

/** In the editor: sends changes to the preview iframe whenever they change or it reloads. */
export function usePreviewSender(
	frame: React.RefObject<HTMLIFrameElement | null>,
	payload: Partial<PreviewState>,
	onSelect?: (id: string) => void,
) {
	const json = JSON.stringify(payload);
	useEffect(() => {
		const send = () =>
			frame.current?.contentWindow?.postMessage(
				{ type: PREVIEW_MESSAGE, ...JSON.parse(json) },
				window.location.origin,
			);
		send();
		const onMessage = (e: MessageEvent) => {
			if (e.origin !== window.location.origin || e.source !== frame.current?.contentWindow)
				return;
			if (e.data?.type === PREVIEW_READY) send();
			if (e.data?.type === PREVIEW_SELECT && onSelect) onSelect(String(e.data.id));
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, [frame, json, onSelect]);
}

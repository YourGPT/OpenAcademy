/**
 * The academy's YourGPT chatbot, drawn inside the page (the tutor panel beside a video, or the chat
 * bubble's popup) instead of in its own floating window. This is the widget's "embedded" mode, as in
 * YourGPT's own SDK (@yourgpt/widget-web-sdk): the script then offers renderEmbedded(element) and
 * adds no floating button.
 *
 * The widget can be drawn only once per page load and has no way to be removed, so it lives in
 * one element that moves into whichever is on the page. The chat keeps its place.
 */
import { useEffect, useSyncExternalStore } from "react";
import { type NavigateFunction, useNavigate } from "react-router";
import {
	OLD_ACTION_NAMES,
	pageData,
	runTutorAction,
	TUTOR_ACTIONS,
	type TutorActionName,
	type TutorPage,
} from "./tutor-actions";

declare global {
	interface Window {
		$yourgptChatbot?: {
			execute: (command: string, payload?: unknown) => void;
			set: (type: string, data: Record<string, unknown>) => void;
			on: (event: string, cb: (...args: unknown[]) => void) => void;
		};
		YGC_WIDGET_RENDER_MODE?: "floating" | "embedded";
		YGC_WIDGET?: { renderEmbedded?: (el: HTMLElement) => void };
	}
}

const SCRIPT = "https://widget.yourgpt.ai/script.js";
const CHECK_MS = 250;
/** An ad blocker or a wrong widget ID leaves the chat empty: say so after this long. */
const SLOW_MS = 15_000;
const GIVE_UP_MS = 60_000;
/** While the learner writes, what's open is sent again at most this often. */
const RESEND_MS = 3_000;

export type ChatStatus = "loading" | "ready" | "failed";

let status: ChatStatus = "loading";
let host: HTMLDivElement | null = null;
let loadedId: string | null = null;
let onMessage: ((text: string) => void) | null = null;
/** What the open page offers the chatbot's actions. */
let page: TutorPage | null = null;
let navigate: NavigateFunction | null = null;
/** Whether the admin lets the academy send what's open. */
let sendsPage = false;
let sentAt = 0;
/** The address the widget last read. */
let widgetUrl = "";
/** The same chat can be open in two tabs. The one where the learner last wrote answers. */
let askedHere = true;
const listeners = new Set<() => void>();

function subscribe(l: () => void) {
	listeners.add(l);
	return () => {
		listeners.delete(l);
	};
}

function setStatus(next: ChatStatus) {
	if (next === status) return;
	status = next;
	for (const l of listeners) l();
}

/** Answers the actions the chatbot calls. Ones that aren't added in YourGPT are never called. */
function offerActions() {
	const names: [string, TutorActionName][] = [
		...TUTOR_ACTIONS.map(({ name }): [string, TutorActionName] => [name, name]),
		...Object.entries(OLD_ACTION_NAMES),
	];
	for (const [called, name] of names)
		window.$yourgptChatbot?.on(`ai:action:${called}`, (data, helpers) => {
			if (!askedHere) return;
			const { action } = data as {
				action?: { tool?: { function?: { arguments?: string } } };
			};
			void runTutorAction(name, action?.tool?.function?.arguments, page).then(
				(helpers as { respond: (text: string) => void }).respond,
			);
		});
}

/**
 * Tells YourGPT what's open, for the persona's {{VISITOR_DATA.academy_now}}. It goes as visitor
 * data because the widget sends session data only when a chat starts, and drops what comes later.
 */
function sendPage() {
	if (status !== "ready" || !page || !sendsPage) return;
	sentAt = Date.now();
	window.$yourgptChatbot?.set(
		"visitor:data",
		pageData(page, {
			title: document.title,
			url: window.location.href,
			language: document.documentElement.lang,
		}),
	);
}

/** Once more as the learner writes: the video has moved on, or another tab has sent its own page. */
function sendPageAgain() {
	if (Date.now() - sentAt > RESEND_MS) sendPage();
}

/**
 * The widget adds the page's title and address to each message, but reads them as a navigation
 * begins, when they're still the last page's. This makes it read them again.
 */
function refreshWidgetPage() {
	if (status !== "ready" || widgetUrl === window.location.href) return;
	widgetUrl = window.location.href;
	(window as { navigation?: EventTarget }).navigation?.dispatchEvent(new Event("navigate"));
}

/**
 * The widget opens every link in a new tab, where the chat starts over. The academy's own links,
 * such as a lesson the tutor suggests, open here instead and the conversation goes on.
 */
function openLinksHere(e: MouseEvent) {
	const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
	if (!a || !navigate || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
	const url = new URL(a.href, window.location.href);
	if (url.origin !== window.location.origin) return;
	e.preventDefault();
	void navigate(url.pathname + url.search + url.hash);
}

function load(widgetId: string, chat: HTMLDivElement) {
	loadedId = widgetId;
	window.YGC_WIDGET_RENDER_MODE = "embedded";
	const script = document.createElement("script");
	script.id = "yourgpt-chatbot";
	script.src = SCRIPT;
	script.async = true;
	script.setAttribute("data-widget", widgetId);
	script.onerror = () => setStatus("failed");
	script.onload = () => {
		window.$yourgptChatbot?.on("message:received", (m) => {
			// The learner's own messages come back too. Only the tab they're using reports them.
			const sent = m as { send_by?: string; message?: unknown } | undefined;
			if (sent?.send_by !== "user") return;
			askedHere = document.visibilityState === "visible";
			if (askedHere && typeof sent.message === "string" && sent.message.trim())
				onMessage?.(sent.message);
		});
		offerActions();
	};
	document.body.appendChild(script);

	const started = Date.now();
	let drawn = false;
	const timer = setInterval(() => {
		if (!drawn && window.YGC_WIDGET?.renderEmbedded) {
			drawn = true;
			window.YGC_WIDGET.renderEmbedded(chat);
		}
		const waited = Date.now() - started;
		if (chat.querySelector("input, textarea, button")) {
			clearInterval(timer);
			setStatus("ready");
		} else if (waited > GIVE_UP_MS) {
			clearInterval(timer);
		} else if (waited > SLOW_MS) {
			setStatus("failed");
		}
	}, CHECK_MS);
}

/**
 * Puts the chat in `slot` while the component is on the page. Nothing loads without a widget ID.
 * `place` changes with what's open, such as the page or the video's chapter: then YourGPT is told.
 */
export function useTutorChat({
	widgetId,
	slot,
	onLearnerMessage,
	open,
	place,
	sendContext,
}: {
	widgetId: string | null;
	slot: React.RefObject<HTMLElement | null>;
	onLearnerMessage: (text: string) => void;
	open: TutorPage;
	place: string;
	sendContext: boolean;
}): ChatStatus {
	useEffect(() => {
		page = open;
		return () => {
			page = null;
		};
	}, [open]);
	const go = useNavigate();
	useEffect(() => {
		navigate = go;
	}, [go]);
	useEffect(() => {
		onMessage = onLearnerMessage;
	}, [onLearnerMessage]);
	useEffect(() => {
		const el = slot.current;
		if (!widgetId || !el) return;
		if (loadedId && loadedId !== widgetId) {
			// The admin connected another chatbot meanwhile. The widget needs a fresh page for it.
			window.location.reload();
			return;
		}
		if (!host) {
			host = document.createElement("div");
			host.style.height = "100%";
			host.addEventListener("click", openLinksHere, true);
			for (const event of ["focusin", "input", "click"])
				host.addEventListener(event, sendPageAgain, true);
			el.appendChild(host);
			load(widgetId, host);
		} else el.appendChild(host);
		return () => {
			host?.remove();
		};
	}, [widgetId, slot]);
	const now = useSyncExternalStore(
		subscribe,
		() => status,
		() => "loading" as const,
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: again when the place changes
	useEffect(() => {
		if (now !== "ready") return;
		sendsPage = sendContext;
		refreshWidgetPage();
		sendPage();
	}, [now, sendContext, place]);
	return now;
}

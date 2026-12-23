import { useEffect, useRef } from "react";

declare global {
	interface Window {
		turnstile?: {
			render: (el: HTMLElement, options: Record<string, unknown>) => string;
			remove: (id: string) => void;
			reset: (id: string) => void;
		};
	}
}

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<void> | null = null;

function loadScript(): Promise<void> {
	if (window.turnstile) return Promise.resolve();
	if (!loading) {
		loading = new Promise((resolve, reject) => {
			const s = document.createElement("script");
			s.src = SCRIPT;
			s.async = true;
			s.onload = () => resolve();
			s.onerror = () => reject(new Error("Turnstile didn't load"));
			document.head.appendChild(s);
		});
	}
	return loading;
}

/** Cloudflare Turnstile, shown only when the academy has its keys. */
export function Turnstile({
	siteKey,
	onToken,
	language,
}: {
	siteKey: string;
	onToken: (token: string | null) => void;
	language?: string;
}) {
	const ref = useRef<HTMLDivElement>(null);
	const onTokenRef = useRef(onToken);
	onTokenRef.current = onToken;

	useEffect(() => {
		let id: string | null = null;
		let cancelled = false;
		loadScript()
			.then(() => {
				if (cancelled || !ref.current || !window.turnstile) return;
				id = window.turnstile.render(ref.current, {
					sitekey: siteKey,
					size: "flexible",
					language: language ?? "auto",
					callback: (token: string) => onTokenRef.current(token),
					"expired-callback": () => onTokenRef.current(null),
					"error-callback": () => onTokenRef.current(null),
				});
			})
			.catch(() => onTokenRef.current(null));
		return () => {
			cancelled = true;
			if (id && window.turnstile) window.turnstile.remove(id);
		};
	}, [siteKey, language]);

	return <div ref={ref} className="min-h-[65px]" />;
}

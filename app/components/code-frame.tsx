import { FRAME_MESSAGE, SANDBOX_ATTR, sandboxDocument } from "@server/lib/sandbox";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useDir, useLocale } from "@/lib/i18n";

/**
 * A code component or custom HTML in a sandboxed iframe: no same-origin access, no network, and
 * no scripts unless the Owner turned them on. The frame grows to fit what's inside.
 */
export function CodeFrame({
	html,
	css,
	themeVars,
	scripts = false,
	title,
	minHeight = 60,
}: {
	html: string;
	css: string;
	themeVars: string;
	scripts?: boolean;
	title: string;
	minHeight?: number;
}) {
	const locale = useLocale();
	const dir = useDir();
	const id = useId();
	const ref = useRef<HTMLIFrameElement>(null);
	const [height, setHeight] = useState(minHeight);
	const [origin, setOrigin] = useState<string | undefined>(undefined);
	useEffect(() => setOrigin(window.location.origin), []);
	const doc = useMemo(
		() =>
			sandboxDocument({
				html,
				css,
				frameId: id,
				themeVars,
				scripts,
				origin,
				dir,
				lang: locale,
			}),
		[html, css, id, themeVars, scripts, origin, dir, locale],
	);
	useEffect(() => {
		const onMessage = (e: MessageEvent) => {
			if (e.source !== ref.current?.contentWindow) return;
			const d = e.data as { type?: string; id?: string; height?: number };
			if (d?.type === FRAME_MESSAGE && d.id === id && typeof d.height === "number")
				setHeight(Math.max(20, Math.min(4000, d.height)));
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, [id]);
	// Drawn after hydration: the frame's document has a one-time nonce and needs the page's origin.
	if (!origin) return <div aria-hidden="true" style={{ height }} />;
	return (
		<iframe
			ref={ref}
			title={title}
			sandbox={SANDBOX_ATTR}
			srcDoc={doc}
			loading="lazy"
			referrerPolicy="no-referrer"
			className="block w-full border-0 bg-transparent"
			style={{ height }}
		/>
	);
}

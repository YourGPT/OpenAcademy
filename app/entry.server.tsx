import { getAppContext } from "@server/context";
import { isbot } from "isbot";
import { renderToReadableStream } from "react-dom/server";
import type { EntryContext, RouterContextProvider } from "react-router";
import { ServerRouter } from "react-router";

export const streamTimeout = 5_000;

export default async function handleRequest(
	request: Request,
	responseStatusCode: number,
	responseHeaders: Headers,
	routerContext: EntryContext,
	loadContext: RouterContextProvider,
) {
	let shellRendered = false;
	const userAgent = request.headers.get("user-agent");

	const body = await renderToReadableStream(
		<ServerRouter context={routerContext} url={request.url} />,
		{
			onError(error: unknown) {
				responseStatusCode = 500;
				// Errors while streaming after the shell rendered are logged here.
				if (shellRendered) console.error(error);
			},
			signal: AbortSignal.timeout(streamTimeout + 1000),
		},
	);
	shellRendered = true;

	// Search engines and link previews get the whole page at once.
	if ((userAgent && isbot(userAgent)) || routerContext.isSpaMode) {
		await body.allReady;
	}

	responseHeaders.set("Content-Type", "text/html");
	const head = headCode(request, loadContext);
	return new Response(head ? body.pipeThrough(injectBeforeHeadEnd(head)) : body, {
		headers: responseHeaders,
		status: responseStatusCode,
	});
}

/** The academy's own <head> code from Appearance (analytics, verification tags), on learner pages only. */
function headCode(request: Request, loadContext: RouterContextProvider): string {
	const url = new URL(request.url);
	const path = url.pathname;
	if (path === "/setup" || path === "/admin" || path.startsWith("/admin/")) return "";
	if (url.searchParams.has("preview")) return "";
	try {
		return getAppContext(loadContext).theme.head.trim();
	} catch {
		return "";
	}
}

function injectBeforeHeadEnd(html: string): TransformStream<Uint8Array, Uint8Array> {
	const decoder = new TextDecoder();
	const encoder = new TextEncoder();
	let done = false;
	let carry = "";
	return new TransformStream({
		transform(chunk, controller) {
			if (done) {
				controller.enqueue(chunk);
				return;
			}
			const text = carry + decoder.decode(chunk, { stream: true });
			const at = text.indexOf("</head>");
			if (at === -1) {
				// Keep the tail in case "</head>" is split across chunks.
				carry = text.slice(-6);
				controller.enqueue(encoder.encode(text.slice(0, -6)));
				return;
			}
			done = true;
			carry = "";
			controller.enqueue(encoder.encode(`${text.slice(0, at)}${html}${text.slice(at)}`));
		},
		flush(controller) {
			const rest = carry + decoder.decode();
			if (rest) controller.enqueue(encoder.encode(rest));
		},
	});
}

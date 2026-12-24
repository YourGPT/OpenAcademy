import { translate } from "@locales/index";
import { getAppContext } from "@server/context";
import { unsubscribeUser } from "@server/services/emails";
import { CircleCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api } from "@/lib/api";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { localizedPath } from "@/lib/paths";
import type { RootData } from "@/root";
import type { Route } from "./+types/unsubscribe";

export const handle = { footer: false };

/** Opening the page changes nothing by itself: the browser asks once the page is running. */
export async function loader({ request, context }: Route.LoaderArgs) {
	const { env, db } = getAppContext(context);
	const params = new URL(request.url).searchParams;
	const user = await unsubscribeUser(env, db, params.get("u"), params.get("s"));
	return { valid: !!user, optedIn: !!user?.newsOptIn };
}

export function meta({ matches }: Route.MetaArgs) {
	const root = matches[0]?.loaderData as RootData | undefined;
	if (!root) return [];
	return [
		{ title: `${translate(root.locale, "unsubscribe.title")} · ${root.site.name}` },
		{ name: "robots", content: "noindex" },
		// The address holds a signature.
		{ name: "referrer", content: "no-referrer" },
	];
}

/** The link in course news emails. It works without signing in. */
export default function Unsubscribe({ loaderData }: Route.ComponentProps) {
	const t = useT();
	const locale = useLocale();
	const { site } = useRootData();
	const [params, setParams] = useSearchParams();
	// "Turn back on" is kept in the address, so a reload doesn't unsubscribe them again.
	const kept = params.get("news") === "on" && loaderData.optedIn;
	const [state, setState] = useState<"working" | "off" | "on" | "error">(kept ? "on" : "working");
	const query = params.toString();
	const started = useRef(false);
	const change = useCallback(
		async (action: "unsubscribe" | "resubscribe") => {
			setState("working");
			try {
				await api(`/email/${action}?${query}`, { method: "POST" });
				setState(action === "unsubscribe" ? "off" : "on");
				setParams(
					(prev) => {
						const next = new URLSearchParams(prev);
						if (action === "resubscribe") next.set("news", "on");
						else next.delete("news");
						return next;
					},
					{ replace: true, preventScrollReset: true },
				);
			} catch {
				setState("error");
			}
		},
		[query, setParams],
	);
	useEffect(() => {
		if (!loaderData.valid || started.current) return;
		started.current = true;
		if (!kept) void change("unsubscribe");
	}, [loaderData.valid, kept, change]);
	const button =
		"inline-flex h-10 items-center rounded-lg border px-4 text-sm font-medium text-foreground no-underline hover:bg-zinc-50";
	return (
		<main className="mx-auto flex min-h-[60vh] w-full max-w-md flex-col items-center justify-center gap-4 px-6 py-16 text-center">
			<div aria-live="polite" className="flex flex-col items-center gap-3">
				{state === "off" ? (
					<CircleCheck className="size-8 text-success" aria-hidden="true" />
				) : null}
				<h1 className="m-0 text-2xl font-semibold tracking-[-0.02em]">
					{!loaderData.valid
						? t("unsubscribe.invalid")
						: state === "off"
							? t("unsubscribe.done")
							: state === "working"
								? t("unsubscribe.working")
								: t("unsubscribe.title")}
				</h1>
				<p className="m-0 text-sm leading-relaxed text-muted-foreground">
					{!loaderData.valid
						? t("unsubscribe.invalidBody")
						: state === "off"
							? t("unsubscribe.doneBody", { academy: site.name })
							: state === "on"
								? t("unsubscribe.on")
								: state === "error"
									? t("unsubscribe.error")
									: null}
				</p>
			</div>
			<div className="flex flex-wrap justify-center gap-2">
				{loaderData.valid && state === "off" ? (
					<button type="button" className={button} onClick={() => change("resubscribe")}>
						{t("unsubscribe.undo")}
					</button>
				) : null}
				{loaderData.valid && (state === "on" || state === "error") ? (
					<button type="button" className={button} onClick={() => change("unsubscribe")}>
						{t("unsubscribe.button")}
					</button>
				) : null}
				<Link to={localizedPath("/", locale, site.defaultLocale)} className={button}>
					{t("unsubscribe.home")}
				</Link>
			</div>
		</main>
	);
}

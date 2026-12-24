import { pickText } from "@server/lib/theme";
import { Sparkle } from "lucide-react";
import { LanguageSwitcher, SiteBrand, SmartLink, siteHref } from "@/components/site-header";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { useSiteName, useSiteTheme } from "@/lib/site-theme";
import { cn } from "@/lib/utils";

const SOCIAL: { key: "linkedin" | "x" | "youtube" | "github"; label: string; path: string }[] = [
	{
		key: "linkedin",
		label: "LinkedIn",
		path: "M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-4 0v7h-4v-7a6 6 0 0 1 6-6zM2 9h4v12H2zM4 2a2 2 0 1 1 0 4 2 2 0 0 1 0-4z",
	},
	{ key: "x", label: "X", path: "M4 4l16 16M20 4L4 20" },
	{
		key: "youtube",
		label: "YouTube",
		path: "M2.5 17a24 24 0 0 1 0-10 2 2 0 0 1 1.4-1.4 49.6 49.6 0 0 1 16.2 0A2 2 0 0 1 21.5 7a24 24 0 0 1 0 10 2 2 0 0 1-1.4 1.4 49.6 49.6 0 0 1-16.2 0A2 2 0 0 1 2.5 17M10 15l5-3-5-3z",
	},
	{
		key: "github",
		label: "GitHub",
		path: "M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4M9 18c-4.51 2-5-2-7-2",
	},
];

/** The learner site's footer, drawn the way Appearance › Footer says. */
export function SiteFooter() {
	const t = useT();
	const locale = useLocale();
	const { site } = useRootData();
	const theme = useSiteTheme();
	const name = useSiteName();
	const f = theme.footer;
	const text = (v: Record<string, string>) => pickText(v, locale, site.defaultLocale);
	const copyright =
		text(f.copyright) || t("site.copyright", { year: new Date().getFullYear(), academy: name });
	const tagline = text(theme.tagline);
	const columns = f.columns
		.map((c) => ({
			id: c.id,
			title: text(c.title),
			links: c.links.map((l) => ({
				id: l.id,
				label: text(l.label),
				href: siteHref(l.href, locale, site.defaultLocale),
			})),
		}))
		.filter((c) => c.links.length);
	const socials = f.social ? SOCIAL.filter((s) => f.socialLinks[s.key]) : [];
	const dark = f.dark && theme.mode !== "dark";
	const muted = dark ? "text-[#A8A29E]" : "text-muted-foreground";
	const powered = f.powered ? (
		<a
			href="https://yourgpt.ai"
			target="_blank"
			rel="noreferrer"
			className={cn(
				"flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs no-underline",
				dark ? "border-[#44403C] text-[#E7E5E4]" : "text-foreground",
			)}
		>
			<Sparkle className="size-3.5" aria-hidden="true" />
			{t("site.poweredBy")}
		</a>
	) : null;
	const socialLinks = socials.length ? (
		<span className="flex items-center gap-1">
			{socials.map((s) => (
				<a
					key={s.key}
					href={f.socialLinks[s.key]}
					target="_blank"
					rel="noreferrer"
					title={s.label}
					className={cn(
						"flex size-8 items-center justify-center rounded-lg",
						dark
							? "text-[#D6D3D1] hover:bg-white/10"
							: "text-zinc-600 hover:bg-zinc-100",
					)}
				>
					<svg
						aria-hidden="true"
						width="16"
						height="16"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth="2"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						<path d={s.path} />
					</svg>
					<span className="sr-only">{s.label}</span>
				</a>
			))}
		</span>
	) : null;

	if (f.layout === "simple") {
		const links = columns.flatMap((c) => c.links).slice(0, 5);
		return (
			<footer className={cn("border-t", dark && "border-0 bg-[#1C1917] text-[#D6D3D1]")}>
				<div
					className={cn(
						"mx-auto flex max-w-[1200px] flex-wrap items-center gap-x-5 gap-y-3 px-8 py-5 text-[13px] max-sm:px-4",
						muted,
					)}
				>
					<bdi>{copyright}</bdi>
					<span className="flex-1" />
					{links.map((l) => (
						<SmartLink
							key={l.id}
							href={l.href}
							className="text-current no-underline hover:underline"
						>
							{l.label}
						</SmartLink>
					))}
					{socialLinks}
					{f.language ? <LanguageSwitcher compact /> : null}
					{powered}
				</div>
			</footer>
		);
	}

	return (
		<footer className={cn("border-t", dark && "border-0 bg-[#1C1917] text-[#D6D3D1]")}>
			<div className="mx-auto grid max-w-[1200px] grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-8 px-8 pb-10 pt-14 max-sm:px-4">
				<div className="flex flex-col gap-3">
					<span
						className={cn(
							"flex items-center gap-2.5",
							dark ? "text-[#FAFAF9]" : "text-foreground",
						)}
					>
						<SiteBrand size={30} onDark={dark} />
					</span>
					{tagline ? (
						<p className={cn("m-0 text-sm leading-relaxed", muted)}>
							<bdi>{tagline}</bdi>
						</p>
					) : null}
					{socialLinks}
				</div>
				{columns.map((c) => (
					<div key={c.id} className="flex flex-col gap-2.5 text-sm">
						{c.title ? (
							<h2
								className={cn(
									"m-0 text-sm font-semibold",
									dark ? "text-[#FAFAF9]" : "text-foreground",
								)}
							>
								{c.title}
							</h2>
						) : null}
						{c.links.map((l) => (
							<SmartLink
								key={l.id}
								href={l.href}
								className={cn("no-underline hover:underline", muted)}
							>
								{l.label}
							</SmartLink>
						))}
					</div>
				))}
			</div>
			<div className={cn("border-t", dark && "border-[#292524]")}>
				<div
					className={cn(
						"mx-auto flex max-w-[1200px] flex-wrap items-center gap-x-5 gap-y-3 px-8 py-5 text-[13px] max-sm:px-4",
						muted,
					)}
				>
					<bdi>{copyright}</bdi>
					<span className="flex-1" />
					{f.language ? <LanguageSwitcher compact /> : null}
					{powered}
				</div>
			</div>
		</footer>
	);
}

import { type Locale, localeName } from "@locales/index";
import { pickText } from "@server/lib/theme";
import { ArrowRight, ChevronDown, Globe, Menu, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { AccountMenu, useSwitchLanguage } from "@/components/account-menu";
import { BrandMark } from "@/components/brand";
import { SearchDialog } from "@/components/search-dialog";
import { useSignIn } from "@/components/sign-in/sign-in-provider";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { localizedPath } from "@/lib/paths";
import { useSiteName, useSiteTheme } from "@/lib/site-theme";
import { cn } from "@/lib/utils";

/** A file, such as a PDF from the asset library, is the same in every language and isn't a page. */
const isFile = (href: string) => href.startsWith("/files/");

/** A menu link in the visitor's language: site paths get the language prefix. */
export function siteHref(href: string, locale: Locale, defaultLocale: Locale): string {
	if (!href.startsWith("/") || isFile(href)) return href;
	const [path, hash] = href.split("#");
	const local = localizedPath(path || "/", locale, defaultLocale);
	return hash ? `${local}#${hash}` : local;
}

/** Internal links use the router; others open as plain links. */
export function SmartLink({
	href,
	className,
	children,
	...rest
}: { href: string; className?: string; children: React.ReactNode } & Omit<
	React.AnchorHTMLAttributes<HTMLAnchorElement>,
	"href"
>) {
	if (href.startsWith("/") && !href.includes("#") && !isFile(href))
		return (
			<Link to={href} className={className} {...rest}>
				{children}
			</Link>
		);
	const external = /^https?:\/\//i.test(href) || isFile(href);
	return (
		<a
			href={href}
			className={className}
			{...(external ? { target: "_blank", rel: "noreferrer" } : {})}
			{...rest}
		>
			{children}
		</a>
	);
}

export function LanguageSwitcher({ compact = false }: { compact?: boolean }) {
	const t = useT();
	const locale = useLocale();
	const { site } = useRootData();
	const switchLanguage = useSwitchLanguage();
	if (site.locales.length < 2) return null;
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				aria-label={t("common.language")}
				className={cn(
					"flex h-9 items-center gap-2 rounded-lg px-2.5 text-sm font-medium max-sm:px-2",
					compact ? "text-current hover:bg-current/10" : "border hover:bg-zinc-50",
				)}
			>
				<Globe className="size-3.5 opacity-70" aria-hidden="true" />
				<span className={cn(!compact && "max-sm:sr-only")}>{localeName(locale)}</span>
				<ChevronDown className="size-3.5 opacity-60 max-sm:hidden" aria-hidden="true" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="min-w-40">
				<DropdownMenuRadioGroup
					value={locale}
					onValueChange={(v) => switchLanguage(v as typeof locale)}
				>
					{site.locales.map((l) => (
						<DropdownMenuRadioItem key={l} value={l} lang={l}>
							{localeName(l)}
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** The academy's mark and name; dark templates use the dark logo. */
export function SiteBrand({
	size = 32,
	large = false,
	onDark = false,
}: {
	size?: number;
	large?: boolean;
	/** Drawn on a dark band (a dark footer). */
	onDark?: boolean;
}) {
	const { site } = useRootData();
	const theme = useSiteTheme();
	const name = useSiteName();
	const dark = theme.mode === "dark" || onDark;
	return (
		<>
			<BrandMark
				logoUrl={dark ? site.logoDarkUrl : site.logoUrl}
				size={size}
				inverted={dark}
				className={theme.radius === "round" && !site.logoUrl ? "rounded-full" : undefined}
			/>
			<span
				data-heading={large ? "" : undefined}
				data-brand=""
				className={cn(
					"truncate font-semibold",
					large ? "text-[26px] font-normal max-sm:text-xl" : "text-[15px] max-sm:hidden",
				)}
			>
				{name}
			</span>
		</>
	);
}

/** The learner site's header, drawn the way Appearance › Header says. */
export function SiteHeader({ wide = false }: { wide?: boolean }) {
	const t = useT();
	const locale = useLocale();
	const { site, user } = useRootData();
	const theme = useSiteTheme();
	const { openSignIn } = useSignIn();
	const [searching, setSearching] = useState(false);
	const [menuOpen, setMenuOpen] = useState(false);
	const h = theme.header;
	const home = localizedPath("/", locale, site.defaultLocale);
	const text = (v: Record<string, string>) => pickText(v, locale, site.defaultLocale);
	const announcement = h.announcement ? text(h.announcementText) : "";
	const buttonText = h.button ? text(h.buttonText) : "";
	const items = theme.menu.map((m) => ({
		id: m.id,
		label: text(m.label),
		href: siteHref(m.href, locale, site.defaultLocale),
	}));
	const pill = "rounded-[var(--button-radius)]";

	useEffect(() => {
		if (!h.search) return;
		const onKey = (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
				e.preventDefault();
				setSearching(true);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [h.search]);

	const width = wide ? "max-w-[1600px]" : "max-w-[1200px]";
	// The centered layout gives the menu its own row; the others share one row with the name,
	// so they switch to the burger menu below 1024px.
	const navHidden = h.layout === "centered" ? "max-md:hidden" : "max-lg:hidden";
	const nav = (className?: string) =>
		items.length ? (
			<nav aria-label={site.name} className={cn("flex shrink-0 gap-1", navHidden, className)}>
				{items.map((m) => (
					<SmartLink
						key={m.id}
						href={m.href}
						className="whitespace-nowrap rounded-lg px-2.5 py-2 text-sm text-zinc-600 no-underline hover:bg-zinc-100 hover:text-foreground"
					>
						{m.label}
					</SmartLink>
				))}
			</nav>
		) : null;
	const search = h.search ? (
		<button
			type="button"
			onClick={() => setSearching(true)}
			aria-label={t("search.title")}
			className={cn(
				"flex h-9 shrink-0 items-center gap-2 border bg-background px-2.5 text-sm text-zinc-500 hover:bg-zinc-50",
				h.layout === "centered" ? "rounded-full sm:w-52" : "rounded-lg xl:w-44",
			)}
		>
			<Search className="size-4" aria-hidden="true" />
			{/* In one-row headers the box shrinks to an icon until there's room for the text. */}
			<span
				className={cn(
					"flex-1 text-start max-sm:hidden",
					h.layout !== "centered" && "max-xl:hidden",
				)}
			>
				{t("search.button")}
			</span>
			<kbd
				className={cn(
					"font-mono text-[10px] max-sm:hidden",
					h.layout !== "centered" && "max-xl:hidden",
				)}
			>
				⌘K
			</kbd>
		</button>
	) : null;
	const signIn = user ? (
		<AccountMenu user={user} />
	) : h.signIn ? (
		<button
			type="button"
			onClick={() => openSignIn("signin")}
			className={cn(
				"h-9 shrink-0 px-3 text-[13px] font-medium",
				h.layout === "classic"
					? "rounded-lg border bg-background hover:bg-zinc-50"
					: "rounded-lg hover:bg-zinc-100",
			)}
		>
			{t("common.signIn")}
		</button>
	) : null;
	const cta =
		buttonText && h.buttonLink ? (
			<SmartLink
				href={siteHref(h.buttonLink, locale, site.defaultLocale)}
				className={cn(
					"flex h-9 shrink-0 items-center bg-primary px-4 text-[13px] font-medium text-primary-foreground no-underline hover:bg-primary/90 max-sm:hidden",
					pill,
				)}
			>
				{buttonText}
			</SmartLink>
		) : null;
	const burger = items.length ? (
		<Sheet open={menuOpen} onOpenChange={setMenuOpen}>
			<SheetTrigger
				aria-label={t("site.menu")}
				className={cn(
					"flex size-9 shrink-0 items-center justify-center rounded-lg hover:bg-zinc-100",
					h.layout === "centered" ? "md:hidden" : "lg:hidden",
				)}
			>
				<Menu className="size-5" aria-hidden="true" />
			</SheetTrigger>
			<SheetContent side={locale === "he" ? "left" : "right"} className="w-[300px] gap-0 p-0">
				<SheetTitle className="flex h-16 items-center gap-2.5 border-b px-5 text-foreground">
					<SiteBrand size={28} />
				</SheetTitle>
				<nav aria-label={site.name} className="flex flex-col gap-0.5 p-3">
					{items.map((m) => (
						<SmartLink
							key={m.id}
							href={m.href}
							onClick={() => setMenuOpen(false)}
							className="rounded-lg px-3 py-2.5 text-[15px] text-foreground no-underline hover:bg-zinc-100"
						>
							{m.label}
						</SmartLink>
					))}
				</nav>
				<div className="mt-auto flex flex-col gap-3 border-t p-4">
					{h.language ? <LanguageSwitcher /> : null}
					{buttonText && h.buttonLink ? (
						<SmartLink
							href={siteHref(h.buttonLink, locale, site.defaultLocale)}
							className={cn(
								"flex h-10 items-center justify-center bg-primary text-sm font-medium text-primary-foreground no-underline",
								pill,
							)}
						>
							{buttonText}
						</SmartLink>
					) : null}
				</div>
			</SheetContent>
		</Sheet>
	) : null;

	return (
		<div data-site-header className={cn(h.sticky && "sticky top-0 z-40")}>
			{announcement ? (
				<div className="flex min-h-[38px] items-center justify-center gap-2 bg-primary px-4 py-1.5 text-center text-[13px] font-medium text-primary-foreground">
					{h.announcementLink ? (
						<SmartLink
							href={siteHref(h.announcementLink, locale, site.defaultLocale)}
							className="flex items-center gap-2 text-current no-underline hover:underline"
						>
							<bdi>{announcement}</bdi>
							<ArrowRight className="size-3.5 rtl:rotate-180" aria-hidden="true" />
						</SmartLink>
					) : (
						<bdi>{announcement}</bdi>
					)}
				</div>
			) : null}
			<header
				className={cn(
					"border-b bg-background",
					h.sticky && "supports-[backdrop-filter]:bg-background/85 backdrop-blur",
				)}
			>
				{h.layout === "centered" ? (
					<>
						<div
							className={cn(
								"mx-auto grid h-[72px] grid-cols-[1fr_auto_1fr] items-center gap-4 px-8 max-sm:px-4",
								width,
							)}
						>
							<div className="flex items-center gap-2">
								{burger}
								{search}
								<SearchDialog open={searching} onOpenChange={setSearching} />
							</div>
							<Link
								to={home}
								className="flex min-w-0 items-center gap-2.5 text-foreground no-underline"
							>
								<SiteBrand size={34} large />
							</Link>
							<div className="flex items-center justify-end gap-3">
								{h.language ? (
									<span className="max-sm:hidden">
										<LanguageSwitcher compact />
									</span>
								) : null}
								{signIn}
								{cta}
							</div>
						</div>
						{items.length ? (
							<div className="border-t max-md:hidden">
								{nav("h-11 items-center justify-center gap-5")}
							</div>
						) : null}
					</>
				) : (
					<div
						className={cn(
							"mx-auto flex h-16 items-center gap-4 px-8 max-sm:gap-2 max-sm:px-4 xl:gap-6",
							width,
						)}
					>
						{burger}
						<Link
							to={home}
							className="flex min-w-0 items-center gap-2.5 text-foreground no-underline"
						>
							<SiteBrand />
						</Link>
						{h.layout === "minimal" ? <span className="flex-1" /> : null}
						{nav()}
						{h.layout === "classic" ? <span className="flex-1" /> : null}
						{h.layout === "classic" ? search : null}
						{h.layout === "classic" ? (
							<SearchDialog open={searching} onOpenChange={setSearching} />
						) : null}
						{h.language && h.layout === "classic" ? <LanguageSwitcher /> : null}
						{h.layout === "minimal" ? <span className="max-md:flex-1" /> : null}
						{signIn}
						{cta}
					</div>
				)}
			</header>
		</div>
	);
}

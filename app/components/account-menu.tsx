import { type Locale, localeName } from "@locales/index";
import { can } from "@server/lib/permissions";
import type { SessionUser } from "@server/lib/session";
import { Award, BookOpen, Globe, LayoutDashboard, LogOut, Mail, Settings } from "lucide-react";
import { useState } from "react";
import { Link, useLocation, useNavigate, useRevalidator } from "react-router";
import { toast } from "sonner";
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from "@/components/ui/drawer";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { useIsPhone } from "@/hooks/use-media-query";
import { api } from "@/lib/api";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { localizedPath, splitLocale } from "@/lib/paths";
import { cn } from "@/lib/utils";

export function initials(user: Pick<SessionUser, "name" | "email">): string {
	const source = user.name?.trim();
	if (source) {
		const parts = source.split(/\s+/);
		return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? parts[0]?.[1] ?? "")).toUpperCase();
	}
	return user.email.slice(0, 2).toUpperCase();
}

function Avatar({ user, size }: { user: SessionUser; size: number }) {
	return (
		<span
			aria-hidden="true"
			className="flex shrink-0 items-center justify-center rounded-full bg-blue-100 font-semibold text-blue-700"
			style={{ width: size, height: size, fontSize: size >= 40 ? 14 : 13 }}
		>
			{initials(user)}
		</span>
	);
}

/** Switches the page's language, and remembers it for signed-in learners. */
export function useSwitchLanguage() {
	const navigate = useNavigate();
	const location = useLocation();
	const { site, user } = useRootData();
	return (next: Locale) => {
		if (user) void api("/me", { method: "PATCH", body: { locale: next } }).catch(() => {});
		// The address bar, not loader data, so the switch is right after any revalidation.
		const { rest } = splitLocale(location.pathname, site.locales, site.defaultLocale);
		navigate(`${localizedPath(rest, next, site.defaultLocale)}${location.search}`);
	};
}

function LanguageSegments({ onPick }: { onPick: (l: Locale) => void }) {
	const t = useT();
	const locale = useLocale();
	const { site } = useRootData();
	return (
		<div
			role="radiogroup"
			aria-label={t("common.language")}
			className="flex gap-0.5 rounded-lg bg-zinc-100 p-[3px]"
		>
			{site.locales.map((l) => (
				// biome-ignore lint/a11y/useSemanticElements: a segmented control, styled as in the design
				<button
					key={l}
					type="button"
					role="radio"
					aria-checked={l === locale}
					lang={l}
					onClick={() => onPick(l)}
					className={cn(
						"h-7 flex-1 rounded-md text-xs font-medium",
						l === locale
							? "bg-white text-zinc-950 shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
							: "text-zinc-600",
					)}
				>
					{localeName(l)}
				</button>
			))}
		</div>
	);
}

/** The avatar's menu: a popover on larger screens, a bottom sheet on phones. */
export function AccountMenu({ user }: { user: SessionUser }) {
	const t = useT();
	const locale = useLocale();
	const { site } = useRootData();
	const isPhone = useIsPhone();
	const revalidator = useRevalidator();
	const navigate = useNavigate();
	const switchLanguage = useSwitchLanguage();
	const [open, setOpen] = useState(false);
	const [news, setNews] = useState(user.newsOptIn);
	const myLearning = localizedPath("/my-learning", locale, site.defaultLocale);
	const staff = can(user.role, "admin.access");

	async function toggleNews(value: boolean) {
		setNews(value);
		try {
			await api("/me", { method: "PATCH", body: { newsOptIn: value } });
		} catch {
			setNews(!value);
			toast.error(t("signIn.errors.generic"));
		}
	}

	async function signOut() {
		setOpen(false);
		await api("/auth/sign-out", { method: "POST" }).catch(() => {});
		toast(t("account.signedOut"));
		navigate(localizedPath("/", locale, site.defaultLocale));
		void revalidator.revalidate();
	}

	const trigger = (
		<button
			type="button"
			aria-label={t("common.account")}
			aria-haspopup={isPhone ? "dialog" : "menu"}
			aria-expanded={open}
			onClick={isPhone ? () => setOpen(true) : undefined}
			className={cn(
				"flex size-9 items-center justify-center rounded-full bg-blue-100 text-[13px] font-semibold text-blue-700",
				open && "ring-[3px] ring-blue-600/35",
			)}
		>
			{initials(user)}
		</button>
	);

	if (isPhone) {
		return (
			<>
				{trigger}
				<Drawer open={open} onOpenChange={setOpen}>
					<DrawerContent className="rounded-t-[22px] border-0 px-4 pb-[calc(28px+env(safe-area-inset-bottom))]">
						<DrawerTitle className="sr-only">{t("common.account")}</DrawerTitle>
						<DrawerDescription className="sr-only">{user.email}</DrawerDescription>
						<div className="flex items-center gap-3 px-1 pb-2.5 pt-4">
							<Avatar user={user} size={40} />
							<div className="flex min-w-0 flex-col">
								<span dir="ltr" className="truncate font-semibold rtl:text-right">
									{user.email}
								</span>
								<span className="text-xs text-muted-foreground">
									{t("account.signedInOnDevice")}
								</span>
							</div>
						</div>
						<nav className="flex flex-col">
							<SheetRow
								icon={BookOpen}
								to={myLearning}
								onNavigate={() => setOpen(false)}
							>
								{t("account.myLearning")}
							</SheetRow>
							<SheetRow
								icon={Award}
								to={`${myLearning}#certificates`}
								value="0"
								onNavigate={() => setOpen(false)}
							>
								{t("account.certificates")}
							</SheetRow>
							{staff ? (
								<SheetRow
									icon={LayoutDashboard}
									to="/admin"
									onNavigate={() => setOpen(false)}
								>
									{t("common.openAdmin")}
								</SheetRow>
							) : null}
						</nav>
						<div className="flex flex-col gap-2.5 border-b border-zinc-100 px-1 py-3">
							<span className="flex items-center gap-3 text-[15px]">
								<Globe className="size-[18px] text-zinc-600" aria-hidden="true" />
								{t("common.language")}
							</span>
							<LanguageSegments
								onPick={(l) => {
									setOpen(false);
									switchLanguage(l);
								}}
							/>
						</div>
						<label className="flex h-12 items-center gap-3 border-b border-zinc-100 px-1 text-[15px]">
							<Mail className="size-[18px] text-zinc-600" aria-hidden="true" />
							<span className="flex-1">{t("account.courseNews")}</span>
							<Switch checked={news} onCheckedChange={toggleNews} />
						</label>
						<button
							type="button"
							onClick={signOut}
							className="flex h-12 items-center gap-3 px-1 text-start text-[15px] text-red-700"
						>
							<LogOut className="size-[18px] rtl:rotate-180" aria-hidden="true" />
							{t("common.signOut")}
						</button>
					</DrawerContent>
				</Drawer>
			</>
		);
	}

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>{trigger}</PopoverTrigger>
			<PopoverContent
				align="end"
				sideOffset={8}
				className="w-[330px] overflow-hidden rounded-[14px] border p-0 shadow-[0_24px_48px_-16px_rgba(0,0,0,0.25)]"
			>
				<div className="flex items-center gap-3 p-4">
					<Avatar user={user} size={40} />
					<div className="flex min-w-0 flex-1 flex-col">
						<span dir="ltr" className="truncate font-semibold rtl:text-right">
							{user.email}
						</span>
						<span className="text-xs text-muted-foreground">
							{t("account.signedInWithCode")}
						</span>
					</div>
				</div>
				<nav className="border-t p-1.5">
					<MenuLink icon={BookOpen} to={myLearning} onNavigate={() => setOpen(false)}>
						{t("account.myLearning")}
					</MenuLink>
					<MenuLink
						icon={Award}
						to={`${myLearning}#certificates`}
						value="0"
						onNavigate={() => setOpen(false)}
					>
						{t("account.certificates")}
					</MenuLink>
					{staff ? (
						<MenuLink
							icon={LayoutDashboard}
							to="/admin"
							onNavigate={() => setOpen(false)}
						>
							{t("common.openAdmin")}
						</MenuLink>
					) : null}
				</nav>
				<div className="flex flex-col gap-2.5 border-t px-4 py-2.5">
					<span className="flex items-center gap-2.5">
						<Globe className="size-4 text-zinc-600" aria-hidden="true" />
						<span className="flex-1">{t("common.language")}</span>
					</span>
					<LanguageSegments
						onPick={(l) => {
							setOpen(false);
							switchLanguage(l);
						}}
					/>
					<label className="flex items-center gap-2.5">
						<Mail className="size-4 text-zinc-600" aria-hidden="true" />
						<span className="flex-1">{t("account.courseNews")}</span>
						<Switch
							checked={news}
							onCheckedChange={toggleNews}
							aria-label={t("account.courseNews")}
						/>
					</label>
				</div>
				<div className="border-t p-1.5">
					<MenuLink icon={Settings} to={myLearning} onNavigate={() => setOpen(false)}>
						{t("account.accountSettings")}
					</MenuLink>
					<button
						type="button"
						onClick={signOut}
						className="flex h-[38px] w-full items-center gap-2.5 rounded-lg px-2.5 text-start text-sm text-red-700 hover:bg-red-50"
					>
						<LogOut className="size-4 rtl:rotate-180" aria-hidden="true" />
						{t("common.signOut")}
					</button>
				</div>
			</PopoverContent>
		</Popover>
	);
}

function MenuLink({
	icon: Icon,
	to,
	value,
	children,
	onNavigate,
}: {
	icon: typeof BookOpen;
	to: string;
	value?: string;
	children: React.ReactNode;
	onNavigate: () => void;
}) {
	return (
		<Link
			to={to}
			onClick={onNavigate}
			className="flex h-[38px] items-center gap-2.5 rounded-lg px-2.5 text-foreground no-underline hover:bg-zinc-100"
		>
			<Icon className="size-4 text-zinc-600" aria-hidden="true" />
			<span className="flex-1">{children}</span>
			{value ? <span className="text-xs text-muted-foreground">{value}</span> : null}
		</Link>
	);
}

function SheetRow({
	icon: Icon,
	to,
	value,
	children,
	onNavigate,
}: {
	icon: typeof BookOpen;
	to: string;
	value?: string;
	children: React.ReactNode;
	onNavigate: () => void;
}) {
	return (
		<Link
			to={to}
			onClick={onNavigate}
			className="flex h-12 items-center gap-3 border-b border-zinc-100 px-1 text-[15px] text-foreground no-underline"
		>
			<Icon className="size-[18px] text-zinc-600" aria-hidden="true" />
			<span className="flex-1">{children}</span>
			{value ? <span className="text-[13px] text-muted-foreground">{value}</span> : null}
		</Link>
	);
}

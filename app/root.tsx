import { isLocale, type Locale, localeDir } from "@locales/index";
import { getAppContext } from "@server/context";
import { siteOrigin } from "@server/env";
import { can } from "@server/lib/permissions";
import { isDark, safeCss, themeCss } from "@server/lib/theme";
import { readTheme } from "@server/services/theme";
import { useEffect } from "react";
import {
	isRouteErrorResponse,
	Link,
	Links,
	Meta,
	Outlet,
	Scripts,
	ScrollRestoration,
	useRouteLoaderData,
} from "react-router";
import type { Route } from "./+types/root";
import "./app.css";
import { translate } from "@locales/index";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import { markHydrated } from "@/lib/hydration";
import { localizedPath, pagePath, splitLocale } from "@/lib/paths";
import { usePreviewBridge, usePreviewState } from "@/lib/preview";

export async function loader({ request, params, context }: Route.LoaderArgs) {
	const { env, session, site, db, theme: published } = getAppContext(context);
	// Revalidation asks for /he.data (or /_root.data for "/"), so read the page's own path.
	const pathname = pagePath(new URL(request.url).pathname);
	const adminArea =
		pathname === "/setup" || pathname === "/admin" || pathname.startsWith("/admin/");
	const split = splitLocale(pathname, site.locales, site.defaultLocale);
	const fromParam =
		params.lang && site.locales.includes(params.lang as Locale) ? params.lang : null;
	const picked = fromParam ?? split.locale;
	const locale: Locale = adminArea ? "en" : isLocale(picked) ? picked : "en";
	// The editors' live preview: the team sees the latest published theme, straight from the database.
	const preview =
		!adminArea &&
		new URL(request.url).searchParams.has("preview") &&
		can(session?.user.role ?? null, "admin.access");
	const theme = adminArea ? null : preview ? await readTheme(db) : published;
	return {
		locale,
		adminArea,
		origin: siteOrigin(env, request),
		pathWithoutLocale: split.rest,
		user: session?.user ?? null,
		theme,
		preview,
		site: {
			name: site.academyName,
			logoUrl: site.logoUrl,
			logoDarkUrl: site.logoDarkUrl,
			faviconUrl: site.faviconUrl,
			tutor: site.tutor,
			locales: site.locales,
			defaultLocale: site.defaultLocale,
			setupComplete: site.setupComplete,
		},
		emailFrom: env.EMAIL_FROM,
		turnstileSiteKey:
			env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET ? env.TURNSTILE_SITE_KEY : null,
	};
}

export type RootData = Awaited<ReturnType<typeof loader>>;

export function Layout({ children }: { children: React.ReactNode }) {
	const data = useRouteLoaderData("root") as RootData | undefined;
	// The layout's effect runs after every route's, once the whole page has hydrated.
	useEffect(markHydrated, []);
	const live = usePreviewState();
	const theme = (data?.preview && live.theme) || data?.theme || null;
	const locale = data?.locale ?? "en";
	const alternates =
		data && !data.adminArea && data.site.locales.length > 1
			? data.site.locales.map((l) => ({
					hrefLang: l,
					href: `${data.origin}${localizedPath(data.pathWithoutLocale, l, data.site.defaultLocale)}`,
				}))
			: [];
	return (
		<html lang={locale} dir={localeDir(locale)}>
			<head>
				<meta charSet="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<meta
					name="theme-color"
					content={
						theme && isDark(theme)
							? "#09090B"
							: theme?.mode === "warm"
								? "#FAF7F2"
								: "#ffffff"
					}
				/>
				<Meta />
				<Links />
				<link rel="icon" href={data?.site.faviconUrl ?? "/favicon.ico"} />
				{data?.preview ? <meta name="robots" content="noindex" /> : null}
				{/* Start on the academy's own fonts right away: the text waits for them less. */}
				{[...new Set([theme?.fonts.heading?.url, theme?.fonts.body?.url])].map((url) =>
					url ? (
						<link
							key={url}
							rel="preload"
							as="font"
							href={url}
							crossOrigin="anonymous"
						/>
					) : null,
				)}
				{theme ? (
					// The template's colors, corners and fonts, then the academy's own CSS.
					<style
						id="academy-theme"
						// biome-ignore lint/security/noDangerouslySetInnerHtml: generated from the validated theme
						dangerouslySetInnerHTML={{ __html: themeCss(theme) }}
					/>
				) : null}
				{theme?.css ? (
					<style
						id="academy-custom-css"
						// biome-ignore lint/security/noDangerouslySetInnerHtml: written by the Owner or an Admin in Appearance
						dangerouslySetInnerHTML={{ __html: safeCss(theme.css) }}
					/>
				) : null}
				{data && !data.adminArea ? (
					<link
						rel="canonical"
						href={`${data.origin}${localizedPath(data.pathWithoutLocale, locale, data.site.defaultLocale)}`}
					/>
				) : null}
				{alternates.map((a) => (
					<link key={a.hrefLang} rel="alternate" hrefLang={a.hrefLang} href={a.href} />
				))}
				{alternates.length ? (
					<link
						rel="alternate"
						hrefLang="x-default"
						href={`${data!.origin}${data!.pathWithoutLocale}`}
					/>
				) : null}
			</head>
			<body>
				<TooltipProvider delayDuration={300}>{children}</TooltipProvider>
				<Toaster />
				<ScrollRestoration />
				<Scripts />
			</body>
		</html>
	);
}

export default function App() {
	const data = useRouteLoaderData("root") as RootData | undefined;
	usePreviewBridge(Boolean(data?.preview));
	return <Outlet />;
}

function SignOutLink() {
	return (
		<button
			type="button"
			className="text-sm font-medium underline underline-offset-4"
			onClick={async () => {
				await api("/auth/sign-out", { method: "POST" }).catch(() => {});
				window.location.assign("/sign-in");
			}}
		>
			Sign out
		</button>
	);
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
	const data = useRouteLoaderData("root") as RootData | undefined;
	const locale = data?.locale ?? "en";
	const notFound = isRouteErrorResponse(error) && error.status === 404;
	const forbidden = isRouteErrorResponse(error) && error.status === 403;
	if (!notFound && !forbidden) console.error(error);
	const home = data ? localizedPath("/", locale, data.site.defaultLocale) : "/";
	const title = notFound
		? translate(locale, "errors.notFoundTitle")
		: forbidden
			? "You don't have access to this page"
			: translate(locale, "errors.errorTitle");
	return (
		<main className="flex min-h-svh flex-col items-center justify-center gap-4 p-8 text-center">
			<title>{data ? `${title} · ${data.site.name}` : title}</title>
			<p className="font-mono text-xs text-muted-foreground">
				{notFound ? "404" : forbidden ? "403" : "500"}
			</p>
			<h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
			<p className="max-w-sm text-muted-foreground">
				{notFound
					? translate(locale, "errors.notFoundSub")
					: forbidden
						? data?.user
							? `You're signed in as ${data.user.email}, which has no role here. Ask the academy's Owner or an Admin to invite this email, or sign out and use the email you were invited with.`
							: "Ask the academy's Owner or an Admin to give you a role."
						: translate(locale, "errors.errorSub")}
			</p>
			{forbidden && data?.user ? <SignOutLink /> : null}
			<Link
				to={home}
				className="inline-flex h-9 items-center rounded-lg bg-primary px-4 font-medium text-primary-foreground"
			>
				{translate(locale, "errors.goHome")}
			</Link>
			{import.meta.env.DEV && error instanceof Error ? (
				<pre className="mt-6 max-w-2xl overflow-auto rounded-lg bg-muted p-4 text-left text-xs">
					{error.stack}
				</pre>
			) : null}
		</main>
	);
}

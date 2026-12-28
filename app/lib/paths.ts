import type { Locale } from "@locales/index";

/**
 * `path` with exactly one slash in front, so it's always a page of this site. A browser reads two,
 * or a backslash, as the start of another site's address, and drops tabs and line breaks first.
 */
export function ownPath(path: string): string {
	return `/${path.replace(/[\t\n\r]/g, "").replace(/^[/\\]+/, "")}`;
}

/** The path for `path` in `locale`: no prefix for the default language, /es/… for others. */
export function localizedPath(path: string, locale: Locale, defaultLocale: Locale): string {
	const clean = ownPath(path);
	if (locale === defaultLocale) return clean;
	return clean === "/" ? `/${locale}` : `/${locale}${clean}`;
}

/** Splits a pathname into its language prefix (if any) and the rest. */
export function splitLocale(
	pathname: string,
	locales: readonly string[],
	defaultLocale: string,
): { locale: string; rest: string; prefixed: boolean } {
	const [, first, ...more] = pathname.split("/");
	if (first && first !== defaultLocale && locales.includes(first)) {
		return { locale: first, rest: `/${more.join("/")}`, prefixed: true };
	}
	return { locale: defaultLocale, rest: pathname || "/", prefixed: false };
}

/** Only same-site paths are allowed as redirect targets after sign-in. */
export function safeNext(next: string | null | undefined, fallback = "/"): string {
	if (!next?.startsWith("/")) return fallback;
	// Read the way a browser reads it.
	const here = "https://academy.invalid";
	if (!URL.canParse(next, here)) return fallback;
	const { origin, pathname, search, hash } = new URL(next, here);
	return origin === here && !pathname.startsWith("//") ? `${pathname}${search}${hash}` : fallback;
}

/**
 * The page path behind a React Router data request: /he.data → /he. A path that ends in a
 * slash is asked for as …/_.data, so /_.data → / and /es/_.data → /es (older versions used
 * /_root.data for /).
 */
export function pagePath(pathname: string): string {
	if (pathname === "/_root.data") return "/";
	if (pathname.endsWith("/_.data")) {
		const path = pathname.slice(0, -"/_.data".length);
		return path || "/";
	}
	return pathname.endsWith(".data") ? pathname.slice(0, -".data".length) : pathname;
}

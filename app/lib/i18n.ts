import { type Locale, localeDir, type MessageKey, translate, type Vars } from "@locales/index";
import { useRouteLoaderData } from "react-router";
import type { RootData } from "@/root";

export function useRootData(): RootData {
	const data = useRouteLoaderData("root") as RootData | undefined;
	if (!data) throw new Error("Root loader data is missing");
	return data;
}

export function useLocale(): Locale {
	return useRootData().locale;
}

/** `t("signIn.sendCode")` in the page's language. */
export function useT() {
	const locale = useLocale();
	return (key: MessageKey, vars?: Vars) => translate(locale, key, vars);
}

export function useDir(): "ltr" | "rtl" {
	return localeDir(useLocale());
}

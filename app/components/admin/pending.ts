import { useLocation, useNavigation } from "react-router";

/** These cover the whole screen, without the admin's frame, so the page stays until they open. */
const FULL_SCREEN = /^\/admin\/(appearance$|pages\/|emails\/|components\/)/;

export const inSettings = (path: string) => /^\/admin\/settings(\/|$)/.test(path);

/** The admin page being opened, from the click until it's ready. Null for changes within a page. */
export function usePendingPath(): string | null {
	const navigation = useNavigation();
	const { pathname } = useLocation();
	if (navigation.state !== "loading") return null;
	const next = navigation.location.pathname.replace(/\/+$/, "");
	if (next === pathname.replace(/\/+$/, "")) return null;
	return /^\/admin(\/|$)/.test(next) && !FULL_SCREEN.test(next) ? next : null;
}

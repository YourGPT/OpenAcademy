import { useEffect, useState } from "react";

/** Matches a media query in the browser; `false` during server rendering. */
export function useMediaQuery(query: string): boolean {
	const [matches, setMatches] = useState(false);
	useEffect(() => {
		const mql = window.matchMedia(query);
		const update = () => setMatches(mql.matches);
		update();
		mql.addEventListener("change", update);
		return () => mql.removeEventListener("change", update);
	}, [query]);
	return matches;
}

/** Phones get bottom sheets instead of popups. */
export const useIsPhone = () => useMediaQuery("(max-width: 639px)");

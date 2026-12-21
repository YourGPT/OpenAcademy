import { useEffect, useState } from "react";

/**
 * "UTC" on the server and while hydrating, then the visitor's own time zone. Dates format the same
 * on both sides (no hydration mismatch), and end up in local time once the page is interactive.
 */
export function useTimeZone(): string | undefined {
	const [timeZone, setTimeZone] = useState<string | undefined>("UTC");
	useEffect(() => setTimeZone(undefined), []);
	return timeZone;
}

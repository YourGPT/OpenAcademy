/** "in 48 minutes" in the reader's language, for a wait in seconds. */
export function waitText(seconds: number, locale: string): string {
	const relative = new Intl.RelativeTimeFormat(locale);
	return seconds < 60
		? relative.format(Math.max(1, Math.ceil(seconds)), "second")
		: relative.format(Math.ceil(seconds / 60), "minute");
}

/** A running countdown, such as 0:42. */
export function countdown(seconds: number): string {
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

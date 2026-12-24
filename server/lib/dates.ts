/**
 * A date someone sent: milliseconds, or ISO 8601 text. Null when it isn't a real one, such as
 * 2026-13-45, or 2026-02-30, which JavaScript would turn into March 2.
 */
export function parseDate(value: unknown): Date | null {
	const date = new Date(typeof value === "number" ? value : String(value));
	if (Number.isNaN(date.getTime())) return null;
	const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
	if (day) {
		const [y, m, d] = day.slice(1).map(Number);
		if (new Date(Date.UTC(y, m - 1, d)).getUTCDate() !== d) return null;
	}
	return date;
}

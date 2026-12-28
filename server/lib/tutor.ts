/**
 * The tutor is the admin's YourGPT chatbot, known by its widget ID. People also paste the whole
 * install code, so the ID is found in it. The pasted HTML itself is never kept or put on a page.
 */
const PATTERNS = [
	/data-widget\s*=\s*["']([^"']+)["']/i,
	/\swidget\s*=\s*["']([^"']+)["']/i,
	/YGC_WIDGET_ID\s*=\s*["']([^"']+)["']/i,
	/widgetId\s*:\s*["']([^"']+)["']/i,
];

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{3,127}$/;

export function parseWidgetId(code: string): string | null {
	const trimmed = code.trim();
	if (!trimmed) return null;
	if (ID.test(trimmed)) return trimmed; // they pasted just the ID
	for (const re of PATTERNS) {
		const id = re.exec(trimmed)?.[1]?.trim();
		if (id && ID.test(id) && !id.includes("YOUR_WIDGET_ID")) return id;
	}
	return null;
}

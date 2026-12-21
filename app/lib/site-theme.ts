import { defaultTheme, type Theme } from "@server/lib/theme";
import { useRootData } from "@/lib/i18n";
import { usePreviewState } from "@/lib/preview";

/** The theme the site is drawn with: the editor's unsaved changes in its preview, else the published one. */
export function useSiteTheme(): Theme {
	const data = useRootData();
	const live = usePreviewState();
	return (data.preview && live.theme) || data.theme || defaultTheme();
}

/** The academy's name, as typed in the editor while previewing. */
export function useSiteName(): string {
	const data = useRootData();
	const live = usePreviewState();
	return (data.preview && live.name) || data.site.name;
}

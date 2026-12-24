import { useTimeZone } from "@/hooks/use-time-zone";

/** A date (with its time, if asked) in the admin's own time zone. */
export function LocalDate({ at, time = false }: { at: number; time?: boolean }) {
	const timeZone = useTimeZone();
	return (
		<time dateTime={new Date(at).toISOString()}>
			{new Date(at).toLocaleString("en", {
				timeZone,
				month: "short",
				day: "numeric",
				...(time ? { hour: "numeric", minute: "2-digit" } : {}),
			})}
		</time>
	);
}

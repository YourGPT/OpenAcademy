import { FONT_STACKS, PRESETS, type TemplateInfo } from "@server/lib/theme";
import { cn } from "@/lib/utils";

/** A small drawing of a template, from its look. */
export function TemplateThumb({ info }: { info: TemplateInfo }) {
	const l = info.look;
	const preset = PRESETS[l.preset];
	const dark = l.mode === "dark";
	const bg =
		info.colors?.background ?? (dark ? "#09090B" : l.mode === "warm" ? "#FAF7F2" : "#FFFFFF");
	const fg =
		info.colors?.foreground ?? (dark ? "#FAFAFA" : l.mode === "warm" ? "#1C1917" : "#18181B");
	const accent = info.colors?.accent ?? (dark ? preset.accent : preset.primary);
	const radius = { sharp: "2px", soft: "6px", round: "999px" }[l.radius];
	return (
		<div
			aria-hidden="true"
			className="flex h-[132px] flex-col gap-2.5 overflow-hidden rounded-lg border p-3"
			style={{ background: bg, color: fg }}
		>
			<div
				className={cn(
					"flex items-center gap-1.5",
					l.headerLayout === "centered" ? "justify-center" : "justify-between",
				)}
			>
				<span className="flex items-center gap-1.5">
					<span className="size-3 rounded-sm" style={{ background: accent }} />
					<span
						className="h-1.5 w-10 rounded-full"
						style={{ background: fg, opacity: 0.7 }}
					/>
				</span>
				{l.headerLayout !== "centered" ? (
					<span
						className="h-3 w-8"
						style={{ background: accent, borderRadius: radius }}
					/>
				) : null}
			</div>
			<div
				className={cn(
					"flex flex-col gap-1.5 pt-1",
					l.headerLayout === "minimal" && "items-center",
				)}
			>
				<span
					className="text-[15px] leading-tight"
					style={{
						fontFamily: FONT_STACKS[l.font].head,
						fontWeight: l.font === "serif" ? 400 : 600,
					}}
				>
					Learn with confidence
				</span>
				<span
					className="h-1.5 w-3/4 rounded-full"
					style={{ background: fg, opacity: 0.25 }}
				/>
				<span
					className="mt-1 h-4 w-16"
					style={{ background: accent, borderRadius: radius }}
				/>
			</div>
			<div className="mt-auto flex gap-1.5">
				{[0, 1, 2].map((i) => (
					<span
						key={i}
						className="h-4 flex-1 rounded"
						style={{ background: fg, opacity: dark ? 0.15 : 0.08 }}
					/>
				))}
			</div>
		</div>
	);
}

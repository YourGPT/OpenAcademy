import { Check, Copy, Eye, EyeOff, Globe, Link2 } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";

export type PillTone = "ok" | "warn" | "info" | "off" | "error";

const PILL: Record<PillTone, string> = {
	ok: "border-success-line bg-success-soft text-success",
	warn: "border-warning-line bg-warning-soft text-amber-800",
	info: "border-info-line bg-info-soft text-info",
	off: "border-zinc-200 bg-zinc-100 text-zinc-600",
	error: "border-red-200 bg-red-50 text-red-700",
};

export function Pill({
	tone,
	children,
	className,
}: {
	tone: PillTone;
	children: React.ReactNode;
	className?: string;
}) {
	return (
		<span
			className={cn(
				"inline-flex items-center whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium",
				PILL[tone],
				className,
			)}
		>
			{children}
		</span>
	);
}

export const STATUS_LABEL = {
	published: "Published",
	review: "In review",
	draft: "Draft",
} as const;
export const STATUS_TONE: Record<keyof typeof STATUS_LABEL, PillTone> = {
	published: "ok",
	review: "warn",
	draft: "off",
};

export const VISIBILITY = {
	public: { label: "Public", icon: Globe },
	link: { label: "Link only", icon: Link2 },
	hidden: { label: "Hidden", icon: EyeOff },
} as const;

/** A course's badge. Hidden wins over Published: learners can't see a hidden course. */
export function CourseStatus({
	published,
	visibility,
}: {
	published: boolean;
	visibility: keyof typeof VISIBILITY;
}) {
	if (!published) return <Pill tone="off">Draft</Pill>;
	if (visibility === "hidden") return <Pill tone="off">Hidden</Pill>;
	return <Pill tone="ok">Published</Pill>;
}

export function VisibilityLabel({ value }: { value: keyof typeof VISIBILITY }) {
	const v = VISIBILITY[value];
	return (
		<span className="inline-flex items-center gap-1.5 text-zinc-600">
			<v.icon className="size-3.5" aria-hidden="true" />
			{v.label}
		</span>
	);
}

/** Language codes as chips: solid when every video has it, outlined when only some do. */
export function LangChips({
	items,
	size = "sm",
}: {
	items: { code: string; every?: boolean }[];
	size?: "sm" | "xs";
}) {
	if (!items.length) return <span className="text-xs text-muted-foreground">—</span>;
	return (
		<span className="flex flex-wrap gap-1">
			{items.map((l) => (
				<span
					key={l.code}
					title={l.every === false ? "In some videos" : undefined}
					className={cn(
						"rounded font-mono font-medium uppercase",
						size === "xs" ? "px-1 py-px text-[10px]" : "px-1.5 py-0.5 text-[11px]",
						l.every === false
							? "border border-zinc-300 text-zinc-600"
							: "bg-zinc-900 text-zinc-50",
					)}
				>
					{l.code}
				</span>
			))}
		</span>
	);
}

export function PageTitle({
	title,
	sub,
	actions,
	badge,
}: {
	title: string;
	sub?: React.ReactNode;
	actions?: React.ReactNode;
	badge?: React.ReactNode;
}) {
	return (
		<div className="flex flex-wrap items-end justify-between gap-4">
			<div className="flex min-w-0 flex-col gap-1">
				<div className="flex flex-wrap items-center gap-2.5">
					<h1 className="m-0 text-2xl font-semibold tracking-[-0.02em]">{title}</h1>
					{badge}
				</div>
				{sub ? (
					<p className="m-0 max-w-2xl text-sm leading-[1.55] text-muted-foreground">
						{sub}
					</p>
				) : null}
			</div>
			{actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
		</div>
	);
}

export const buttonClass = {
	primary:
		"inline-flex h-9 items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 text-sm font-medium text-zinc-50 no-underline hover:bg-zinc-800 disabled:opacity-50",
	outline:
		"inline-flex h-9 items-center gap-1.5 rounded-lg border bg-white px-3.5 text-sm font-medium text-foreground no-underline hover:bg-zinc-50 disabled:opacity-50",
	ghost: "inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-zinc-600 hover:bg-zinc-100 disabled:opacity-50",
};

/** Copies text, and says so for a moment. */
export function CopyButton({
	text,
	label = "Copy",
	name,
}: {
	text: string;
	label?: string /** What it copies, for screen readers. */;
	name?: string;
}) {
	const [done, setDone] = useState(false);
	return (
		<button
			type="button"
			aria-label={name && !done ? `${label} ${name}` : undefined}
			onClick={async () => {
				await navigator.clipboard.writeText(text);
				setDone(true);
				setTimeout(() => setDone(false), 1500);
			}}
			className={cn(buttonClass.outline, "h-8 shrink-0 text-[13px]")}
		>
			{done ? (
				<Check className="size-3.5 text-success" aria-hidden="true" />
			) : (
				<Copy className="size-3.5" aria-hidden="true" />
			)}
			{done ? "Copied" : label}
		</button>
	);
}

export function formatDuration(seconds: number | null | undefined): string {
	if (!seconds) return "—";
	const s = Math.round(seconds);
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const sec = s % 60;
	if (h) return `${h} h ${m} min`;
	if (m >= 10) return `${m} min`;
	return `${m}:${String(sec).padStart(2, "0")}`;
}

export function EmptyState({
	icon: Icon = Eye,
	title,
	children,
}: {
	icon?: typeof Eye;
	title: string;
	children?: React.ReactNode;
}) {
	return (
		<div className="flex flex-col items-center gap-2 rounded-xl border border-dashed px-6 py-12 text-center">
			<Icon className="size-5 text-muted-foreground" aria-hidden="true" />
			<p className="m-0 font-medium">{title}</p>
			{children ? <div className="text-sm text-muted-foreground">{children}</div> : null}
		</div>
	);
}

/** Who did what, newest first. */
export function ActivityList({
	items,
	when,
	icon,
}: {
	items: { id: string; who: string; what: string; at: number }[];
	when: (at: number) => string;
	icon?: (who: string) => React.ReactNode;
}) {
	if (!items.length)
		return (
			<p className="m-0 rounded-xl border border-dashed p-5 text-sm text-muted-foreground">
				Nothing yet.
			</p>
		);
	return (
		<ul className="m-0 flex list-none flex-col divide-y rounded-xl border p-0">
			{items.map((a) => (
				<li key={a.id} className="flex items-center gap-3 px-4 py-3 text-sm">
					{icon?.(a.who)}
					<span className="min-w-0 flex-1 wrap-anywhere">
						<span className="font-medium">{a.who}</span>{" "}
						<span className="text-zinc-600">{a.what}</span>
					</span>
					<span className="shrink-0 text-xs text-muted-foreground">{when(a.at)}</span>
				</li>
			))}
		</ul>
	);
}

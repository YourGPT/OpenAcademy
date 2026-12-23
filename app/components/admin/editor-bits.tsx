import { type Locale, localeName } from "@locales/index";
import {
	ChevronDown,
	GripVertical,
	ImageUp,
	Loader2,
	Monitor,
	Smartphone,
	Tablet,
	X,
} from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";

/** A row of options, one picked (the design's segmented controls). */
export function Segmented<T extends string>({
	value,
	options,
	onChange,
	label,
	size = "md",
	className,
}: {
	value: T;
	options: { value: T; label: React.ReactNode; title?: string }[];
	onChange: (v: T) => void;
	label: string;
	size?: "sm" | "md";
	className?: string;
}) {
	return (
		<div
			role="radiogroup"
			aria-label={label}
			className={cn("inline-flex gap-0.5 rounded-lg bg-zinc-100 p-[3px]", className)}
		>
			{options.map((o) => (
				// biome-ignore lint/a11y/useSemanticElements: a segmented control, styled as one row
				<button
					key={o.value}
					type="button"
					role="radio"
					aria-checked={value === o.value}
					title={o.title}
					onClick={() => onChange(o.value)}
					className={cn(
						"flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium",
						size === "sm" ? "h-7 px-2.5 text-xs" : "h-8 px-3 text-[13px]",
						value === o.value
							? "bg-white text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
							: "text-zinc-600 hover:text-foreground",
					)}
				>
					{o.label}
				</button>
			))}
		</div>
	);
}

export function SwitchRow({
	label,
	hint,
	checked,
	onChange,
	disabled,
}: {
	label: string;
	hint?: string;
	checked: boolean;
	onChange: (v: boolean) => void;
	disabled?: boolean;
}) {
	return (
		<label className="flex items-center justify-between gap-4 py-2 text-sm">
			<span className="flex flex-col">
				<span>{label}</span>
				{hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
			</span>
			<Switch checked={checked} onCheckedChange={onChange} disabled={disabled} />
		</label>
	);
}

/** A panel that opens and closes, as in the Appearance editor's left column. */
export function Panel({
	title,
	icon: Icon,
	open,
	onToggle,
	children,
	note,
}: {
	title: string;
	icon?: typeof Monitor;
	open: boolean;
	onToggle: () => void;
	children: React.ReactNode;
	note?: React.ReactNode;
}) {
	return (
		<div className="border-b">
			<button
				type="button"
				aria-expanded={open}
				onClick={onToggle}
				className="flex h-12 w-full items-center gap-2.5 px-4 text-start text-sm font-medium hover:bg-zinc-50"
			>
				{Icon ? <Icon className="size-4 text-zinc-500" aria-hidden="true" /> : null}
				<span className="flex-1">{title}</span>
				{note}
				<ChevronDown
					className={cn(
						"size-4 text-zinc-400 transition-transform",
						open && "rotate-180",
					)}
					aria-hidden="true"
				/>
			</button>
			{open ? <div className="flex flex-col gap-3.5 px-4 pb-5">{children}</div> : null}
		</div>
	);
}

export function Field({
	label,
	hint,
	children,
	htmlFor,
}: {
	label: string;
	hint?: React.ReactNode;
	children: React.ReactNode;
	htmlFor?: string;
}) {
	return (
		<div className="flex flex-col gap-1.5">
			<label htmlFor={htmlFor} className="text-[13px] font-medium">
				{label}
			</label>
			{children}
			{hint ? (
				<span className="text-xs leading-normal text-muted-foreground">{hint}</span>
			) : null}
		</div>
	);
}

export const inputClass =
	"h-9 w-full rounded-lg border bg-white px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-zinc-900/20";
export const textareaClass =
	"min-h-20 w-full rounded-lg border bg-white px-3 py-2 text-sm leading-normal outline-none focus-visible:ring-2 focus-visible:ring-zinc-900/20";

export type Device = "desktop" | "tablet" | "mobile";
export const DEVICE_WIDTH: Record<Device, string> = {
	desktop: "100%",
	tablet: "768px",
	mobile: "390px",
};

export function DevicePicker({
	value,
	onChange,
	tablet = true,
}: {
	value: Device;
	onChange: (d: Device) => void;
	tablet?: boolean;
}) {
	const options: { value: Device; label: React.ReactNode; title: string }[] = [
		{
			value: "desktop",
			label: <Monitor className="size-4" aria-hidden="true" />,
			title: "Desktop",
		},
		...(tablet
			? [
					{
						value: "tablet" as const,
						label: <Tablet className="size-4" aria-hidden="true" />,
						title: "Tablet",
					},
				]
			: []),
		{
			value: "mobile",
			label: <Smartphone className="size-4" aria-hidden="true" />,
			title: "Phone",
		},
	];
	return <Segmented label="Preview size" value={value} options={options} onChange={onChange} />;
}

/** Language tabs for text written per language. `missing` counts what's still in English. */
export function LanguageTabs({
	locales,
	value,
	onChange,
	missing,
}: {
	locales: Locale[];
	value: Locale;
	onChange: (l: Locale) => void;
	missing?: Partial<Record<string, number>>;
}) {
	if (locales.length < 2) return null;
	return (
		<Segmented
			label="Language"
			value={value}
			onChange={onChange}
			options={locales.map((l) => ({
				value: l,
				title: localeName(l),
				label: (
					<span className="flex items-center gap-1.5">
						<span lang={l}>{localeName(l)}</span>
						{missing?.[l] ? (
							<span
								className="flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-100 px-1 font-mono text-[10px] font-semibold text-amber-800"
								title={`${missing[l]} section${missing[l] === 1 ? "" : "s"} still in the default language`}
							>
								{missing[l]}
							</span>
						) : null}
					</span>
				),
			}))}
		/>
	);
}

/** Reorders a list by dragging the grip, or with the keyboard (Alt + arrow keys). */
export function SortableList<T extends { id: string }>({
	items,
	onChange,
	render,
	label,
}: {
	items: T[];
	onChange: (items: T[]) => void;
	render: (item: T, index: number) => React.ReactNode;
	label: string;
}) {
	const [dragging, setDragging] = useState<string | null>(null);
	const move = (from: number, to: number) => {
		if (to < 0 || to >= items.length || from === to) return;
		const next = [...items];
		const [it] = next.splice(from, 1);
		next.splice(to, 0, it);
		onChange(next);
	};
	return (
		<ul aria-label={label} className="m-0 flex list-none flex-col gap-1.5 p-0">
			{items.map((item, i) => (
				<li
					key={item.id}
					draggable
					onDragStart={(e) => {
						setDragging(item.id);
						e.dataTransfer.effectAllowed = "move";
						e.dataTransfer.setData("text/plain", item.id);
					}}
					onDragEnd={() => setDragging(null)}
					onDragOver={(e) => {
						e.preventDefault();
						const from = items.findIndex((x) => x.id === dragging);
						if (from !== -1 && from !== i) move(from, i);
					}}
					className={cn(
						"flex items-center gap-1.5",
						dragging === item.id && "opacity-50",
					)}
				>
					<button
						type="button"
						aria-label={`Move (Alt + arrow keys). Position ${i + 1} of ${items.length}`}
						onKeyDown={(e) => {
							if (!e.altKey) return;
							if (e.key === "ArrowUp") {
								e.preventDefault();
								move(i, i - 1);
							}
							if (e.key === "ArrowDown") {
								e.preventDefault();
								move(i, i + 1);
							}
						}}
						className="flex h-8 w-5 shrink-0 cursor-grab items-center justify-center rounded text-zinc-400 hover:text-zinc-700"
					>
						<GripVertical className="size-4" aria-hidden="true" />
					</button>
					<div className="min-w-0 flex-1">{render(item, i)}</div>
				</li>
			))}
		</ul>
	);
}

/** Uploads an image (to /api/admin/images, or a branding slot) and shows it. */
export function ImageInput({
	value,
	onChange,
	endpoint = "/api/admin/images",
	label = "Upload an image",
	accept = "image/png,image/jpeg,image/webp,image/svg+xml,image/gif",
	square = false,
}: {
	value: string;
	onChange: (url: string) => void;
	endpoint?: string;
	label?: string;
	accept?: string;
	square?: boolean;
}) {
	const ref = useRef<HTMLInputElement>(null);
	const [busy, setBusy] = useState(false);
	async function upload(file: File) {
		setBusy(true);
		try {
			const form = new FormData();
			form.set("file", file);
			const res = await fetch(endpoint, {
				method: "POST",
				body: form,
				credentials: "same-origin",
			});
			const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
			if (!res.ok || !data.url) throw new ApiError(data.error ?? "upload_failed", res.status);
			onChange(data.url);
		} catch (error) {
			const code = error instanceof ApiError ? error.code : "upload_failed";
			toast.error(
				code === "too_large"
					? "That image is too large."
					: code === "unsupported_type"
						? "Use a PNG, JPEG, WebP, GIF or SVG image."
						: "Couldn't upload the image.",
			);
		} finally {
			setBusy(false);
		}
	}
	return (
		<div className="flex items-center gap-3">
			<span
				className={cn(
					"flex shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-zinc-50",
					square ? "size-12" : "h-12 w-20",
				)}
			>
				{value ? (
					<img src={value} alt="" className="size-full object-contain" />
				) : (
					<ImageUp className="size-4 text-zinc-400" aria-hidden="true" />
				)}
			</span>
			<button
				type="button"
				onClick={() => ref.current?.click()}
				disabled={busy}
				className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-white px-3 text-[13px] font-medium hover:bg-zinc-50 disabled:opacity-60"
			>
				{busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
				{value ? "Replace" : label}
			</button>
			{value ? (
				<button
					type="button"
					onClick={() => onChange("")}
					aria-label="Remove the image"
					className="flex size-8 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100"
				>
					<X className="size-4" aria-hidden="true" />
				</button>
			) : null}
			<input
				ref={ref}
				type="file"
				accept={accept}
				className="hidden"
				onChange={(e) => {
					const file = e.target.files?.[0];
					if (file) void upload(file);
					e.target.value = "";
				}}
			/>
		</div>
	);
}

/** "Text missing in this language" with a way to start from the default language's text. */
export function MissingLanguageNote({
	language,
	defaultLanguage,
	onCopy,
}: {
	language: string;
	defaultLanguage: string;
	onCopy?: () => void;
}) {
	return (
		<div className="flex flex-col gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-[13px] leading-normal text-amber-900">
			<span>
				No {language} text yet. Learners reading in {language} see the {defaultLanguage}{" "}
				text.
			</span>
			{onCopy ? (
				<button
					type="button"
					onClick={onCopy}
					className="self-start rounded-md border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100"
				>
					Start from the {defaultLanguage} text
				</button>
			) : null}
		</div>
	);
}

const pagesText = (n: number) => `${n} page${n === 1 ? "" : "s"}`;

/** The save button of a component: says how many live pages it changes. */
export function saveLabel(live: number): string {
	return live ? `Save and update ${pagesText(live)}` : "Save";
}

/** After saving a component: what changed now, and what waits for a publish. */
export function savedMessage(updated: number, drafts: number): string {
	const now = updated ? `Saved, and updated ${pagesText(updated)}.` : "Saved.";
	if (!drafts) return now;
	return `${now} ${drafts === 1 ? "1 page uses" : `${drafts} pages use`} it in unpublished changes: publish ${drafts === 1 ? "it" : "them"} to show this.`;
}

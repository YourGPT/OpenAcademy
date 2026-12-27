import type { FieldDef } from "@server/lib/page-model";
import { Plus, Trash2 } from "lucide-react";
import { useRef } from "react";
import { AssetImageInput, PickAssetButton, PickFileForLink } from "@/components/admin/assets";
import { inputClass, textareaClass } from "@/components/admin/editor-bits";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

export interface PickerData {
	courses: { id: string; title: string }[];
	lessons: { id: string; title: string; course: string }[];
}

type Row = Record<string, unknown>;

/** One field of a section or component, by its type. `fallback` is the default language's value. */
export function FieldInput({
	field,
	value,
	fallback,
	onChange,
	pickers,
	id,
	dir,
}: {
	field: FieldDef;
	value: unknown;
	fallback?: unknown;
	onChange: (v: unknown) => void;
	pickers: PickerData;
	id: string;
	/** The direction of the language being written, for text that differs per language. */
	dir?: "ltr" | "rtl";
}) {
	const str = typeof value === "string" ? value : "";
	const fb = typeof fallback === "string" ? fallback : "";
	switch (field.type) {
		case "html":
			return (
				<HtmlInput
					id={id}
					value={str}
					placeholder={fb || field.placeholder}
					onChange={onChange}
				/>
			);
		case "longtext":
			return (
				<textarea
					id={id}
					dir={dir}
					className={textareaClass}
					value={str}
					placeholder={fb || field.placeholder}
					onChange={(e) => onChange(e.target.value)}
				/>
			);
		case "number":
			return (
				<input
					id={id}
					type="number"
					className={inputClass}
					value={typeof value === "number" ? value : str}
					placeholder={field.placeholder}
					onChange={(e) =>
						onChange(e.target.value === "" ? null : Number(e.target.value))
					}
				/>
			);
		case "date":
			return (
				<input
					id={id}
					type="date"
					className={inputClass}
					value={str}
					onChange={(e) => onChange(e.target.value)}
				/>
			);
		case "color":
			return (
				<span className="flex items-center gap-2">
					<input
						id={id}
						type="color"
						className="h-9 w-12 rounded-lg border bg-white p-1"
						value={str || "#2563EB"}
						onChange={(e) => onChange(e.target.value)}
					/>
					<code className="font-mono text-xs text-muted-foreground">{str || "—"}</code>
				</span>
			);
		case "bool":
			return <Switch id={id} checked={value === true} onCheckedChange={(v) => onChange(v)} />;
		case "image":
			return <AssetImageInput value={str} onChange={onChange} />;
		case "course":
			return (
				<select
					id={id}
					className={inputClass}
					value={str}
					onChange={(e) => onChange(e.target.value)}
				>
					<option value="">Pick a course…</option>
					{pickers.courses.map((c) => (
						<option key={c.id} value={c.id}>
							{c.title}
						</option>
					))}
				</select>
			);
		case "lesson":
			return (
				<select
					id={id}
					className={inputClass}
					value={str}
					onChange={(e) => onChange(e.target.value)}
				>
					<option value="">Pick a video…</option>
					{[...new Set(pickers.lessons.map((l) => l.course))].map((course) => (
						<optgroup key={course} label={course}>
							{pickers.lessons
								.filter((l) => l.course === course)
								.map((l) => (
									<option key={l.id} value={l.id}>
										{l.title}
									</option>
								))}
						</optgroup>
					))}
				</select>
			);
		case "courses": {
			const picked = Array.isArray(value) ? (value as string[]) : [];
			return (
				<div className="flex flex-wrap gap-1.5">
					{pickers.courses.map((c) => {
						const on = picked.includes(c.id);
						return (
							<button
								key={c.id}
								type="button"
								aria-pressed={on}
								onClick={() =>
									onChange(
										on ? picked.filter((x) => x !== c.id) : [...picked, c.id],
									)
								}
								className={cn(
									"rounded-full border px-2.5 py-1 text-xs font-medium",
									on
										? "border-zinc-900 bg-zinc-900 text-zinc-50"
										: "bg-white hover:bg-zinc-50",
								)}
							>
								{c.title}
							</button>
						);
					})}
					{!pickers.courses.length ? (
						<span className="text-xs text-muted-foreground">No courses yet.</span>
					) : null}
				</div>
			);
		}
		case "list": {
			const lines = Array.isArray(value) ? (value as string[]) : [];
			const fbLines = Array.isArray(fallback) ? (fallback as string[]) : [];
			return (
				<textarea
					id={id}
					dir={dir}
					className={textareaClass}
					value={lines.join("\n")}
					placeholder={fbLines.join("\n") || "One item per line"}
					onChange={(e) => onChange(e.target.value.split("\n"))}
				/>
			);
		}
		case "faq":
			return (
				<Rows
					dir={dir}
					value={value}
					fallback={fallback}
					onChange={onChange}
					add={{ q: "", a: "" }}
					addLabel="Add a question"
					cols={[
						{ key: "q", label: "Question", long: false },
						{ key: "a", label: "Answer", long: true },
					]}
				/>
			);
		case "stats":
			return (
				<Rows
					dir={dir}
					value={value}
					fallback={fallback}
					onChange={onChange}
					add={{ value: "", label: "" }}
					addLabel="Add a figure"
					max={6}
					cols={[
						{ key: "value", label: "Figure", long: false },
						{ key: "label", label: "What it counts", long: false },
					]}
				/>
			);
		case "columns":
			return (
				<Rows
					dir={dir}
					value={value}
					fallback={fallback}
					onChange={onChange}
					add={{ heading: "", text: "" }}
					addLabel="Add a column"
					max={4}
					cols={[
						{ key: "heading", label: "Heading", long: false },
						{ key: "text", label: "Text", long: true },
					]}
				/>
			);
		case "buttons":
			return (
				<Rows
					dir={dir}
					value={value}
					fallback={fallback}
					onChange={onChange}
					add={{ text: "", link: "", primary: true }}
					addLabel="Add a button"
					max={2}
					cols={[
						{ key: "text", label: "Text", long: false },
						{ key: "link", label: "Link", long: false },
					]}
				/>
			);
		default: {
			const input = (
				<input
					id={id}
					dir={field.type === "link" || field.type === "url" ? "ltr" : dir}
					className={cn(
						inputClass,
						(field.type === "link" || field.type === "url") && "font-mono text-xs",
					)}
					value={str}
					placeholder={fb || field.placeholder}
					onChange={(e) => onChange(e.target.value)}
				/>
			);
			if (field.type !== "link") return input;
			return (
				<div className="flex flex-col gap-1.5">
					{input}
					<PickFileForLink onPick={onChange} />
				</div>
			);
		}
	}
}

/** HTML, with a button that puts a file's address where the cursor is. */
function HtmlInput({
	id,
	value,
	placeholder,
	onChange,
}: {
	id: string;
	value: string;
	placeholder?: string;
	onChange: (v: string) => void;
}) {
	/** Where the cursor was, and in which text: another language's has its own. */
	const cursor = useRef({ text: "", from: 0, to: 0 });
	return (
		<div className="flex flex-col gap-1.5">
			<textarea
				id={id}
				dir="ltr"
				className={cn(textareaClass, "min-h-48 font-mono text-xs")}
				value={value}
				placeholder={placeholder}
				spellCheck={false}
				onChange={(e) => onChange(e.target.value)}
				onBlur={(e) => {
					const { value: text, selectionStart: from, selectionEnd: to } = e.target;
					cursor.current = { text, from, to };
				}}
			/>
			<PickAssetButton
				label="Insert a file's address"
				title="Insert a file's address"
				kinds={["image", "document", "font"]}
				className="self-start"
				onPick={({ url }) => {
					const end = value.length;
					const { from, to } =
						cursor.current.text === value ? cursor.current : { from: end, to: end };
					const text = value.slice(0, from) + url + value.slice(to);
					// The next one goes after this one.
					const after = from + url.length;
					cursor.current = { text, from: after, to: after };
					onChange(text);
				}}
			/>
		</div>
	);
}

function Rows({
	value,
	fallback,
	onChange,
	cols,
	add,
	addLabel,
	max = 30,
	dir,
}: {
	value: unknown;
	fallback: unknown;
	onChange: (v: unknown) => void;
	cols: { key: string; label: string; long: boolean }[];
	add: Row;
	addLabel: string;
	max?: number;
	dir?: "ltr" | "rtl";
}) {
	const rows = Array.isArray(value) ? (value as Row[]) : [];
	const fb = Array.isArray(fallback) ? (fallback as Row[]) : [];
	const update = (i: number, key: string, v: string) =>
		onChange(rows.map((r, j) => (j === i ? { ...r, [key]: v } : r)));
	return (
		<div className="flex flex-col gap-2">
			{rows.map((r, i) => (
				<div
					// biome-ignore lint/suspicious/noArrayIndexKey: rows have no IDs
					key={i}
					className="flex flex-col gap-1.5 rounded-lg border bg-zinc-50/60 p-2"
				>
					{cols.map((c) =>
						c.long ? (
							<textarea
								key={c.key}
								aria-label={c.label}
								dir={dir}
								className={cn(textareaClass, "min-h-14")}
								value={String(r[c.key] ?? "")}
								placeholder={String(fb[i]?.[c.key] ?? c.label)}
								onChange={(e) => update(i, c.key, e.target.value)}
							/>
						) : (
							<input
								key={c.key}
								aria-label={c.label}
								dir={c.key === "link" ? "ltr" : dir}
								className={cn(inputClass, "h-8")}
								value={String(r[c.key] ?? "")}
								placeholder={String(fb[i]?.[c.key] ?? c.label)}
								onChange={(e) => update(i, c.key, e.target.value)}
							/>
						),
					)}
					{cols.some((c) => c.key === "link") ? (
						<PickFileForLink onPick={(url) => update(i, "link", url)} />
					) : null}
					<button
						type="button"
						onClick={() => onChange(rows.filter((_, j) => j !== i))}
						className="inline-flex items-center gap-1 self-end text-xs text-zinc-500 hover:text-red-600"
					>
						<Trash2 className="size-3" aria-hidden="true" />
						Remove
					</button>
				</div>
			))}
			{rows.length < max ? (
				<button
					type="button"
					onClick={() => onChange([...rows, { ...add }])}
					className="inline-flex h-8 items-center gap-1.5 self-start rounded-lg border bg-white px-3 text-[13px] font-medium hover:bg-zinc-50"
				>
					<Plus className="size-3.5" aria-hidden="true" />
					{addLabel}
				</button>
			) : null}
		</div>
	);
}

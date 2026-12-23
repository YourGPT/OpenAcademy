import { type Locale, localeName, translate } from "@locales/index";
import {
	ACCENTS,
	type AccentId,
	type CertificateDesign,
	type CertificateText,
	DEFAULT_SLOTS,
	SLOT_NAMES,
	type Slot,
	type SlotName,
	type TemplateId,
	templateChoices,
} from "@server/certificates/design";
import { Check, FileDown, ImageUp, Loader2, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { buttonClass } from "@/components/admin/bits";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";

/** Draws the design with a sample learner, on the server (the same renderer as the real ones). */
async function fetchPreview(body: Record<string, unknown>): Promise<Blob> {
	const res = await fetch("/api/admin/certificate-design/preview", {
		method: "POST",
		credentials: "same-origin",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	if (!res.ok) throw new ApiError(`http_${res.status}`, res.status);
	return res.blob();
}

export function CertificatePreview({
	design,
	courseId,
	locale = "en",
	width = 1400,
	className,
	children,
}: {
	design: CertificateDesign;
	courseId?: string;
	locale?: string;
	width?: number;
	className?: string;
	children?: React.ReactNode;
}) {
	const [url, setUrl] = useState<string | null>(null);
	const [busy, setBusy] = useState(true);
	const [failed, setFailed] = useState(false);
	const key = JSON.stringify({ design, courseId, locale, width });
	useEffect(() => {
		let cancelled = false;
		let made: string | null = null;
		setBusy(true);
		const timer = setTimeout(async () => {
			try {
				const blob = await fetchPreview(JSON.parse(key));
				if (cancelled) return;
				made = URL.createObjectURL(blob);
				setUrl((old) => {
					if (old) URL.revokeObjectURL(old);
					return made;
				});
				setFailed(false);
			} catch {
				if (!cancelled) setFailed(true);
			} finally {
				if (!cancelled) setBusy(false);
			}
		}, 350);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [key]);
	const portrait = design.layout === "portrait";
	return (
		<div
			className={cn(
				"relative w-full overflow-hidden bg-zinc-100 shadow-[0_1px_2px_rgba(0,0,0,0.06),0_24px_48px_-28px_rgba(0,0,0,0.35)]",
				portrait ? "aspect-[2480/3508]" : "aspect-[3508/2480]",
				className,
			)}
		>
			{url ? (
				<img
					src={url}
					alt="Sample certificate"
					className="absolute inset-0 block size-full"
				/>
			) : null}
			{busy ? (
				<span className="absolute end-2 top-2 flex items-center gap-1.5 rounded-md bg-white/90 px-2 py-1 text-xs text-zinc-600 shadow-xs">
					<Loader2 className="size-3 animate-spin" aria-hidden="true" />
					Drawing
				</span>
			) : null}
			{failed && !busy ? (
				<span className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
					Couldn't draw the preview.
				</span>
			) : null}
			{children}
		</div>
	);
}

const SLOT_LABELS: Record<SlotName, string> = {
	name: "Name",
	course: "Course",
	date: "Date",
	qr: "QR code",
	id: "Credential ID",
	score: "Score",
};

/** Blue boxes over the custom artwork. Drag to move, drag the corner to resize. */
function SlotEditor({
	slots,
	onChange,
}: {
	slots: Partial<Record<SlotName, Slot>>;
	onChange: (name: SlotName, slot: Slot) => void;
}) {
	const box = useRef<HTMLDivElement>(null);
	const drag = useRef<{
		name: SlotName;
		mode: "move" | "size";
		x: number;
		y: number;
		start: Slot;
	} | null>(null);
	function onPointerDown(e: React.PointerEvent, name: SlotName, mode: "move" | "size") {
		const slot = slots[name];
		if (!slot) return;
		e.preventDefault();
		e.stopPropagation();
		(e.target as HTMLElement).setPointerCapture(e.pointerId);
		drag.current = { name, mode, x: e.clientX, y: e.clientY, start: { ...slot } };
	}
	function onPointerMove(e: React.PointerEvent) {
		const d = drag.current;
		const rect = box.current?.getBoundingClientRect();
		if (!d || !rect) return;
		const dx = ((e.clientX - d.x) / rect.width) * 100;
		const dy = ((e.clientY - d.y) / rect.height) * 100;
		const clamp = (v: number, min: number, max: number) =>
			Math.min(max, Math.max(min, Math.round(v * 10) / 10));
		const s = d.start;
		const next =
			d.mode === "move"
				? { ...s, x: clamp(s.x + dx, 0, 100 - s.w), y: clamp(s.y + dy, 0, 100 - s.h) }
				: { ...s, w: clamp(s.w + dx, 3, 100 - s.x), h: clamp(s.h + dy, 2, 100 - s.y) };
		onChange(d.name, next);
	}
	function onPointerUp() {
		drag.current = null;
	}
	function onKeyDown(e: React.KeyboardEvent, name: SlotName) {
		const slot = slots[name];
		if (!slot) return;
		const step = e.shiftKey ? 2 : 0.5;
		const moves: Record<string, [number, number]> = {
			ArrowLeft: [-step, 0],
			ArrowRight: [step, 0],
			ArrowUp: [0, -step],
			ArrowDown: [0, step],
		};
		const m = moves[e.key];
		if (!m) return;
		e.preventDefault();
		onChange(name, {
			...slot,
			x: Math.min(100 - slot.w, Math.max(0, slot.x + m[0])),
			y: Math.min(100 - slot.h, Math.max(0, slot.y + m[1])),
		});
	}
	return (
		<div
			ref={box}
			className="absolute inset-0"
			onPointerMove={onPointerMove}
			onPointerUp={onPointerUp}
			onPointerCancel={onPointerUp}
		>
			{(Object.entries(slots) as [SlotName, Slot][]).map(([name, s]) => (
				<div
					key={name}
					role="slider"
					tabIndex={0}
					aria-label={`${SLOT_LABELS[name]} field. Arrow keys move it.`}
					aria-valuetext={`${Math.round(s.x)}% across, ${Math.round(s.y)}% down`}
					aria-valuenow={Math.round(s.x)}
					onKeyDown={(e) => onKeyDown(e, name)}
					onPointerDown={(e) => onPointerDown(e, name, "move")}
					className="absolute cursor-move touch-none border-[1.5px] border-dashed border-blue-400 bg-blue-400/10 focus-visible:outline-2 focus-visible:outline-blue-600"
					style={{ left: `${s.x}%`, top: `${s.y}%`, width: `${s.w}%`, height: `${s.h}%` }}
				>
					<span className="pointer-events-none absolute bottom-full -left-px mb-1 rounded bg-blue-600 px-1.5 py-px text-[11px] font-semibold whitespace-nowrap text-white">
						{SLOT_LABELS[name]}
					</span>
					<span
						aria-hidden="true"
						onPointerDown={(e) => onPointerDown(e, name, "size")}
						className="absolute -right-1.5 -bottom-1.5 size-3 cursor-se-resize rounded-sm border-2 border-blue-600 bg-white"
					/>
				</div>
			))}
		</div>
	);
}

function Segmented<T extends string>({
	value,
	options,
	onChange,
	label,
}: {
	value: T;
	options: [T, string][];
	onChange: (v: T) => void;
	label: string;
}) {
	return (
		<div
			role="radiogroup"
			aria-label={label}
			className="inline-flex rounded-lg bg-zinc-100 p-0.5"
		>
			{options.map(([v, text]) => (
				// biome-ignore lint/a11y/useSemanticElements: a segmented control, styled as one bar of buttons.
				<button
					key={v}
					type="button"
					role="radio"
					aria-checked={value === v}
					onClick={() => onChange(v)}
					className={cn(
						"h-7 rounded-md px-3 text-[13px] font-medium",
						value === v
							? "bg-white text-foreground shadow-xs"
							: "text-zinc-600 hover:text-foreground",
					)}
				>
					{text}
				</button>
			))}
		</div>
	);
}

async function uploadAsset(file: File, kind: "background" | "signature"): Promise<string> {
	if (!["image/png", "image/jpeg"].includes(file.type)) throw new Error("png_or_jpeg");
	if (file.size > 10 * 1024 * 1024) throw new Error("too_large");
	const res = await fetch(`/api/admin/certificate-assets?kind=${kind}`, {
		method: "PUT",
		credentials: "same-origin",
		headers: { "content-type": file.type },
		body: file,
	});
	const data = (await res.json().catch(() => ({}))) as { key?: string; error?: string };
	if (!res.ok || !data.key) throw new Error(data.error ?? "upload_failed");
	return data.key;
}

const TEXT_FIELDS: {
	key: keyof Omit<CertificateText, "skills">;
	label: string;
	builtIn?: Parameters<typeof translate>[1];
	area?: boolean;
	templates?: TemplateId[];
}[] = [
	{ key: "title", label: "Title", builtIn: "certificate.title" },
	{
		key: "intro",
		label: "Line above the name",
		builtIn: "certificate.intro",
		templates: ["classic"],
	},
	{
		key: "completed",
		label: "Line above the course",
		builtIn: "certificate.completed",
		templates: ["classic", "badge"],
	},
	{ key: "desc", label: "Description", area: true, templates: ["modern"] },
	{ key: "badge", label: "Badge name", templates: ["badge"] },
];

export interface DesignerProps {
	initial: CertificateDesign;
	courseId?: string;
	locales: Locale[];
	/** Shows "Use for: All courses / This course" on a course's page. */
	scope?: { value: "all" | "course"; courseTitle: string };
	onSave: (design: CertificateDesign, scope: "all" | "course") => Promise<void>;
}

export function CertificateDesigner({ initial, courseId, locales, scope, onSave }: DesignerProps) {
	const [design, setDesign] = useState<CertificateDesign>(initial);
	const [useFor, setUseFor] = useState<"all" | "course">(scope?.value ?? "all");
	const [lang, setLang] = useState<Locale>(locales[0] ?? "en");
	const [saving, setSaving] = useState(false);
	const [uploading, setUploading] = useState<string | null>(null);
	const dirty =
		JSON.stringify(design) !== JSON.stringify(initial) || useFor !== (scope?.value ?? "all");
	const set = (patch: Partial<CertificateDesign>) => setDesign((d) => ({ ...d, ...patch }));
	const text = design.text[lang] ?? {};
	const setText = (patch: Partial<CertificateText>) =>
		setDesign((d) => ({
			...d,
			text: { ...d.text, [lang]: { ...(d.text[lang] ?? {}), ...patch } },
		}));

	async function save() {
		setSaving(true);
		try {
			await onSave(design, useFor);
			toast.success(useFor === "course" ? "Saved for this course" : "Saved for every course");
		} catch {
			toast.error("Couldn't save the design.");
		} finally {
			setSaving(false);
		}
	}

	async function samplePdf() {
		try {
			const res = await fetch("/api/admin/certificate-design/preview", {
				method: "POST",
				credentials: "same-origin",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ design, courseId, locale: lang, format: "pdf" }),
			});
			if (!res.ok) throw new Error();
			window.open(URL.createObjectURL(await res.blob()), "_blank", "noopener");
		} catch {
			toast.error("Couldn't make the sample PDF.");
		}
	}

	async function onUpload(
		e: React.ChangeEvent<HTMLInputElement>,
		kind: "background" | "signature",
		index = 0,
	) {
		const file = e.target.files?.[0];
		e.target.value = "";
		if (!file) return;
		setUploading(kind === "background" ? "background" : `signature-${index}`);
		try {
			const key = await uploadAsset(file, kind);
			if (kind === "background")
				set({ template: "custom", custom: { ...design.custom, backgroundKey: key } });
			else
				setDesign((d) => ({
					...d,
					signers: d.signers.map((s, i) => (i === index ? { ...s, imageKey: key } : s)),
				}));
		} catch (error) {
			const code = error instanceof Error ? error.message : "";
			toast.error(
				code === "png_or_jpeg"
					? "Upload a PNG or JPEG."
					: code === "too_large"
						? "That file is over 10 MB."
						: "Couldn't upload the file.",
			);
		} finally {
			setUploading(null);
		}
	}

	const toggleSlot = (name: SlotName) => {
		const slots = { ...design.custom.slots };
		if (slots[name]) delete slots[name];
		else slots[name] = DEFAULT_SLOTS[name];
		set({ custom: { ...design.custom, slots } });
	};

	const card = "flex flex-col gap-4 rounded-xl border p-5";
	const row = "flex flex-wrap items-center justify-between gap-3";

	return (
		<div className="flex flex-wrap items-start gap-6">
			<section
				aria-label="Preview"
				className="flex min-w-0 flex-[999_1_560px] flex-col gap-3 xl:sticky xl:top-4"
			>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<span className="flex flex-col">
						<span className="text-sm font-semibold">Preview</span>
						<span className="text-xs text-muted-foreground">
							Sample learner. PDF and image are made from this.
						</span>
					</span>
					<span className="flex items-center gap-2">
						{locales.length > 1 ? (
							<Segmented
								label="Preview language"
								value={lang}
								options={locales.map(
									(l) => [l, l.toUpperCase()] as [Locale, string],
								)}
								onChange={setLang}
							/>
						) : null}
						<button type="button" onClick={samplePdf} className={buttonClass.outline}>
							<FileDown className="size-4" aria-hidden="true" />
							Sample PDF
						</button>
					</span>
				</div>
				<CertificatePreview
					design={design}
					courseId={courseId}
					locale={lang}
					className="rounded-md"
				>
					{design.template === "custom" ? (
						<SlotEditor
							slots={design.custom.slots}
							onChange={(name, slot) =>
								set({
									custom: {
										...design.custom,
										slots: { ...design.custom.slots, [name]: slot },
									},
								})
							}
						/>
					) : null}
				</CertificatePreview>
				<p className="m-0 text-xs text-muted-foreground">
					{design.template === "custom"
						? "Drag the blue boxes to place each field on your design. Resize from the corners."
						: "The learner's certificate page, the public check page and the image for social posts all use this template."}
				</p>
			</section>

			<div className="flex flex-[1_1_360px] flex-col gap-4">
				<section className={card}>
					<span className="text-sm font-semibold">Template</span>
					<div className="grid grid-cols-3 gap-2">
						{templateChoices().map((tpl) => (
							<button
								key={tpl.id}
								type="button"
								aria-pressed={design.template === tpl.id}
								onClick={() => set({ template: tpl.id })}
								className={cn(
									"flex flex-col items-start gap-0.5 rounded-lg border p-2.5 text-start",
									design.template === tpl.id
										? "border-zinc-900 shadow-[0_0_0_1px_#18181B]"
										: "hover:bg-zinc-50",
								)}
							>
								<span className="text-[13px] font-medium">{tpl.name}</span>
								<span className="text-[11px] leading-snug text-muted-foreground">
									{tpl.blurb}
								</span>
							</button>
						))}
					</div>
					{scope ? (
						<div className="flex flex-col gap-1.5">
							<div className={row}>
								<span className="text-sm">Use for</span>
								<Segmented
									label="Use for"
									value={useFor}
									options={[
										["all", "All courses"],
										["course", "This course"],
									]}
									onChange={setUseFor}
								/>
							</div>
							<span className="text-xs text-muted-foreground">
								{useFor === "all"
									? "Every course uses this unless it picks its own."
									: `Only ${scope.courseTitle}. Other courses keep the academy template.`}
							</span>
						</div>
					) : null}
				</section>

				{design.template === "custom" ? (
					<section className={card}>
						<span className="text-sm font-semibold">Your design</span>
						<label className={cn(buttonClass.outline, "cursor-pointer self-start")}>
							{uploading === "background" ? (
								<Loader2 className="size-4 animate-spin" aria-hidden="true" />
							) : (
								<ImageUp className="size-4" aria-hidden="true" />
							)}
							{design.custom.backgroundKey ? "Replace artwork" : "Upload artwork"}
							<input
								type="file"
								accept="image/png,image/jpeg"
								className="sr-only"
								onChange={(e) => onUpload(e, "background")}
							/>
						</label>
						<span className="text-xs leading-normal text-muted-foreground">
							{design.layout === "portrait" ? "2480 × 3508" : "3508 × 2480"} · A4{" "}
							{design.layout}. Design it in Canva, Figma or CoAnimator and leave space
							for the fields. PNG or JPEG, up to 10 MB.
						</span>
						<span className="text-sm">Fields on the design</span>
						<div className="flex flex-wrap gap-1.5">
							{SLOT_NAMES.map((name) => {
								const on = !!design.custom.slots[name];
								return (
									<button
										key={name}
										type="button"
										aria-pressed={on}
										onClick={() => toggleSlot(name)}
										className={cn(
											"flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium",
											on
												? "border-blue-600 bg-blue-50 text-blue-700"
												: "text-zinc-600 hover:bg-zinc-50",
										)}
									>
										{on ? (
											<Check className="size-3" aria-hidden="true" />
										) : null}
										{SLOT_LABELS[name]}
									</button>
								);
							})}
						</div>
						{(Object.entries(design.custom.slots) as [SlotName, Slot][])
							.filter(([name]) => name !== "qr")
							.map(([name, s]) => (
								<div
									key={name}
									className="flex flex-wrap items-center gap-2 text-xs"
								>
									<span className="w-24 font-medium">{SLOT_LABELS[name]}</span>
									<Segmented
										label={`${SLOT_LABELS[name]} font`}
										value={s.font}
										options={[
											["serif", "Serif"],
											["sans", "Sans"],
										]}
										onChange={(font) =>
											set({
												custom: {
													...design.custom,
													slots: {
														...design.custom.slots,
														[name]: { ...s, font },
													},
												},
											})
										}
									/>
									<Segmented
										label={`${SLOT_LABELS[name]} alignment`}
										value={s.align}
										options={[
											["left", "L"],
											["center", "C"],
											["right", "R"],
										]}
										onChange={(align) =>
											set({
												custom: {
													...design.custom,
													slots: {
														...design.custom.slots,
														[name]: { ...s, align },
													},
												},
											})
										}
									/>
									<label className="flex items-center gap-1">
										<span className="sr-only">{SLOT_LABELS[name]} color</span>
										<input
											type="color"
											value={s.color}
											onChange={(e) =>
												set({
													custom: {
														...design.custom,
														slots: {
															...design.custom.slots,
															[name]: {
																...s,
																color: e.target.value.toUpperCase(),
															},
														},
													},
												})
											}
											className="size-7 cursor-pointer rounded border bg-white p-0.5"
										/>
									</label>
									<label className="flex items-center gap-1">
										<span className="text-muted-foreground">Size</span>
										<input
											type="number"
											min={0.4}
											max={15}
											step={0.1}
											value={s.size}
											onChange={(e) =>
												set({
													custom: {
														...design.custom,
														slots: {
															...design.custom.slots,
															[name]: {
																...s,
																size:
																	Number(e.target.value) ||
																	s.size,
															},
														},
													},
												})
											}
											className="h-7 w-16 rounded-md border px-1.5"
										/>
									</label>
								</div>
							))}
					</section>
				) : (
					<section className={card}>
						<span className="text-sm font-semibold">Look</span>
						<div className={row}>
							<span className="text-sm">Color</span>
							<div role="radiogroup" aria-label="Color" className="flex gap-1.5">
								{(Object.keys(ACCENTS) as AccentId[]).map((a) => (
									// biome-ignore lint/a11y/useSemanticElements: color swatches; the group handles the choice.
									<button
										key={a}
										type="button"
										role="radio"
										aria-checked={design.accent === a}
										aria-label={ACCENTS[a].label}
										title={ACCENTS[a].label}
										onClick={() => set({ accent: a })}
										className={cn(
											"size-7 rounded-full border-2",
											design.accent === a
												? "border-zinc-900"
												: "border-transparent",
										)}
										style={{
											background: `linear-gradient(135deg, ${ACCENTS[a].colors[0]} 50%, ${ACCENTS[a].colors[1]} 50%)`,
										}}
									/>
								))}
							</div>
						</div>
						<div className={row}>
							<span className="text-sm">Name font</span>
							<Segmented
								label="Name font"
								value={design.nameFont}
								options={[
									["serif", "Serif"],
									["sans", "Sans"],
								]}
								onChange={(nameFont) => set({ nameFont })}
							/>
						</div>
						<div className={row}>
							<span className="text-sm">Layout</span>
							<Segmented
								label="Layout"
								value={design.layout}
								options={[
									["landscape", "Landscape"],
									["portrait", "Portrait"],
								]}
								onChange={(layout) => set({ layout })}
							/>
						</div>
					</section>
				)}

				{design.template === "custom" ? (
					<section className={card}>
						<div className={row}>
							<span className="text-sm">Layout</span>
							<Segmented
								label="Layout"
								value={design.layout}
								options={[
									["landscape", "Landscape"],
									["portrait", "Portrait"],
								]}
								onChange={(layout) => set({ layout })}
							/>
						</div>
					</section>
				) : (
					<section className={card}>
						<span className="text-sm font-semibold">Show on the certificate</span>
						{(
							[
								["logo", "Academy logo"],
								["seal", "Seal"],
								["id", "Credential ID"],
								["qr", "QR code to check it"],
								["score", "Score"],
								["skills", "Skills learned"],
							] as [keyof CertificateDesign["show"], string][]
						).map(([key, label]) => (
							<label key={key} className={row}>
								<span className="text-sm">{label}</span>
								<Switch
									checked={design.show[key]}
									onCheckedChange={(on) =>
										set({ show: { ...design.show, [key]: on } })
									}
								/>
							</label>
						))}
					</section>
				)}

				{design.template !== "custom" ? (
					<section className={card}>
						<div className={row}>
							<span className="text-sm font-semibold">Text</span>
							{locales.length > 1 ? (
								<Segmented
									label="Text language"
									value={lang}
									options={locales.map(
										(l) => [l, localeName(l)] as [Locale, string],
									)}
									onChange={setLang}
								/>
							) : null}
						</div>
						<span className="-mt-2 text-xs text-muted-foreground">
							Leave a field empty to use the built-in wording.
						</span>
						{TEXT_FIELDS.filter(
							(f) => !f.templates || f.templates.includes(design.template),
						).map((f) => (
							// biome-ignore lint/a11y/noLabelWithoutControl: the control is an Input or a Textarea below.
							<label key={f.key} className="flex flex-col gap-1.5">
								<span className="text-xs font-medium text-zinc-600">{f.label}</span>
								{f.area ? (
									<Textarea
										lang={lang}
										value={text[f.key] ?? ""}
										onChange={(e) => setText({ [f.key]: e.target.value })}
										rows={3}
										placeholder={translate(lang, "certificate.desc", {
											count: 10,
										})}
									/>
								) : (
									<Input
										lang={lang}
										value={text[f.key] ?? ""}
										onChange={(e) => setText({ [f.key]: e.target.value })}
										placeholder={
											f.builtIn
												? translate(lang, f.builtIn)
												: f.key === "badge"
													? "The course's label, else its title"
													: ""
										}
										className="h-9"
									/>
								)}
							</label>
						))}
						{design.show.skills ? (
							<label className="flex flex-col gap-1.5">
								<span className="text-xs font-medium text-zinc-600">
									Skills learned · one per line, up to 4
								</span>
								<Textarea
									lang={lang}
									value={(text.skills ?? []).join("\n")}
									onChange={(e) =>
										setText({ skills: e.target.value.split("\n").slice(0, 4) })
									}
									rows={3}
								/>
							</label>
						) : null}
					</section>
				) : null}

				{design.template !== "custom" && design.template !== "badge" ? (
					<section className={card}>
						<span className="text-sm font-semibold">Signatures</span>
						{design.signers.map((s, i) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: at most two signers, in order.
							<div key={i} className="flex flex-col gap-2 rounded-lg border p-3">
								<div className="flex gap-2">
									<Input
										aria-label="Name"
										placeholder="Name"
										value={s.name}
										onChange={(e) =>
											setDesign((d) => ({
												...d,
												signers: d.signers.map((x, j) =>
													j === i ? { ...x, name: e.target.value } : x,
												),
											}))
										}
										className="h-9"
									/>
									<button
										type="button"
										aria-label="Remove signature"
										onClick={() =>
											setDesign((d) => ({
												...d,
												signers: d.signers.filter((_, j) => j !== i),
											}))
										}
										className={buttonClass.ghost}
									>
										<Trash2 className="size-4" aria-hidden="true" />
									</button>
								</div>
								<Input
									aria-label="Title"
									placeholder="Title, like Head of Learning"
									value={s.title}
									onChange={(e) =>
										setDesign((d) => ({
											...d,
											signers: d.signers.map((x, j) =>
												j === i ? { ...x, title: e.target.value } : x,
											),
										}))
									}
									className="h-9"
								/>
								<label
									className={cn(
										buttonClass.outline,
										"h-8 cursor-pointer self-start text-xs",
									)}
								>
									{uploading === `signature-${i}` ? (
										<Loader2
											className="size-3.5 animate-spin"
											aria-hidden="true"
										/>
									) : (
										<ImageUp className="size-3.5" aria-hidden="true" />
									)}
									{s.imageKey
										? "Replace signature image"
										: "Upload signature image"}
									<input
										type="file"
										accept="image/png,image/jpeg"
										className="sr-only"
										onChange={(e) => onUpload(e, "signature", i)}
									/>
								</label>
								<span className="text-[11px] text-muted-foreground">
									Without an image, the name is written in italics on the line.
								</span>
							</div>
						))}
						{design.signers.length < 2 ? (
							<button
								type="button"
								onClick={() =>
									set({
										signers: [
											...design.signers,
											{ name: "", title: "", imageKey: null },
										],
									})
								}
								className={cn(buttonClass.outline, "self-start")}
							>
								<Plus className="size-4" aria-hidden="true" />
								{design.signers.length
									? "Add a second signature"
									: "Add a signature"}
							</button>
						) : null}
					</section>
				) : null}

				<section className={card}>
					<span className="text-sm font-semibold">Rules</span>
					<div className={row}>
						<span className="text-sm">Expires</span>
						<Segmented
							label="Expires"
							value={design.expiry}
							options={[
								["never", "Never"],
								["1y", "1 year"],
								["2y", "2 years"],
							]}
							onChange={(expiry) => set({ expiry })}
						/>
					</div>
					<div className={row}>
						<span className="text-sm">Name changes allowed</span>
						<span className="text-sm text-muted-foreground">7 days after passing</span>
					</div>
					<div className={row}>
						<span className="text-sm">Credential ID starts with</span>
						<span className="font-mono text-sm text-muted-foreground">YGA</span>
					</div>
				</section>

				<div className="sticky bottom-4 flex items-center justify-end gap-2 rounded-xl border bg-white/95 p-3 shadow-sm backdrop-blur">
					<span className="me-auto text-xs text-muted-foreground">
						{dirty ? "Unsaved changes" : "Saved"}
					</span>
					<button
						type="button"
						onClick={() => setDesign(initial)}
						disabled={!dirty || saving}
						className={buttonClass.ghost}
					>
						Reset
					</button>
					<button
						type="button"
						onClick={save}
						disabled={!dirty || saving}
						className={buttonClass.primary}
					>
						{saving ? (
							<Loader2 className="size-4 animate-spin" aria-hidden="true" />
						) : null}
						Save design
					</button>
				</div>
			</div>
		</div>
	);
}

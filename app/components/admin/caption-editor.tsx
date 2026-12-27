/**
 * The captions on the review page: waits while the academy makes them from the video's sound,
 * then lets the admin hear each line and fix its words.
 */
import { type Locale, localeDir } from "@locales/index";
import { type Cue, formatClock, formatVtt, parseVtt } from "@server/lib/vtt";
import type { CaptionProgress } from "@server/services/captions";
import { FileUp, Loader2, Play, Plus, RotateCw, Trash2, TriangleAlert } from "lucide-react";
import { memo, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRevalidator } from "react-router";
import { toast } from "sonner";
import { buttonClass } from "@/components/admin/bits";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api } from "@/lib/api";
import { languageName } from "@/lib/coanimator-prompt";
import { cn } from "@/lib/utils";

interface Line extends Cue {
	key: number;
}

let lastKey = 0;
const withKeys = (cues: Cue[]): Line[] => cues.map((c) => ({ ...c, key: ++lastKey }));

const POLL = 3000;

export interface CaptionsState {
	progress: CaptionProgress;
	making: boolean;
	/** Lines of a language, or undefined while they load. */
	lines: Line[] | undefined;
	dirty: boolean;
	/** The original language has lines with text on screen, saved or not. */
	written: boolean;
	setLines: (change: (lines: Line[]) => Line[]) => void;
	/** Puts the original's lines here, times and all, to write the translation over. */
	startFromOriginal: () => Promise<void>;
	/** Drops a language's lines from the page, after its captions were removed. */
	forget: (locale: string) => void;
	/** Saves every language that was changed. False when it couldn't. */
	save: () => Promise<boolean>;
	saving: boolean;
	retry: () => Promise<void>;
	/** The lines as a file, for the video's caption track. */
	trackUrl: string | null;
}

export function useCaptions(input: {
	uploadId: string;
	original: string;
	/** The language on screen. */
	locale: string;
	/** Languages that have captions. */
	available: string[];
	initial: CaptionProgress;
}): CaptionsState {
	const { uploadId, original, locale } = input;
	const revalidator = useRevalidator();
	const [progress, setProgress] = useState(input.initial);
	const [byLocale, setByLocale] = useState<Record<string, Line[]>>({});
	const [dirty, setDirty] = useState<string[]>([]);
	const [saving, setSaving] = useState(false);
	const making = progress.status === "waiting" || progress.status === "working";
	const has = input.available.includes(locale);
	// Just made, they load once the page knows their file.
	const coming = locale === original && (making || progress.status === "done");
	const lines = byLocale[locale] ?? (has || coming ? undefined : []);
	const base = `/admin/uploads/${uploadId}/captions`;

	// biome-ignore lint/correctness/useExhaustiveDependencies: one poll loop while they're being made
	useEffect(() => {
		if (!making) return;
		let stopped = false;
		const timer = setInterval(async () => {
			const next = await api<CaptionProgress & { ok: true }>(base).catch(() => null);
			if (stopped || !next) return;
			setProgress(next);
			// The page's checks and the video's track come from the loader.
			if (next.status === "done") void revalidator.revalidate();
		}, POLL);
		return () => {
			stopped = true;
			clearInterval(timer);
		};
	}, [making, base]);

	useEffect(() => {
		if (!has || byLocale[locale]) return;
		let stopped = false;
		api<{ cues: Cue[] }>(`${base}/${locale}`)
			.then((r) => {
				if (!stopped) setByLocale((all) => ({ ...all, [locale]: withKeys(r.cues) }));
			})
			.catch(() => toast.error("Couldn't load the captions."));
		return () => {
			stopped = true;
		};
	}, [has, locale, base, byLocale]);

	const setLines = useCallback(
		(change: (lines: Line[]) => Line[]) => {
			setByLocale((all) => ({ ...all, [locale]: change(all[locale] ?? []) }));
			setDirty((all) => (all.includes(locale) ? all : [...all, locale]));
		},
		[locale],
	);

	async function save() {
		setSaving(true);
		try {
			for (const l of dirty) {
				const cues = (byLocale[l] ?? []).map(({ start, end, text }) => ({
					start,
					end,
					text,
				}));
				if (!cues.some((c) => c.text.trim())) {
					// Nothing was written yet, so there's nothing to save.
					if (!input.available.includes(l)) continue;
					toast.error(`The ${languageName(l)} captions have no text.`);
					return false;
				}
				await api(`${base}/${l}`, { method: "PUT", body: { cues } });
			}
			setDirty([]);
			await revalidator.revalidate();
			return true;
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "captions_in_progress"
					? "The captions are still being made."
					: "Couldn't save the captions.",
			);
			return false;
		} finally {
			setSaving(false);
		}
	}

	async function startFromOriginal() {
		try {
			const from =
				byLocale[original] ?? (await api<{ cues: Cue[] }>(`${base}/${original}`)).cues;
			if (from.length)
				setLines(() =>
					withKeys(from.map(({ start, end, text }) => ({ start, end, text }))),
				);
			else toast.error(`There are no ${languageName(original)} captions yet.`);
		} catch {
			toast.error("Couldn't load the captions.");
		}
	}

	const forget = useCallback((l: string) => {
		setByLocale(({ [l]: _gone, ...rest }) => rest);
		setDirty((all) => all.filter((other) => other !== l));
	}, []);

	async function retry() {
		try {
			await api(`${base}/retry`, { method: "POST" });
			setProgress((p) => ({ ...p, status: "waiting", error: null, canRetry: false }));
		} catch {
			toast.error("Couldn't start again. Reload the page.");
		}
	}

	// The preview follows the edits, a moment after typing stops.
	const [trackUrl, setTrackUrl] = useState<string | null>(null);
	useEffect(() => {
		if (!lines?.length) {
			setTrackUrl(null);
			return;
		}
		let url: string | null = null;
		const timer = setTimeout(() => {
			url = URL.createObjectURL(new Blob([formatVtt(lines)], { type: "text/vtt" }));
			setTrackUrl(url);
		}, 400);
		return () => {
			clearTimeout(timer);
			if (url) URL.revokeObjectURL(url);
		};
	}, [lines]);

	return {
		progress,
		making,
		lines,
		dirty: dirty.length > 0,
		written: Boolean(byLocale[original]?.some((l) => l.text.trim())),
		setLines,
		startFromOriginal,
		forget,
		save,
		saving,
		retry,
		trackUrl,
	};
}

const Row = memo(function Row(props: {
	line: Line;
	active: boolean;
	dir: "ltr" | "rtl";
	onPlay: (at: number) => void;
	onText: (key: number, text: string) => void;
	onRemove: (key: number) => void;
}) {
	const { line } = props;
	const at = formatClock(line.start);
	return (
		<li
			className={cn(
				"flex items-start gap-2 rounded-lg px-2 py-1 [content-visibility:auto] [contain-intrinsic-size:auto_40px]",
				props.active && "bg-zinc-100",
			)}
		>
			<button
				type="button"
				aria-label={`Play from ${at}`}
				onClick={() => props.onPlay(line.start)}
				className="mt-1 flex w-16 shrink-0 items-center gap-1 rounded-md px-1.5 py-1 font-mono text-xs text-zinc-600 hover:bg-zinc-200"
			>
				<Play className="size-3" aria-hidden="true" />
				{at}
			</button>
			<Textarea
				aria-label={`Caption at ${at}`}
				dir={props.dir}
				rows={1}
				value={line.text}
				onChange={(e) => props.onText(line.key, e.target.value.replace(/\n/g, " "))}
				className="min-h-8 flex-1 resize-none px-2.5 py-1.5 [field-sizing:content]"
			/>
			<button
				type="button"
				aria-label={`Remove the caption at ${at}`}
				onClick={() => props.onRemove(line.key)}
				className="mt-1.5 rounded p-1 text-zinc-500 hover:bg-zinc-200"
			>
				<Trash2 className="size-3.5" aria-hidden="true" />
			</button>
		</li>
	);
});

export function CaptionEditor(props: {
	captions: CaptionsState;
	locale: string;
	original: string;
	/** Other languages can be chosen, under the video. */
	several: boolean;
	video: RefObject<HTMLVideoElement | null>;
	noSpeech: boolean;
	onNoSpeech: (value: boolean) => void;
}) {
	const { captions, locale, original, video } = props;
	const { progress, making, lines, setLines } = captions;
	const [now, setNow] = useState(-1);
	const fileRef = useRef<HTMLInputElement>(null);
	const isOriginal = locale === original;
	const waiting = isOriginal && making;

	useEffect(() => {
		const el = video.current;
		if (!el) return;
		const onTime = () => setNow(el.currentTime);
		el.addEventListener("timeupdate", onTime);
		return () => el.removeEventListener("timeupdate", onTime);
	}, [video]);
	const active = useMemo(
		() => lines?.find((l) => now >= l.start && now < l.end)?.key,
		[lines, now],
	);

	const play = useCallback(
		(at: number) => {
			const el = video.current;
			if (!el) return;
			el.currentTime = at;
			void el.play().catch(() => {});
		},
		[video],
	);
	const changeText = useCallback(
		(key: number, text: string) =>
			setLines((all) => all.map((l) => (l.key === key ? { ...l, text } : l))),
		[setLines],
	);
	const remove = useCallback(
		(key: number) => setLines((all) => all.filter((l) => l.key !== key)),
		[setLines],
	);

	/** A new line where the video is now, up to the next one. */
	function add() {
		const start = Math.round((video.current?.currentTime ?? 0) * 10) / 10;
		if (lines?.some((l) => Math.abs(l.start - start) < 0.1)) {
			toast.error("There's already a caption here. Move the video to where the words start.");
			return;
		}
		video.current?.pause();
		setLines((all) => {
			const next = all.find((l) => l.start > start);
			const line = {
				key: ++lastKey,
				start,
				end: Math.min(start + 4, next?.start ?? start + 4),
				text: "",
			};
			return [
				...all.map((l) => (l.start < start && l.end > start ? { ...l, end: start } : l)),
				line,
			].sort((a, b) => a.start - b.start);
		});
	}

	async function takeFile(file: File) {
		const cues = parseVtt(await file.text());
		if (!cues.length) {
			toast.error("That file has no captions we can read. Use a .vtt or .srt file.");
			return;
		}
		if (
			lines?.length &&
			!confirm(`Replace these ${lines.length} lines with the ${cues.length} in the file?`)
		)
			return;
		setLines(() => withKeys(cues));
	}

	return (
		<section
			id="captions"
			aria-label="Captions"
			className="flex scroll-mt-20 flex-col gap-3 rounded-xl border p-5"
		>
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="flex min-w-0 flex-col gap-1">
					<h2 className="m-0 text-base font-semibold">
						Captions in {languageName(locale)}
					</h2>
					<span className="text-[13px] text-muted-foreground">
						{waiting
							? "Learners read these, and the tutor answers from them."
							: progress.status === "done" && isOriginal
								? "Made from the video's sound. Check names and special words: click a time to hear a line, and fix it here."
								: "Click a time to hear a line, and fix its words here."}
						{props.several ? " Choose the language under the video." : ""}
					</span>
				</div>
				{!waiting && lines ? (
					<span className="flex flex-wrap items-center gap-2">
						<button
							type="button"
							className={cn(buttonClass.ghost, "h-8 text-[13px]")}
							onClick={() => fileRef.current?.click()}
						>
							<FileUp className="size-3.5" aria-hidden="true" />
							Use a file
						</button>
						<input
							ref={fileRef}
							type="file"
							accept=".vtt,.srt"
							aria-label="Captions file"
							className="hidden"
							onChange={(e) => {
								const file = e.target.files?.[0];
								if (file) void takeFile(file);
								e.target.value = "";
							}}
						/>
						<button
							type="button"
							className={cn(buttonClass.ghost, "h-8 text-[13px]")}
							onClick={add}
						>
							<Plus className="size-3.5" aria-hidden="true" />
							Add line
						</button>
						<button
							type="button"
							disabled={!captions.dirty || captions.saving}
							className={cn(buttonClass.outline, "h-8 text-[13px]")}
							onClick={async () => {
								if (await captions.save()) toast.success("Captions saved");
							}}
						>
							{captions.saving ? (
								<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
							) : null}
							Save captions
						</button>
					</span>
				) : null}
			</div>

			<div role="status" className="contents">
				{waiting ? (
					<div className="flex flex-wrap items-center gap-2.5 rounded-lg bg-zinc-50 px-4 py-3 text-[13px]">
						<Loader2 className="size-4 animate-spin" aria-hidden="true" />
						<span className="flex flex-col">
							<span className="font-medium">
								Making the captions…
								{progress.total > 1
									? ` ${progress.done} of ${progress.total} parts done`
									: ""}
							</span>
							<span className="text-muted-foreground">
								{progress.error ??
									"This usually takes a minute or two. You can fill in the rest, or leave and come back."}
							</span>
						</span>
						{progress.canRetry ? <Retry captions={captions} /> : null}
					</div>
				) : isOriginal &&
					lines &&
					!lines.length &&
					progress.status !== "given" &&
					!props.noSpeech ? (
					<div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-warning-line bg-warning-soft px-4 py-3 text-[13px] text-warning-ink">
						<TriangleAlert
							className="size-4 shrink-0 text-warning"
							aria-hidden="true"
						/>
						<span className="flex min-w-0 flex-1 flex-col">
							<span className="font-medium">
								{progress.status === "silent"
									? "We didn't hear anyone speak in this video."
									: "The academy couldn't make the captions."}
							</span>
							<span>
								{progress.error ? `${progress.error} ` : ""}
								If someone does speak, use a .vtt or .srt file, or write the lines
								with Add line.
							</span>
						</span>
						{progress.canRetry ? <Retry captions={captions} /> : null}
					</div>
				) : null}
			</div>

			{lines === undefined && !waiting ? (
				<span className="flex items-center gap-2 text-[13px] text-muted-foreground">
					<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
					Loading the captions…
				</span>
			) : null}
			{!waiting && lines?.length ? (
				<ol className="-mx-2 my-0 flex max-h-[420px] list-none flex-col overflow-y-auto p-0">
					{lines.map((line) => (
						<Row
							key={line.key}
							line={line}
							active={line.key === active}
							dir={localeDir(locale as Locale)}
							onPlay={play}
							onText={changeText}
							onRemove={remove}
						/>
					))}
				</ol>
			) : null}
			{!isOriginal && lines && !lines.length ? (
				<div className="flex flex-wrap items-center gap-3 rounded-lg bg-zinc-50 px-4 py-3 text-[13px]">
					<span className="min-w-0 flex-1 basis-60 text-muted-foreground">
						No {languageName(locale)} captions yet. Use a .vtt or .srt file, or take the{" "}
						{languageName(original)} lines and write the translation over them.
					</span>
					<button
						type="button"
						className={cn(buttonClass.outline, "h-8 text-[13px]")}
						onClick={() => void captions.startFromOriginal()}
					>
						Start from the {languageName(original)} lines
					</button>
				</div>
			) : null}
			{!waiting && isOriginal && lines && !lines.length ? (
				<label className="flex items-center gap-2 text-[13px]">
					<Checkbox
						checked={props.noSpeech}
						onCheckedChange={(v) => props.onNoSpeech(v === true)}
					/>
					Nobody speaks in this video. Publish it without captions.
				</label>
			) : null}
		</section>
	);
}

function Retry({ captions }: { captions: CaptionsState }) {
	return (
		<button
			type="button"
			className={cn(buttonClass.outline, "h-8 text-[13px]")}
			onClick={() => void captions.retry()}
		>
			<RotateCw className="size-3.5" aria-hidden="true" />
			Try again
		</button>
	);
}

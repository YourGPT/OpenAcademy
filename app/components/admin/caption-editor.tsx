/**
 * The captions on the review page: waits while the academy makes them from the video's sound,
 * then lets the admin hear each line, fix its words and set when it shows, all in one place.
 */
import { type Locale, localeDir } from "@locales/index";
import { type Cue, formatVtt, parseClock, parseVtt } from "@server/lib/vtt";
import type { CaptionProgress } from "@server/services/captions";
import { FileUp, Loader2, Play, Plus, RotateCw, Trash2, TriangleAlert } from "lucide-react";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useRevalidator } from "react-router";
import { toast } from "sonner";
import { buttonClass } from "@/components/admin/bits";
import { PlayerBar, type PreviewPlayer, useVideoTime } from "@/components/admin/preview-player";
import { LanguageTabs } from "@/components/admin/video-files";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api } from "@/lib/api";
import {
	addLine,
	endLineAt,
	formatTenths,
	type Line,
	MIN_LENGTH,
	putLine,
	removeLine,
	startLineAt,
	withoutEmpty,
} from "@/lib/caption-lines";
import { languageName } from "@/lib/coanimator-prompt";
import { cn } from "@/lib/utils";

let lastKey = 0;
const withKeys = (cues: Cue[]): Line[] => cues.map((c) => ({ ...c, key: ++lastKey }));

const POLL = 3000;

export interface CaptionsState {
	progress: CaptionProgress;
	making: boolean;
	/** Lines of a language, or undefined while they load. */
	lines: Line[] | undefined;
	/** Languages with changes that aren't saved. */
	dirty: string[];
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
				const cues = withoutEmpty(byLocale[l] ?? []).map(({ start, end, text }) => ({
					start,
					end,
					text,
				}));
				if (!cues.length) {
					// Nothing was written yet, so there's nothing to save.
					if (!input.available.includes(l)) continue;
					toast.error(`The ${languageName(l)} captions have no text.`);
					return false;
				}
				await api(`${base}/${l}`, { method: "PUT", body: { cues } });
			}
			// Empty lines aren't saved, so they go from the page too.
			setByLocale((all) => ({
				...all,
				...Object.fromEntries(dirty.map((l) => [l, withoutEmpty(all[l] ?? [])])),
			}));
			setDirty([]);
			await revalidator.revalidate();
			return true;
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "captions_in_progress"
					? "The captions are still being made."
					: error instanceof ApiError && error.code === "upload_replaced"
						? "This video was replaced or deleted in the meantime, so nothing was saved. Open it again from its course."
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
		dirty,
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

/** When a line starts or ends. Typing "15", "0:15" or "0:15.5" all work. */
function TimeField(props: {
	label: string;
	value: number;
	/** False when the line can't be there. */
	onSet: (at: number) => boolean;
	/** After Enter took the time. */
	onEnter: (field: HTMLInputElement) => void;
}) {
	const [typed, setTyped] = useState<string | null>(null);
	/** What was tried already, so leaving the field after Enter doesn't try it again. */
	const tried = useRef<string | null>(null);
	const at = typed?.trim() ? parseClock(typed) : typed === null ? props.value : null;
	const text = typed ?? formatTenths(props.value);
	function commit(): boolean {
		if (typed === null) return true;
		if (at === null || typed === tried.current) return false;
		tried.current = typed;
		return props.onSet(at);
	}
	return (
		<Input
			aria-label={props.label}
			aria-invalid={at === null || undefined}
			autoComplete="off"
			value={text}
			style={{ width: `calc(${Math.max(7, text.length)}ch + 14px)` }}
			onFocus={(e) => e.target.select()}
			onChange={(e) => setTyped(e.target.value)}
			onBlur={() => {
				commit();
				tried.current = null;
				setTyped(null);
			}}
			onKeyDown={(e) => {
				if (e.key === "Escape") setTyped(null);
				if (e.key !== "Enter") return;
				// Else the key also lands in the text that gets the focus.
				e.preventDefault();
				if (commit()) props.onEnter(e.currentTarget);
			}}
			className="h-8 px-1.5 text-center font-mono text-xs text-foreground md:text-xs"
		/>
	);
}

const Row = memo(function Row(props: {
	line: Line;
	active: boolean;
	dir: "ltr" | "rtl";
	onPlay: (line: Line) => void;
	onTime: (key: number, edge: "start" | "end", at: number) => boolean;
	onText: (key: number, text: string) => void;
	onRemove: (key: number) => void;
}) {
	const { line } = props;
	const at = formatTenths(line.start);
	const toText = (field: HTMLInputElement) =>
		field.closest("li")?.querySelector("textarea")?.focus({ preventScroll: true });
	return (
		<li
			data-key={line.key}
			className={cn(
				"flex flex-wrap items-start gap-2 rounded-lg px-2 py-1 sm:flex-nowrap [content-visibility:auto] [contain-intrinsic-size:auto_42px]",
				props.active && "bg-zinc-100",
			)}
		>
			<button
				type="button"
				aria-label={`Play from ${at}`}
				onClick={() => props.onPlay(line)}
				className="flex size-8 shrink-0 items-center justify-center rounded-md text-zinc-600 hover:bg-zinc-200"
			>
				<Play className="size-3.5" aria-hidden="true" />
			</button>
			<span dir="ltr" className="flex shrink-0 items-center gap-1 text-xs text-zinc-500">
				<TimeField
					label="Start time"
					value={line.start}
					onSet={(t) => props.onTime(line.key, "start", t)}
					onEnter={toText}
				/>
				<span aria-hidden="true">–</span>
				<TimeField
					label="End time"
					value={line.end}
					onSet={(t) => props.onTime(line.key, "end", t)}
					onEnter={toText}
				/>
			</span>
			<Textarea
				aria-label={`Caption at ${at}`}
				dir={props.dir}
				rows={1}
				value={line.text}
				onChange={(e) => props.onText(line.key, e.target.value.replace(/\n/g, " "))}
				className="min-h-8 flex-1 resize-none px-2.5 py-1.5 [field-sizing:content] max-sm:order-last max-sm:basis-full"
			/>
			<button
				type="button"
				data-remove
				aria-label={`Remove the caption at ${at}`}
				onClick={() => props.onRemove(line.key)}
				className="mt-1 rounded p-1 text-zinc-500 hover:bg-zinc-200 max-sm:ms-auto"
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
	/** Languages to choose from. */
	codes: string[];
	onLocale: (code: string) => void;
	player: PreviewPlayer;
	durationSec: number;
	noSpeech: boolean;
	onNoSpeech: (value: boolean) => void;
}) {
	const { captions, locale, original, player, durationSec } = props;
	const { progress, making, lines, setLines } = captions;
	const [active, setActive] = useState<number | undefined>();
	const fileRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLOListElement>(null);
	/** The line to show once they're drawn again, and what to focus in it: its start, or its bin. */
	const showNext = useRef<{ key: number; focus?: "input" | "[data-remove]" } | null>(null);
	const isOriginal = locale === original;
	const waiting = isOriginal && making;
	const dir = localeDir(locale as Locale);

	/** Scrolls the list to a line. The page stays where it is. */
	const reveal = useCallback((key: number) => {
		const list = listRef.current;
		const row = list?.querySelector<HTMLElement>(`[data-key="${key}"]`);
		if (!list || !row) return;
		const [box, r] = [list.getBoundingClientRect(), row.getBoundingClientRect()];
		if (r.top < box.top) list.scrollTop -= box.top - r.top;
		else if (r.bottom > box.bottom) list.scrollTop += r.bottom - box.bottom;
	}, []);

	useVideoTime(player, (at) => {
		const key = lines?.find((l) => at >= l.start && at < l.end)?.key;
		if (key === active) return;
		setActive(key);
		// The list follows the video, unless someone is writing in it.
		if (key && player.playing && !listRef.current?.contains(document.activeElement))
			reveal(key);
	});

	// biome-ignore lint/correctness/useExhaustiveDependencies: after the lines have changed
	useEffect(() => {
		const next = showNext.current;
		if (!next) return;
		showNext.current = null;
		reveal(next.key);
		if (next.focus)
			listRef.current
				?.querySelector<HTMLElement>(`[data-key="${next.key}"] ${next.focus}`)
				?.focus({ preventScroll: true });
	}, [lines, reveal]);

	const play = useCallback(
		(line: Line) => {
			player.seek(line.start);
			player.play();
		},
		[player],
	);
	const changeText = useCallback(
		(key: number, text: string) =>
			setLines((all) => all.map((l) => (l.key === key ? { ...l, text } : l))),
		[setLines],
	);
	const linesRef = useRef(lines);
	linesRef.current = lines;
	const remove = useCallback(
		(key: number) => {
			const all = linesRef.current ?? [];
			const i = all.findIndex((l) => l.key === key);
			const line = all[i];
			if (!line) return;
			const near = all[i + 1] ?? all[i - 1];
			if (near) showNext.current = { key: near.key, focus: "[data-remove]" };
			setLines((now) => removeLine(now, key));
			if (line.text.trim())
				toast("Caption removed", {
					action: {
						label: "Undo",
						onClick: () => setLines((now) => putLine(now, line)),
					},
				});
		},
		[setLines],
	);

	function add() {
		const key = ++lastKey;
		const now = player.video.current?.currentTime ?? 0;
		const next = addLine(lines ?? [], now, key, durationSec || Number.POSITIVE_INFINITY);
		if (!next) {
			toast.error("There's no room for another line here. Move back in the video.");
			return;
		}
		player.video.current?.pause();
		showNext.current = { key, focus: "input" };
		setLines(() => next);
	}

	/** Sets when a line starts or ends. False when it can't be then. */
	const changeTime = useCallback(
		(key: number, edge: "start" | "end", at: number): boolean => {
			const all = linesRef.current ?? [];
			const videoEnd = durationSec || Number.POSITIVE_INFINITY;
			const next = (edge === "start" ? startLineAt : endLineAt)(all, key, at, videoEnd);
			if (!next) {
				toast.error(
					edge === "end"
						? "A line has to end after it starts."
						: at > videoEnd - MIN_LENGTH
							? "That's after the end of the video."
							: "Another line starts there. Choose a time a little before or after it.",
				);
				return false;
			}
			const { end } = next.find((l) => l.key === key)!;
			if (edge === "end" && at > end + 0.05)
				toast(
					`It ends at ${formatTenths(end)}, where the next line or the video's end is.`,
				);
			showNext.current = { key };
			setLines(() => next);
			return true;
		},
		[setLines, durationSec],
	);

	async function takeFile(file: File) {
		const all = parseVtt(await file.text());
		if (!all.length) {
			toast.error("That file has no captions we can read. Use a .vtt or .srt file.");
			return;
		}
		const cues = durationSec ? all.filter((c) => c.start < durationSec) : all;
		if (!cues.length) {
			toast.error("Every line in that file is after the end of the video.");
			return;
		}
		if (
			lines?.length &&
			!confirm(`Replace these ${lines.length} lines with the ${cues.length} in the file?`)
		)
			return;
		setLines(() => withKeys(cues));
		const late = all.length - cues.length;
		if (late)
			toast.warning(
				`${late} ${late === 1 ? "line starts" : "lines start"} after the end of the video, so ${late === 1 ? "it was" : "they were"} left out.`,
			);
	}

	return (
		<section
			id="captions"
			aria-label="Captions"
			className="flex scroll-mt-20 flex-col gap-3 rounded-xl border p-5"
		>
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
					<h2 className="m-0 text-base font-semibold">
						Captions in {languageName(locale)}
					</h2>
					<span className="text-[13px] text-muted-foreground">
						{waiting
							? "Learners read these, and the tutor answers from them."
							: `${progress.status === "done" && isOriginal ? "Made from the video's sound, so check names and special words. " : ""}Press play to hear a line. Click its times to change when it shows.`}
					</span>
				</div>
				<LanguageTabs
					label="Captions language"
					codes={props.codes}
					value={locale}
					onChange={props.onLocale}
				/>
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

			{!waiting && lines ? (
				<>
					<PlayerBar player={player} durationSec={durationSec} />
					<div className="flex flex-wrap items-center gap-2 border-t pt-3">
						<button
							type="button"
							className={cn(buttonClass.outline, "h-8 text-[13px]")}
							onClick={add}
						>
							<Plus className="size-3.5" aria-hidden="true" />
							Add line
						</button>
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
						<span className="ms-auto flex items-center gap-2.5">
							{captions.dirty.length ? (
								<span className="text-xs text-amber-800">
									Not saved yet: {captions.dirty.map(languageName).join(", ")}
								</span>
							) : null}
							<button
								type="button"
								disabled={!captions.dirty.length || captions.saving}
								className={cn(buttonClass.outline, "h-8 text-[13px]")}
								onClick={async () => {
									const empty = lines.some((l) => !l.text.trim());
									if (await captions.save())
										toast.success(
											empty
												? "Captions saved, without the empty lines"
												: "Captions saved",
										);
								}}
							>
								{captions.saving ? (
									<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
								) : null}
								Save captions
							</button>
						</span>
					</div>
				</>
			) : null}

			{lines === undefined && !waiting ? (
				<span className="flex items-center gap-2 text-[13px] text-muted-foreground">
					<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
					Loading the captions…
				</span>
			) : null}
			{!waiting && lines?.length ? (
				<ol
					ref={listRef}
					className="-mx-2 my-0 flex max-h-[420px] list-none flex-col overflow-y-auto p-0"
				>
					{lines.map((line) => (
						<Row
							key={line.key}
							line={line}
							active={line.key === active}
							dir={dir}
							onPlay={play}
							onTime={changeTime}
							onText={changeText}
							onRemove={remove}
						/>
					))}
				</ol>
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

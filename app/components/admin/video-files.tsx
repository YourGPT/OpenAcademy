/**
 * Changing a video's languages, audio and pictures on the review page, one file at a time. Each
 * change is saved when it's made: for a published video, learners get it straight away.
 */
import { LOCALES, type Locale, localeDir, localeName } from "@locales/index";
import { ImageIcon, Loader2, Pencil, Plus, Trash2, Upload, X } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { Link, useRevalidator } from "react-router";
import { toast } from "sonner";
import { buttonClass, Pill } from "@/components/admin/bits";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ApiError, api } from "@/lib/api";
import { languageName } from "@/lib/coanimator-prompt";
import { sendFiles, type UploadTarget } from "@/lib/upload-client";
import { cn } from "@/lib/utils";
import { audioFile, frameOf, pictureOf } from "@/lib/video-file.client";

type FileInput = { kind: "audio" | "poster" | "chapter"; locale?: string };

const FILE_ERRORS: Record<string, string> = {
	uploads_off: "Uploads are off until the R2 API token is set. See Settings › System.",
	files_missing: "The file didn't arrive. Try again.",
	not_found: "This has changed in the meantime. Reload the page.",
	captions_in_progress: "The captions are still being made.",
};

/** Something the admin should read as it is. */
class Told extends Error {}

const words = (error: unknown) =>
	error instanceof Told
		? error.message
		: ((error instanceof ApiError && FILE_ERRORS[error.code]) ??
			(error instanceof Error && !(error instanceof ApiError)
				? error.message
				: "That didn't work. Try again."));

export interface VideoFiles {
	/** How far each file is, from 0 to 1, by the name it was sent under. */
	sending: Record<string, number>;
	busy: boolean;
	/** Reads a file, sends it, and gives its path in the video. Null when it didn't work. */
	send: (
		name: string,
		input: FileInput,
		read: (signal: AbortSignal) => Promise<File | null>,
	) => Promise<string | null>;
	cancel: (name: string) => void;
	remove: (path: string) => Promise<boolean>;
}

export function useVideoFiles(uploadId: string): VideoFiles {
	const revalidator = useRevalidator();
	const [sending, setSending] = useState<Record<string, number>>({});
	const [removing, setRemoving] = useState(0);
	const controllers = useRef(new Map<string, AbortController>());
	useEffect(() => {
		const all = controllers.current;
		return () => {
			for (const c of all.values()) c.abort();
		};
	}, []);
	const base = `/admin/uploads/${uploadId}`;

	const send: VideoFiles["send"] = async (name, input, read) => {
		if (controllers.current.has(name)) return null;
		const controller = new AbortController();
		const { signal } = controller;
		controllers.current.set(name, controller);
		const report = (part: number) => setSending((all) => ({ ...all, [name]: part }));
		report(0);
		try {
			const file = await read(signal);
			if (!file) return null;
			signal.throwIfAborted();
			const { target } = await api<{ target: UploadTarget }>(`${base}/files`, {
				body: { ...input, name: file.name, size: file.size },
			});
			const parts = await sendFiles(
				[target],
				() => file,
				(sent) => report(sent / file.size),
				signal,
			);
			const done = await api<{ path: string }>(`${base}/files/done`, {
				body: { path: target.path, parts: parts[target.path] },
			});
			await revalidator.revalidate();
			return done.path;
		} catch (error) {
			if (!signal.aborted) toast.error(words(error));
			return null;
		} finally {
			controllers.current.delete(name);
			setSending(({ [name]: _done, ...rest }) => rest);
		}
	};

	const remove: VideoFiles["remove"] = async (path) => {
		setRemoving((n) => n + 1);
		try {
			await api(`${base}/${path}`, { method: "DELETE" });
			await revalidator.revalidate();
			return true;
		} catch (error) {
			toast.error(words(error));
			return false;
		} finally {
			setRemoving((n) => n - 1);
		}
	};

	return {
		sending,
		busy: removing > 0 || Object.keys(sending).length > 0,
		send,
		cancel: (name) => controllers.current.get(name)?.abort(),
		remove,
	};
}

const nameOf = (code: string) =>
	LOCALES.includes(code as Locale) ? localeName(code as Locale) : code;

/** One button per language, for the texts below it. */
export function LanguageTabs(props: {
	label: string;
	codes: string[];
	value: string;
	onChange: (code: string) => void;
}) {
	if (props.codes.length < 2) return null;
	return (
		<div
			role="radiogroup"
			aria-label={props.label}
			className="flex flex-wrap gap-0.5 rounded-lg bg-zinc-100 p-[3px]"
		>
			{props.codes.map((code) => (
				// biome-ignore lint/a11y/useSemanticElements: a segmented control, as in the design
				<button
					key={code}
					type="button"
					role="radio"
					aria-checked={props.value === code}
					onClick={() => props.onChange(code)}
					lang={code}
					className={cn(
						"h-7 rounded-md px-2.5 text-xs font-medium",
						props.value === code
							? "bg-white text-zinc-950 shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
							: "text-zinc-500",
					)}
				>
					{nameOf(code)}
				</button>
			))}
		</div>
	);
}

const small = "h-7 px-2 text-xs";
const trash = "rounded p-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-40";
const clock = (sec: number) =>
	`${Math.floor(sec / 60)}:${String(Math.round(sec) % 60).padStart(2, "0")}`;

/** Every language of the video, with its audio and captions to add, change or remove. */
export function LanguagesCard(props: {
	files: VideoFiles;
	codes: string[];
	original: string;
	audio: Record<string, string>;
	captions: Record<string, string>;
	/** The original's captions are written or being made, without a file yet. */
	originalPending: string | null;
	enabled: string[];
	/** Learners can watch it now, so changes reach them at once. */
	live: boolean;
	durationSec: number;
	canEditLanguages: boolean;
	onAdd: (code: string) => void;
	/** The language is gone, with everything in it. */
	onRemoved: (code: string) => void;
	onEditCaptions: (code: string) => void;
	onCaptionsRemoved: (code: string) => void;
}) {
	const { files, original, audio, captions, live } = props;
	const [choosing, setChoosing] = useState<string | null>(null);
	const input = useRef<HTMLInputElement>(null);
	const free = LOCALES.filter((l) => !props.codes.includes(l));
	const now = live ? " Learners lose it straight away." : "";

	async function addAudio(code: string, picked: File) {
		const path = await files.send(
			`audio:${code}`,
			{ kind: "audio", locale: code },
			async (signal) => {
				const read = await audioFile(picked, signal);
				if (!read.ok)
					throw new Told(
						read.problem === "no_sound"
							? "There's no sound in that file."
							: "This browser can't use that file. Try an .m4a file.",
					);
				const off = Math.abs(read.duration - props.durationSec);
				if (
					props.durationSec &&
					off > Math.max(5, props.durationSec / 10) &&
					!confirm(
						`This audio is ${clock(read.duration)} long, but the video is ${clock(props.durationSec)}. Use it anyway?`,
					)
				)
					return null;
				return read.file;
			},
		);
		if (path) toast.success(`${languageName(code)} audio added`);
	}

	async function removeAudio(code: string) {
		const name = languageName(code);
		if (!confirm(`Remove the ${name} audio?${now}`)) return;
		if (await files.remove(`audio/${code}`)) toast.success(`${name} audio removed`);
	}

	async function removeCaptions(code: string) {
		const name = languageName(code);
		if (!confirm(`Remove the ${name} captions?${now}`)) return;
		if (await files.remove(`captions/${code}`)) {
			props.onCaptionsRemoved(code);
			toast.success(`${name} captions removed`);
		}
	}

	async function removeLanguage(code: string) {
		const name = languageName(code);
		if (
			!confirm(
				`Remove ${name} from this video? Its audio, captions, title and chapter titles are deleted.${now}`,
			)
		)
			return;
		if (await files.remove(`languages/${code}`)) {
			props.onRemoved(code);
			toast.success(`${name} removed`);
		}
	}

	return (
		<section aria-label="Languages" className="overflow-hidden rounded-xl border">
			<div className="flex flex-wrap items-start justify-between gap-3 px-5 pb-3 pt-5">
				<div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
					<h2 className="m-0 text-base font-semibold">Languages</h2>
					<span className="text-[13px] text-muted-foreground">
						Without audio in their language, learners hear the original with that
						language's captions.
						{live ? " Changes here reach learners straight away." : ""}
					</span>
				</div>
				{free.length ? (
					<DropdownMenu>
						<DropdownMenuTrigger className={cn(buttonClass.outline, "h-8 text-[13px]")}>
							<Plus className="size-3.5" aria-hidden="true" />
							Add language
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end">
							{free.map((code) => (
								<DropdownMenuItem key={code} onSelect={() => props.onAdd(code)}>
									{localeName(code)}
								</DropdownMenuItem>
							))}
						</DropdownMenuContent>
					</DropdownMenu>
				) : null}
			</div>
			<input
				ref={input}
				type="file"
				aria-label="Audio file"
				accept=".m4a,audio/*,video/mp4"
				className="hidden"
				onChange={(e) => {
					const file = e.target.files?.[0];
					if (file && choosing) void addAudio(choosing, file);
					e.target.value = "";
				}}
			/>
			<div className="relative overflow-x-auto">
				<table className="w-full border-separate border-spacing-0 text-sm">
					<thead>
						<tr>
							{["Language", "Audio", "Captions", "Status", ""].map((h, i) => (
								<th
									key={h || i}
									scope="col"
									className="h-10 border-y px-3 text-start font-medium text-muted-foreground first:ps-5"
								>
									{h || <span className="sr-only">Remove</span>}
								</th>
							))}
						</tr>
					</thead>
					<tbody className="[&>tr:last-child>*]:border-b-0">
						{props.codes.map((code) => {
							const isOriginal = code === original;
							const name = languageName(code);
							const sent = files.sending[`audio:${code}`];
							const cell = "border-b px-3 py-3";
							return (
								<tr key={code}>
									<th
										scope="row"
										className={cn(cell, "ps-5 text-start font-normal")}
									>
										<span className="flex flex-col">
											<span
												className="self-start font-medium"
												dir={localeDir(code as Locale)}
											>
												{nameOf(code)}
											</span>
											<span className="text-xs text-muted-foreground">
												{isOriginal ? "Original" : name}
											</span>
										</span>
									</th>
									<td className={cell}>
										{isOriginal ? (
											<span className="text-zinc-600">In the video</span>
										) : sent !== undefined ? (
											<span
												role="status"
												className="flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground"
											>
												<Loader2
													className="size-3.5 animate-spin"
													aria-hidden="true"
												/>
												{sent
													? `Uploading ${Math.round(sent * 100)}%`
													: "Reading…"}
												<button
													type="button"
													aria-label={`Cancel the ${name} audio`}
													className={trash}
													onClick={() => files.cancel(`audio:${code}`)}
												>
													<X className="size-3.5" aria-hidden="true" />
												</button>
											</span>
										) : (
											<span className="flex items-center gap-1 whitespace-nowrap">
												<button
													type="button"
													aria-label={`${audio[code] ? "Replace" : "Add"} ${name} audio`}
													className={cn(buttonClass.outline, small)}
													onClick={() => {
														setChoosing(code);
														input.current?.click();
													}}
												>
													{audio[code] ? (
														<Upload
															className="size-3"
															aria-hidden="true"
														/>
													) : (
														<Plus
															className="size-3"
															aria-hidden="true"
														/>
													)}
													{audio[code] ? "Replace" : "Add audio"}
												</button>
												{audio[code] ? (
													<button
														type="button"
														aria-label={`Remove ${name} audio`}
														disabled={files.busy}
														className={trash}
														onClick={() => void removeAudio(code)}
													>
														<Trash2
															className="size-3.5"
															aria-hidden="true"
														/>
													</button>
												) : null}
											</span>
										)}
									</td>
									<td className={cell}>
										<span className="flex items-center gap-1 whitespace-nowrap">
											<button
												type="button"
												aria-label={`${captions[code] ? "Edit" : "Add"} ${name} captions`}
												className={cn(buttonClass.outline, small)}
												onClick={() => props.onEditCaptions(code)}
											>
												{captions[code] ? (
													<Pencil className="size-3" aria-hidden="true" />
												) : (
													<Plus className="size-3" aria-hidden="true" />
												)}
												{captions[code] ? "Edit" : "Add captions"}
											</button>
											{captions[code] && !isOriginal ? (
												<button
													type="button"
													aria-label={`Remove ${name} captions`}
													disabled={files.busy}
													className={trash}
													onClick={() => void removeCaptions(code)}
												>
													<Trash2
														className="size-3.5"
														aria-hidden="true"
													/>
												</button>
											) : null}
										</span>
									</td>
									<td className={cell}>
										{!props.enabled.includes(code) ? (
											<span className="flex flex-wrap items-center gap-2">
												<Pill tone="warn">Off for learners</Pill>
												{props.canEditLanguages ? (
													<Link
														to="/admin/languages"
														className="text-xs font-medium text-foreground"
													>
														Turn on in Languages
													</Link>
												) : null}
											</span>
										) : captions[code] ? (
											<Pill tone="ok">Ready</Pill>
										) : isOriginal && props.originalPending ? (
											<Pill tone="info">{props.originalPending}</Pill>
										) : (
											<Pill tone="warn">
												{audio[code] || isOriginal
													? "No captions"
													: "No files yet"}
											</Pill>
										)}
									</td>
									<td className={cn(cell, "text-end")}>
										{isOriginal ? null : (
											<button
												type="button"
												aria-label={`Remove ${name}`}
												title={`Remove ${name}`}
												disabled={files.busy}
												className={trash}
												onClick={() => void removeLanguage(code)}
											>
												<Trash2 className="size-3.5" aria-hidden="true" />
											</button>
										)}
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
		</section>
	);
}

/** A picture to change: the cover, or a chapter's. */
export function PictureMenu(props: {
	/** What it's a picture of, such as "Cover". */
	label: string;
	files: VideoFiles;
	name: string;
	kind: "poster" | "chapter";
	/** The file's name, for a chapter. */
	title?: string;
	url: string | null;
	video: RefObject<HTMLVideoElement | null>;
	/** The moment to take a picture of. Without it, the one on screen. */
	at?: number | null;
	frameLabel: string;
	onAdded?: (path: string) => void;
	onRemove: () => void;
	className?: string;
}) {
	const { files, name, video } = props;
	const input = useRef<HTMLInputElement>(null);
	const sending = files.sending[name] !== undefined;
	const width = props.kind === "poster" ? 1280 : 640;

	async function add(read: () => Promise<Blob | null>) {
		const path = await files.send(name, { kind: props.kind }, async () => {
			const blob = await read();
			if (!blob) throw new Told("We couldn't make that picture. Try another image.");
			const base = props.title?.trim() || props.kind;
			return new File([blob], `${base}.${blob.type === "image/webp" ? "webp" : "jpg"}`, {
				type: blob.type,
			});
		});
		if (!path) return;
		props.onAdded?.(path);
		toast.success(`${props.label} changed`);
	}

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger
					aria-label={`Change ${props.label.toLowerCase()}`}
					disabled={sending}
					className={cn(
						"relative flex shrink-0 items-center justify-center overflow-hidden rounded bg-zinc-100 text-zinc-500 outline-offset-2 hover:opacity-80",
						props.className,
					)}
				>
					{props.url ? (
						<img
							src={props.url}
							alt=""
							className={cn("size-full object-cover", sending && "opacity-40")}
						/>
					) : sending ? null : (
						<ImageIcon className="size-4" aria-hidden="true" />
					)}
					{sending ? (
						<Loader2 className="absolute size-4 animate-spin" aria-hidden="true" />
					) : null}
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start">
					<DropdownMenuItem
						onSelect={() =>
							void add(async () =>
								video.current ? frameOf(video.current, width, props.at) : null,
							)
						}
					>
						{props.frameLabel}
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => input.current?.click()}>
						Choose an image
					</DropdownMenuItem>
					{props.url ? (
						<DropdownMenuItem
							onSelect={props.onRemove}
							className="text-red-700 focus:text-red-700"
						>
							Remove
						</DropdownMenuItem>
					) : null}
				</DropdownMenuContent>
			</DropdownMenu>
			<input
				ref={input}
				type="file"
				accept="image/*"
				aria-label={`${props.label} image`}
				className="hidden"
				onChange={(e) => {
					const file = e.target.files?.[0];
					if (file) void add(() => pictureOf(file, width));
					e.target.value = "";
				}}
			/>
		</>
	);
}

/** Plays a language's audio with the muted video, to hear whether the two fit. */
export function useAudioPreview(video: RefObject<HTMLVideoElement | null>, url: string | null) {
	useEffect(() => {
		const el = video.current;
		if (!el || !url) return;
		const audio = new Audio(url);
		audio.preload = "auto";
		const wasMuted = el.muted;
		el.muted = true;
		const follow = () => {
			if (Math.abs(audio.currentTime - el.currentTime) > 0.3)
				audio.currentTime = el.currentTime;
			audio.volume = el.volume;
			audio.playbackRate = el.playbackRate;
			// Past its end there's nothing to play.
			if (el.paused || audio.ended) audio.pause();
			else if (audio.paused) void audio.play().catch(() => {});
		};
		const events = ["play", "playing", "pause", "seeked", "ratechange", "timeupdate"] as const;
		for (const e of events) el.addEventListener(e, follow);
		follow();
		return () => {
			for (const e of events) el.removeEventListener(e, follow);
			audio.pause();
			audio.removeAttribute("src");
			el.muted = wasMuted;
		};
	}, [video, url]);
}

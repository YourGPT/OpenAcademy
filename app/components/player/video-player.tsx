import { type Cue, parseVtt } from "@server/lib/vtt";
import {
	Captions,
	ChevronDown,
	Maximize,
	Minimize,
	Pause,
	Play,
	Volume2,
	VolumeX,
} from "lucide-react";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export interface PlayerChapter {
	id: string;
	startSec: number;
	title: string;
}

export interface PlayerLanguage {
	code: string;
	name: string;
	dir: "ltr" | "rtl";
}

export interface PlayerHandle {
	seek: (seconds: number, play?: boolean) => void;
	/** Where the video is, or, before it has loaded, where it will start. */
	currentTime: () => number;
}

export interface VideoPlayerProps {
	/** The MP4 in R2. Plays when there's no HLS link, and if HLS fails. */
	videoUrl: string;
	/** Adaptive HLS from Cloudflare Stream (a signed manifest link), when the lesson is there. */
	hlsUrl?: string | null;
	posterUrl: string | null;
	storyboardUrl: string | null;
	durationSec: number | null;
	chapters: PlayerChapter[];
	/** Extra-language audio files by language. The original is in the video. */
	audioUrls: Record<string, string>;
	captionUrls: Record<string, string>;
	languages: Record<string, PlayerLanguage>;
	originalLocale: string;
	audio: string;
	captions: string | null;
	onAudioChange: (code: string) => void;
	onCaptionsChange: (code: string | null) => void;
	onTime?: (seconds: number) => void;
	onPlayState?: (playing: boolean) => void;
	onEnded?: () => void;
	startAt?: number;
	labels: {
		play: string;
		pause: string;
		mute: string;
		unmute: string;
		fullscreen: string;
		audio: string;
		audioFor: string;
		captions: string;
		off: string;
		original: string;
		seek: string;
	};
}

const DRIFT = 0.3;

/** hls.js, for browsers without native HLS. Kept out of the server build (Workers size limits). */
const loadHls = import.meta.env.SSR ? null : () => import("hls.js");

export function formatTime(seconds: number): string {
	const s = Math.max(0, Math.floor(seconds || 0));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const sec = String(s % 60).padStart(2, "0");
	return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** The chapter playing at `t`. */
export function chapterAt(chapters: PlayerChapter[], t: number): PlayerChapter | null {
	let current: PlayerChapter | null = null;
	for (const ch of chapters) if (ch.startSec <= t + 0.25) current = ch;
	return current;
}

/** The file behind a signed link: the same until the lesson's video is replaced. */
export function mediaFile(url: string): string {
	return url.split("?")[0];
}

/**
 * The lesson video. Extra-language audio is a separate .m4a: the video plays muted and the
 * audio element follows it, re-synced on play, pause, seek, rate change and stalls.
 *
 * Signed links change whenever the page reloads its data; the player keeps the ones it started
 * with, so a refresh never restarts the video. A different video (the lesson's was replaced)
 * starts a fresh player.
 */
export const VideoPlayer = forwardRef<PlayerHandle, VideoPlayerProps>(
	function VideoPlayer(props, ref) {
		return <VideoPlayerForFile key={mediaFile(props.videoUrl)} ref={ref} {...props} />;
	},
);

const VideoPlayerForFile = forwardRef<PlayerHandle, VideoPlayerProps>(
	function VideoPlayerForFile(props, ref) {
		const {
			videoUrl,
			posterUrl,
			storyboardUrl,
			chapters,
			audioUrls,
			captionUrls,
			languages,
			originalLocale,
			audio,
			captions,
			labels,
		} = props;
		const videoRef = useRef<HTMLVideoElement>(null);
		const audioRef = useRef<HTMLAudioElement>(null);
		// The links this video started with (they last hours): see VideoPlayer.
		const [hlsUrl] = useState(props.hlsUrl ?? null);
		const [videoSrc] = useState(videoUrl);
		const [startAt] = useState(props.startAt);
		// Stream's HLS when there is a link; the R2 MP4 otherwise, or once HLS fails.
		const [source, setSource] = useState<"hls" | "mp4">(hlsUrl ? "hls" : "mp4");
		/** Where to pick up after switching from HLS to the MP4. */
		const resumeAt = useRef<{ time: number; play: boolean } | null>(null);
		const wrapRef = useRef<HTMLDivElement>(null);
		const [playing, setPlaying] = useState(false);
		// hls.js waits for Play, so show the saved place until then (the MP4 seeks there on load).
		const [time, setTime] = useState(() =>
			props.hlsUrl && props.startAt && props.startAt > 1 ? props.startAt : 0,
		);
		const [duration, setDuration] = useState(props.durationSec ?? 0);
		const [muted, setMuted] = useState(false);
		const [fullscreen, setFullscreen] = useState(false);
		const [cues, setCues] = useState<Cue[]>([]);
		const [hover, setHover] = useState<{ x: number; t: number } | null>(null);
		const [storyFrames, setStoryFrames] = useState(0);
		const externalAudio = audio !== originalLocale && Boolean(audioUrls[audio]);
		const started = useRef(false);
		/** Set while the video waits for its audio track to buffer. */
		const holdForAudio = useRef(false);
		/**
		 * Whether the learner has it playing. Kept here because a failing video already reads as
		 * paused when its error fires (Chrome), and switching to the MP4 must keep it playing.
		 */
		const wantsPlay = useRef(false);
		/** The last place the learner picked (Start over, the seek bar, the arrows). Zero counts. */
		const chosen = useRef<number | null>(null);
		/** Where playback starts: the learner's pick, else the saved place. */
		const startPosition = useCallback(
			() => chosen.current ?? (startAt && startAt > 1 ? startAt : 0),
			[startAt],
		);

		/** Every seek the learner makes goes through here. */
		const jump = useCallback((seconds: number) => {
			const v = videoRef.current;
			if (!v) return;
			const at = Math.max(0, seconds);
			chosen.current = at;
			v.currentTime = at;
			setTime(at);
		}, []);

		/** Skips from where the video is, or, before it has loaded, from where it will start. */
		function skip(by: number) {
			const v = videoRef.current;
			if (!v) return;
			const from = started.current ? v.currentTime : startPosition();
			const end = v.duration || props.durationSec || Number.POSITIVE_INFINITY;
			jump(Math.min(end, from + by));
		}

		useImperativeHandle(ref, () => ({
			seek(seconds, play) {
				const v = videoRef.current;
				if (!v) return;
				jump(seconds);
				if (play) void v.play().catch(() => {});
			},
			currentTime: () =>
				started.current && videoRef.current
					? videoRef.current.currentTime
					: startPosition(),
		}));

		// Captions: read the VTT and show the current cue over the video.
		/** Duration and the resume point. Also run on mount: the server-rendered video may load first. */
		const applyStart = useCallback(
			(v: HTMLVideoElement) => {
				setDuration(v.duration || props.durationSec || 0);
				if (started.current) return;
				started.current = true;
				const at = startPosition();
				if (at > 0) v.currentTime = at;
			},
			[props.durationSec, startPosition],
		);

		useEffect(() => {
			const v = videoRef.current;
			if (v && v.readyState >= 1) applyStart(v);
		}, [applyStart]);

		useEffect(() => {
			let cancelled = false;
			setCues([]);
			const url = captions ? captionUrls[captions] : null;
			if (!url) return;
			fetch(url)
				.then((r) => (r.ok ? r.text() : ""))
				.then((text) => !cancelled && setCues(parseVtt(text)))
				.catch(() => {});
			return () => {
				cancelled = true;
			};
		}, [captions, captionUrls]);

		// Storyboard: a strip of 16:9 frames, evenly spread over the video.
		useEffect(() => {
			if (!storyboardUrl) return;
			const img = new Image();
			img.onload = () =>
				setStoryFrames(
					Math.max(1, Math.round(img.naturalWidth / ((img.naturalHeight * 16) / 9))),
				);
			img.src = storyboardUrl;
		}, [storyboardUrl]);

		const syncAudio = useCallback(
			(force = false) => {
				const v = videoRef.current;
				const a = audioRef.current;
				if (!v || !a || !externalAudio) return;
				if (force || Math.abs(a.currentTime - v.currentTime) > DRIFT)
					a.currentTime = v.currentTime;
				a.playbackRate = v.playbackRate;
				if (!v.paused && a.paused) void a.play().catch(() => {});
				if (v.paused && !a.paused) a.pause();
			},
			[externalAudio],
		);

		// Switching audio language keeps the place.
		useEffect(() => {
			const v = videoRef.current;
			const a = audioRef.current;
			if (!v) return;
			v.muted = externalAudio || muted;
			if (a) {
				a.muted = muted;
				if (externalAudio) syncAudio(true);
				else a.pause();
			}
		}, [externalAudio, muted, syncAudio]);

		useEffect(() => {
			if (!externalAudio) return;
			const timer = setInterval(() => syncAudio(), 1000);
			return () => clearInterval(timer);
		}, [externalAudio, syncAudio]);

		useEffect(() => {
			const onChange = () => setFullscreen(document.fullscreenElement === wrapRef.current);
			document.addEventListener("fullscreenchange", onChange);
			return () => document.removeEventListener("fullscreenchange", onChange);
		}, []);

		// HLS: Safari plays it natively; other browsers through hls.js, loaded only when needed.
		// hls.js waits for Play before it fetches any video: Stream bills what it delivers.
		useEffect(() => {
			const v = videoRef.current;
			if (!v || !hlsUrl || source !== "hls") return;
			let done = false;
			let hls: { destroy: () => void; startLoad: (at?: number) => void } | null = null;
			const begin = () => {
				if (!hls) return;
				// The saved place, or wherever the learner jumped to before pressing Play (0 too).
				const at = startPosition();
				started.current = true;
				hls.startLoad(at > 0 ? at : -1);
			};
			const fallBack = () => {
				if (done) return;
				done = true;
				// Read the place first: destroy() resets the video. Before playback started, the
				// saved place still applies.
				resumeAt.current = {
					time: started.current && v.currentTime > 0 ? v.currentTime : startPosition(),
					play: wantsPlay.current,
				};
				v.removeEventListener("play", begin);
				hls?.destroy();
				hls = null;
				setSource("mp4");
			};
			if (v.canPlayType("application/vnd.apple.mpegurl")) {
				v.src = hlsUrl;
				v.addEventListener("error", fallBack, { once: true });
			} else {
				(loadHls ? loadHls() : Promise.reject(new Error("hls.js is browser-only")))
					.then(({ default: Hls }) => {
						if (done) return;
						if (!Hls.isSupported()) return fallBack();
						const player = new Hls({
							capLevelToPlayerSize: true,
							autoStartLoad: false,
						});
						player.on(Hls.Events.ERROR, (_event, data) => {
							if (data.fatal) fallBack();
						});
						player.loadSource(hlsUrl);
						player.attachMedia(v);
						hls = player;
						// Pressed Play while hls.js was still loading.
						if (!v.paused) begin();
						else v.addEventListener("play", begin, { once: true });
					})
					.catch(fallBack);
			}
			return () => {
				done = true;
				v.removeEventListener("error", fallBack);
				v.removeEventListener("play", begin);
				hls?.destroy();
			};
		}, [hlsUrl, source, startPosition]);

		function toggle() {
			const v = videoRef.current;
			if (!v) return;
			if (holdForAudio.current) {
				// The video is held for its audio but shows as playing: this is a pause.
				holdForAudio.current = false;
				wantsPlay.current = false;
				setPlaying(false);
				props.onPlayState?.(false);
				audioRef.current?.pause();
				return;
			}
			if (v.paused) void v.play().catch(() => {});
			else v.pause();
		}

		/** Space or K plays and pauses, the arrows skip 5 seconds, M mutes. True if handled. */
		function shortcut(key: string): boolean {
			const v = videoRef.current;
			if (!v) return false;
			if (key === " " || key === "k" || key === "K") toggle();
			else if (key === "ArrowRight") skip(5);
			else if (key === "ArrowLeft") skip(-5);
			else if (key === "m" || key === "M") setMuted((m) => !m);
			else return false;
			return true;
		}

		function onKey(e: React.KeyboardEvent) {
			if (e.metaKey || e.ctrlKey || e.altKey) return;
			// Space on one of the player's buttons presses that button.
			const target = e.target as HTMLElement;
			if (
				e.key === " " &&
				target !== e.currentTarget &&
				target.closest("button, a, input, select, textarea")
			)
				return;
			// The seek bar handles its own arrows.
			if (e.key.startsWith("Arrow") && target.closest("[role=slider]")) return;
			if (shortcut(e.key)) e.preventDefault();
		}

		// With nothing else focused, the shortcuts work anywhere on the page.
		const shortcutRef = useRef(shortcut);
		shortcutRef.current = shortcut;
		useEffect(() => {
			const onDocKey = (e: KeyboardEvent) => {
				if (e.target !== document.body || e.metaKey || e.ctrlKey || e.altKey) return;
				if (e.defaultPrevented) return;
				if (shortcutRef.current(e.key)) e.preventDefault();
			};
			document.addEventListener("keydown", onDocKey);
			return () => document.removeEventListener("keydown", onDocKey);
		}, []);

		const cue = cues.find((c) => time >= c.start && time <= c.end);
		const capDir = captions ? (languages[captions]?.dir ?? "ltr") : "ltr";
		const total = duration || props.durationSec || 0;
		const segments = chapters.length
			? chapters.map((ch, i) => ({
					start: ch.startSec,
					end: chapters[i + 1]?.startSec ?? total,
				}))
			: [{ start: 0, end: total }];

		function timeFromEvent(e: React.PointerEvent<HTMLDivElement>) {
			const rect = e.currentTarget.getBoundingClientRect();
			const x = Math.min(Math.max(0, e.clientX - rect.left), rect.width);
			return { x, t: total ? (x / rect.width) * total : 0 };
		}

		const hoverChapter = hover ? chapterAt(chapters, hover.t) : null;
		const frame =
			hover && storyFrames && total
				? Math.min(storyFrames - 1, Math.floor((hover.t / total) * storyFrames))
				: 0;

		return (
			// biome-ignore lint/a11y/noStaticElementInteractions: keyboard shortcuts for the player
			<div
				ref={wrapRef}
				dir="ltr"
				tabIndex={-1}
				onKeyDown={onKey}
				className={cn(
					"group/player relative overflow-hidden rounded-xl bg-zinc-950 outline-none",
					fullscreen && "rounded-none",
				)}
			>
				{/* biome-ignore lint/a11y/useMediaCaption: captions are drawn over the video from the VTT files */}
				<video
					ref={videoRef}
					src={source === "mp4" ? videoSrc : undefined}
					poster={posterUrl ?? undefined}
					preload="metadata"
					playsInline
					onClick={toggle}
					onLoadedMetadata={(e) => {
						applyStart(e.currentTarget);
						// Switched from HLS to the MP4: same place, same state.
						const resume = resumeAt.current;
						if (resume) {
							resumeAt.current = null;
							e.currentTarget.currentTime = resume.time;
							if (resume.play) void e.currentTarget.play().catch(() => {});
						}
					}}
					onTimeUpdate={(e) => {
						const t = e.currentTarget.currentTime;
						setTime(t);
						props.onTime?.(t);
					}}
					onPlay={() => {
						wantsPlay.current = true;
						setPlaying(true);
						props.onPlayState?.(true);
						syncAudio();
					}}
					onPause={() => {
						// Waiting for the audio to buffer isn't a pause the learner chose.
						if (holdForAudio.current) return;
						wantsPlay.current = false;
						setPlaying(false);
						props.onPlayState?.(false);
						audioRef.current?.pause();
					}}
					onSeeked={() => syncAudio(true)}
					onRateChange={() => syncAudio()}
					onWaiting={() => audioRef.current?.pause()}
					onPlaying={() => syncAudio()}
					onEnded={() => {
						audioRef.current?.pause();
						props.onEnded?.();
					}}
					className="aspect-video w-full bg-black"
				/>
				{externalAudio ? (
					// biome-ignore lint/a11y/useMediaCaption: this is the language's audio track for the video
					<audio
						ref={audioRef}
						src={audioUrls[audio]}
						preload="auto"
						onWaiting={() => {
							// The audio is buffering: hold the video, then carry on together.
							const v = videoRef.current;
							if (v && !v.paused) {
								holdForAudio.current = true;
								v.pause();
							}
						}}
						onCanPlay={() => {
							if (holdForAudio.current) {
								holdForAudio.current = false;
								void videoRef.current?.play().catch(() => {});
							}
						}}
					/>
				) : null}

				{cue ? (
					<div className="pointer-events-none absolute inset-x-0 bottom-16 flex justify-center px-6">
						<span
							dir={capDir}
							lang={captions ?? undefined}
							className="max-w-[85%] rounded-md bg-black/75 px-3 py-1.5 text-center text-[15px] leading-snug text-white sm:text-lg"
						>
							{cue.text}
						</span>
					</div>
				) : null}

				{!playing && time < 0.5 ? (
					<button
						type="button"
						onClick={() => {
							toggle();
							// This button goes away once playing: keep focus on the player.
							wrapRef.current?.focus({ preventScroll: true });
						}}
						aria-label={labels.play}
						className="absolute inset-0 m-auto flex size-14 items-center justify-center rounded-full bg-white text-zinc-950 shadow-lg"
					>
						<Play className="ms-0.5 size-6" aria-hidden="true" />
					</button>
				) : null}

				<div
					className={cn(
						"absolute inset-x-0 bottom-0 flex flex-col gap-2 bg-gradient-to-t from-black/80 to-transparent px-4 pb-3 pt-8 transition-opacity",
						playing
							? "opacity-0 focus-within:opacity-100 group-hover/player:opacity-100"
							: "opacity-100",
					)}
				>
					<div
						role="slider"
						tabIndex={0}
						aria-label={labels.seek}
						aria-valuemin={0}
						aria-valuemax={Math.round(total)}
						aria-valuenow={Math.round(time)}
						aria-valuetext={formatTime(time)}
						onPointerMove={(e) => setHover(timeFromEvent(e))}
						onPointerLeave={() => setHover(null)}
						onPointerDown={(e) => {
							jump(timeFromEvent(e).t);
						}}
						onKeyDown={(e) => {
							if (e.key === "ArrowRight" || e.key === "ArrowLeft")
								e.stopPropagation();
							if (e.key === "ArrowRight") skip(5);
							if (e.key === "ArrowLeft") skip(-5);
						}}
						className="relative flex h-4 cursor-pointer items-center gap-[3px]"
					>
						{segments.map((s) => {
							const width = total ? ((s.end - s.start) / total) * 100 : 100;
							const fill =
								time <= s.start
									? 0
									: time >= s.end
										? 100
										: ((time - s.start) / Math.max(0.001, s.end - s.start)) *
											100;
							return (
								<span
									key={s.start}
									className="relative h-1 overflow-hidden rounded-full bg-white/30"
									style={{ width: `${width}%` }}
								>
									<span
										className="absolute inset-y-0 start-0 bg-white"
										style={{ width: `${fill}%` }}
									/>
								</span>
							);
						})}
						{hover ? (
							<span
								className="pointer-events-none absolute bottom-6 flex -translate-x-1/2 flex-col items-center gap-1"
								style={{ left: hover.x }}
							>
								{storyboardUrl && storyFrames ? (
									<span
										className="block h-[72px] w-32 rounded-md border border-white/40 bg-no-repeat shadow-lg"
										style={{
											backgroundImage: `url(${storyboardUrl})`,
											backgroundSize: `${storyFrames * 100}% 100%`,
											backgroundPosition: `${storyFrames > 1 ? (frame / (storyFrames - 1)) * 100 : 0}% 0`,
										}}
									/>
								) : null}
								<span className="whitespace-nowrap rounded bg-black/80 px-1.5 py-0.5 text-xs text-white">
									{hoverChapter ? `${hoverChapter.title} · ` : ""}
									{formatTime(hover.t)}
								</span>
							</span>
						) : null}
					</div>
					<div className="flex items-center gap-2 text-white">
						<button
							type="button"
							onClick={toggle}
							aria-label={playing ? labels.pause : labels.play}
							className="rounded p-1 hover:bg-white/10"
						>
							{playing ? (
								<Pause className="size-5" aria-hidden="true" />
							) : (
								<Play className="size-5" aria-hidden="true" />
							)}
						</button>
						<button
							type="button"
							onClick={() => setMuted((m) => !m)}
							aria-label={muted ? labels.unmute : labels.mute}
							className="rounded p-1 hover:bg-white/10"
						>
							{muted ? (
								<VolumeX className="size-5" aria-hidden="true" />
							) : (
								<Volume2 className="size-5" aria-hidden="true" />
							)}
						</button>
						<span className="font-mono text-xs tabular-nums">
							{formatTime(time)} / {formatTime(total)}
						</span>
						<span className="min-w-0 flex-1 truncate text-xs text-white/80">
							{chapterAt(chapters, time)?.title ?? ""}
						</span>

						<DropdownMenu>
							<DropdownMenuTrigger
								aria-label={languages[audio]?.name ?? labels.original}
								disabled={
									!languages[originalLocale] && !Object.keys(audioUrls).length
								}
								className="flex h-7 items-center gap-1 rounded-md bg-white/10 px-2 text-xs font-medium hover:bg-white/20"
							>
								<Volume2 className="size-3.5" aria-hidden="true" />
								<span className="max-sm:hidden">
									{languages[audio]?.name ?? labels.original}
								</span>
								<ChevronDown className="size-3" aria-hidden="true" />
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end" container={wrapRef.current}>
								<DropdownMenuLabel>{labels.audioFor}</DropdownMenuLabel>
								<DropdownMenuRadioGroup
									value={audio}
									onValueChange={props.onAudioChange}
								>
									{[
										...(languages[originalLocale] ? [originalLocale] : []),
										...Object.keys(audioUrls).filter(
											(c) => c !== originalLocale,
										),
									].map((code) => (
										<DropdownMenuRadioItem key={code} value={code} lang={code}>
											<span dir={languages[code]?.dir}>
												{languages[code]?.name ?? code}
											</span>
											{code === originalLocale ? (
												<span className="ms-auto ps-3 text-xs text-muted-foreground">
													{labels.original}
												</span>
											) : null}
										</DropdownMenuRadioItem>
									))}
								</DropdownMenuRadioGroup>
							</DropdownMenuContent>
						</DropdownMenu>

						<DropdownMenu>
							<DropdownMenuTrigger
								aria-label={labels.captions}
								className="flex h-7 items-center gap-1 rounded-md bg-white/10 px-2 text-xs font-medium hover:bg-white/20"
							>
								<Captions className="size-3.5" aria-hidden="true" />
								<span className="max-sm:hidden">
									{captions
										? (languages[captions]?.name ?? captions)
										: labels.off}
								</span>
								<ChevronDown className="size-3" aria-hidden="true" />
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end" container={wrapRef.current}>
								<DropdownMenuLabel>{labels.captions}</DropdownMenuLabel>
								<DropdownMenuRadioGroup
									value={captions ?? "off"}
									onValueChange={(v) =>
										props.onCaptionsChange(v === "off" ? null : v)
									}
								>
									<DropdownMenuRadioItem value="off">
										{labels.off}
									</DropdownMenuRadioItem>
									{Object.keys(captionUrls).map((code) => (
										<DropdownMenuRadioItem key={code} value={code} lang={code}>
											<span dir={languages[code]?.dir}>
												{languages[code]?.name ?? code}
											</span>
										</DropdownMenuRadioItem>
									))}
								</DropdownMenuRadioGroup>
							</DropdownMenuContent>
						</DropdownMenu>

						<button
							type="button"
							aria-label={labels.fullscreen}
							onClick={() => {
								if (document.fullscreenElement) void document.exitFullscreen();
								else void wrapRef.current?.requestFullscreen?.();
							}}
							className="rounded p-1 hover:bg-white/10"
						>
							{fullscreen ? (
								<Minimize className="size-4" aria-hidden="true" />
							) : (
								<Maximize className="size-4" aria-hidden="true" />
							)}
						</button>
					</div>
				</div>
			</div>
		);
	},
);

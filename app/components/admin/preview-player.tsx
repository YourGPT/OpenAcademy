/**
 * The one player of the video's page. The video has no controls of its own: the bar below it and
 * the one in the Captions section are the same, so both always show what is playing.
 */

import { formatClock } from "@server/lib/vtt";
import { Maximize, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatTenths } from "@/lib/caption-lines";
import { cn } from "@/lib/utils";

export interface PreviewPlayer {
	video: RefObject<HTMLVideoElement | null>;
	playing: boolean;
	muted: boolean;
	/** The language's own audio can't be played. */
	failed: boolean;
	/** The video's own length, once the browser knows it. */
	length: number;
	toggle: () => void;
	play: () => void;
	seek: (at: number) => void;
	setMuted: (muted: boolean) => void;
}

/** Whether a signed link has stopped working: its `e` is the second it ends. */
const isOver = (url: string) => {
	const end = Number(new URLSearchParams(url.split("?")[1]).get("e"));
	return end > 0 && end * 1000 < Date.now();
};

/**
 * Signed links change whenever the page reads its data again. Keeping the first one of a file,
 * for as long as it works, keeps the video where it is after every save.
 */
export function useSteadyUrl(url: string | null): string | null {
	const kept = useRef<string | null>(null);
	const old = kept.current;
	if (!old || old.split("?")[0] !== url?.split("?")[0] || isOver(old)) kept.current = url;
	return kept.current;
}

/** Plays the video, with a language's audio in place of its own sound if there is one. */
export function usePreviewPlayer(
	video: RefObject<HTMLVideoElement | null>,
	audioLink: string | null,
): PreviewPlayer {
	const url = useSteadyUrl(audioLink);
	const [playing, setPlaying] = useState(false);
	const [muted, setMuted] = useState(false);
	const [failed, setFailed] = useState(false);
	const [length, setLength] = useState(0);
	const audioRef = useRef<HTMLAudioElement | null>(null);

	useEffect(() => {
		const el = video.current;
		if (!el) return;
		const update = () => {
			setPlaying(!el.paused);
			setLength(Number.isFinite(el.duration) ? el.duration : 0);
		};
		update();
		const events = ["play", "pause", "ended", "durationchange"];
		for (const e of events) el.addEventListener(e, update);
		return () => {
			for (const e of events) el.removeEventListener(e, update);
		};
	}, [video]);

	useEffect(() => {
		const el = video.current;
		setFailed(false);
		if (!el || !url) return;
		const audio = new Audio(url);
		audioRef.current = audio;
		audio.preload = "auto";
		audio.onerror = () => setFailed(true);
		const follow = () => {
			if (Math.abs(audio.currentTime - el.currentTime) > 0.3)
				audio.currentTime = el.currentTime;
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
			audio.onerror = null;
			audio.pause();
			audio.removeAttribute("src");
			audioRef.current = null;
		};
	}, [video, url]);

	// Only one of the two is ever heard.
	useEffect(() => {
		if (video.current) video.current.muted = muted || Boolean(url);
		if (audioRef.current) audioRef.current.muted = muted;
	}, [video, url, muted]);

	const play = useCallback(() => void video.current?.play().catch(() => {}), [video]);
	const toggle = useCallback(() => {
		if (video.current?.paused) play();
		else video.current?.pause();
	}, [video, play]);
	const seek = useCallback(
		(at: number) => {
			if (video.current) video.current.currentTime = Math.max(0, at);
		},
		[video],
	);
	return useMemo(
		() => ({ video, playing, muted, failed, length, toggle, play, seek, setMuted }),
		[video, playing, muted, failed, length, toggle, play, seek],
	);
}

/** Calls back with the video's time whenever it changes: on every frame while it plays. */
export function useVideoTime(player: PreviewPlayer, onTime: (at: number) => void) {
	const latest = useRef(onTime);
	latest.current = onTime;
	const { video } = player;
	useEffect(() => {
		const el = video.current;
		if (!el) return;
		let frame = 0;
		const tell = () => latest.current(el.currentTime);
		const loop = () => {
			tell();
			frame = el.paused ? 0 : requestAnimationFrame(loop);
		};
		const begin = () => {
			cancelAnimationFrame(frame);
			loop();
		};
		// It may be playing already: the Captions section is drawn again for each language.
		begin();
		const events = ["play", "pause", "seeking", "seeked", "loadedmetadata"];
		for (const e of events) el.addEventListener(e, begin);
		return () => {
			cancelAnimationFrame(frame);
			for (const e of events) el.removeEventListener(e, begin);
		};
	}, [video]);
}

const button =
	"flex size-8 shrink-0 items-center justify-center rounded-md text-zinc-700 hover:bg-zinc-100";

/** Play, the time, a bar to move through the video, and sound on or off. */
export function PlayerBar(props: {
	player: PreviewPlayer;
	durationSec: number;
	/** What to show on the whole screen, if anything. */
	fullscreen?: RefObject<HTMLElement | null>;
	className?: string;
}) {
	const { player, durationSec, fullscreen } = props;
	const [now, setNow] = useState(0);
	useVideoTime(player, (at) => setNow(Math.round(at * 10) / 10));
	const time = `${formatTenths(now)} of ${formatTenths(durationSec)}`;
	return (
		<div dir="ltr" className={cn("flex items-center gap-1.5", props.className)}>
			<button
				type="button"
				aria-label={player.playing ? "Pause" : "Play"}
				onClick={player.toggle}
				className={button}
			>
				{player.playing ? (
					<Pause className="size-4 fill-current" aria-hidden="true" />
				) : (
					<Play className="size-4 fill-current" aria-hidden="true" />
				)}
			</button>
			<span aria-hidden="true" className="shrink-0 font-mono text-xs tabular-nums">
				{formatTenths(now)}
				<span className="text-zinc-500"> / {formatClock(durationSec)}</span>
			</span>
			<input
				type="range"
				aria-label="Time in the video"
				aria-valuetext={time}
				min={0}
				max={durationSec || 1}
				step={0.1}
				value={Math.min(now, durationSec || 1)}
				onChange={(e) => player.seek(Number(e.target.value))}
				className="h-8 min-w-0 flex-1 cursor-pointer accent-zinc-900"
			/>
			<button
				type="button"
				aria-label={player.muted ? "Sound on" : "Sound off"}
				onClick={() => player.setMuted(!player.muted)}
				className={button}
			>
				{player.muted ? (
					<VolumeX className="size-4" aria-hidden="true" />
				) : (
					<Volume2 className="size-4" aria-hidden="true" />
				)}
			</button>
			{fullscreen ? (
				<button
					type="button"
					aria-label="Full screen"
					onClick={() => {
						if (document.fullscreenElement) void document.exitFullscreen();
						else void fullscreen.current?.requestFullscreen?.().catch(() => {});
					}}
					className={button}
				>
					<Maximize className="size-4" aria-hidden="true" />
				</button>
			) : null}
		</div>
	);
}

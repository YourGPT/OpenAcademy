/**
 * The caption lines along the video's time. Click to go to a moment, drag a line to move it, and
 * drag its ends to make it longer or shorter. Only what's in view is drawn, for long videos.
 */
import { formatClock } from "@server/lib/vtt";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type PreviewPlayer, useVideoTime } from "@/components/admin/preview-player";
import { formatTenths, type Line, moveLine, resizeLine } from "@/lib/caption-lines";
import { cn } from "@/lib/utils";

/** Pixels for each second. */
const SCALE = 60;

export function CaptionTimeline(props: {
	lines: Line[];
	dir: "ltr" | "rtl";
	durationSec: number;
	player: PreviewPlayer;
	selected: number | null;
	onSelect: (key: number) => void;
	onChange: (change: (lines: Line[]) => Line[]) => void;
}) {
	const { lines, durationSec, player, selected, onSelect, onChange } = props;
	const box = useRef<HTMLDivElement>(null);
	const head = useRef<HTMLDivElement>(null);
	const [view, setView] = useState({ from: 0, to: 20 });
	const drag = useRef<{
		line: Line;
		edge: "move" | "start" | "end";
		x: number;
		lines: Line[];
	} | null>(null);
	/** The mouse moved a line, so the click that ends it doesn't go anywhere. */
	const moved = useRef(false);

	const look = useCallback(() => {
		const el = box.current;
		if (!el) return;
		// In steps, so scrolling draws again only now and then.
		const from = Math.floor(el.scrollLeft / SCALE / 4) * 4 - 4;
		const to = from + Math.ceil(el.clientWidth / SCALE) + 12;
		setView((v) => (v.from === from && v.to === to ? v : { from, to }));
	}, []);
	useEffect(() => {
		const el = box.current;
		if (!el) return;
		const size = new ResizeObserver(look);
		size.observe(el);
		return () => size.disconnect();
	}, [look]);

	/** Scrolls to a stretch of time, if it isn't in view. */
	const reveal = useCallback((from: number, to = from) => {
		const el = box.current;
		if (!el) return;
		const [left, right] = [el.scrollLeft, el.scrollLeft + el.clientWidth];
		if (from * SCALE < left || Math.min(to, from + 3) * SCALE > right - 24)
			el.scrollLeft = from * SCALE - el.clientWidth * 0.25;
	}, []);
	useVideoTime(player, (at) => {
		if (head.current) head.current.style.transform = `translateX(${at * SCALE}px)`;
		if (!drag.current) reveal(at);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: when another line is chosen, not when it moves
	useEffect(() => {
		const line = lines.find((l) => l.key === selected);
		if (line) reveal(line.start, line.end);
	}, [selected]);

	const shown = useMemo(
		() => lines.filter((l) => l.end >= view.from && l.start <= view.to),
		[lines, view],
	);
	const seconds: number[] = [];
	for (let s = Math.max(0, view.from); s <= Math.min(durationSec, view.to); s++) seconds.push(s);

	function onMove(e: React.PointerEvent) {
		const d = drag.current;
		if (!d) return;
		const by = e.clientX - d.x;
		if (!moved.current && Math.abs(by) < 3) return;
		if (!moved.current) player.video.current?.pause();
		moved.current = true;
		const sec = by / SCALE;
		onChange(() =>
			d.edge === "move"
				? moveLine(d.lines, d.line.key, d.line.start + sec, durationSec)
				: resizeLine(d.lines, d.line.key, d.edge, d.line[d.edge] + sec, durationSec),
		);
	}

	return (
		<div
			ref={box}
			dir="ltr"
			onScroll={look}
			className="relative overflow-x-auto overscroll-x-contain rounded-lg border bg-zinc-50"
		>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: the bar above does this from the keyboard */}
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: the bar above does this from the keyboard */}
			<div
				data-testid="timeline"
				className="relative h-[76px] min-w-full cursor-pointer select-none"
				style={{ width: durationSec * SCALE }}
				onPointerDownCapture={() => {
					moved.current = false;
				}}
				onClick={(e) => {
					if (moved.current) return;
					const { left } = e.currentTarget.getBoundingClientRect();
					player.seek((e.clientX - left) / SCALE);
				}}
			>
				{seconds.map((s) => (
					<span
						key={s}
						aria-hidden="true"
						className="absolute top-0 h-2 border-s border-zinc-300 ps-1 pt-1 font-mono text-[10px] leading-none text-zinc-500"
						style={{ left: s * SCALE }}
					>
						{s % 2 ? "" : formatClock(s)}
					</span>
				))}
				{shown.map((l) => (
					<button
						key={l.key}
						type="button"
						aria-label={`${l.text || "Empty line"}, ${formatTenths(l.start)} to ${formatTenths(l.end)}`}
						aria-pressed={l.key === selected}
						title="Drag to move it, or drag its ends. The arrow keys move it too."
						className={cn(
							"group absolute top-6 flex h-10 touch-none cursor-grab items-center overflow-hidden rounded-md border bg-white text-start text-xs active:cursor-grabbing",
							l.key === selected
								? "z-10 border-zinc-900 ring-1 ring-zinc-900"
								: "border-zinc-300 hover:border-zinc-500",
							!l.text.trim() && "border-dashed bg-amber-50",
						)}
						style={{ left: l.start * SCALE, width: (l.end - l.start) * SCALE }}
						onPointerDown={(e) => {
							if (e.button !== 0) return;
							const { edge } = (e.target as HTMLElement).dataset;
							drag.current = {
								line: l,
								edge: edge === "start" || edge === "end" ? edge : "move",
								x: e.clientX,
								lines,
							};
							e.currentTarget.setPointerCapture(e.pointerId);
						}}
						onPointerMove={onMove}
						onPointerUp={() => {
							drag.current = null;
							onSelect(l.key);
						}}
						onPointerCancel={() => {
							drag.current = null;
						}}
						onClick={(e) => {
							e.stopPropagation();
							onSelect(l.key);
							// A click from the keyboard counts none, and no mouse moved for it.
							if (!moved.current || e.detail === 0) player.seek(l.start);
						}}
						onKeyDown={(e) => {
							const way = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
							if (!way) return;
							e.preventDefault();
							onSelect(l.key);
							const by = way * (e.shiftKey ? 1 : 0.1);
							onChange((all) => moveLine(all, l.key, l.start + by, durationSec));
						}}
					>
						<span
							data-edge="start"
							className="absolute inset-y-0 start-0 w-2 cursor-ew-resize group-hover:bg-zinc-300"
						/>
						<span
							dir={props.dir}
							className="pointer-events-none w-full truncate px-2.5"
						>
							{l.text || "…"}
						</span>
						<span
							data-edge="end"
							className="absolute inset-y-0 end-0 w-2 cursor-ew-resize group-hover:bg-zinc-300"
						/>
					</button>
				))}
				<div
					ref={head}
					aria-hidden="true"
					className="pointer-events-none absolute inset-y-0 left-0 z-20 w-0.5 bg-red-600"
				/>
			</div>
		</div>
	);
}

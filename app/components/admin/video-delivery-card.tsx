import type { StreamSummary } from "@server/services/video-delivery";
import { CircleCheck, CircleX, CloudUpload, Loader2, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useRevalidator } from "react-router";
import { toast } from "sonner";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";

export interface VideoDeliveryData {
	delivery: "r2" | "stream";
	hasToken: boolean;
	stream: {
		accountId: string | null;
		checkedAt: number | null;
		ok: boolean;
		error: string | null;
		customerHost: string | null;
	};
	summary: StreamSummary;
}

const OPTIONS = [
	{
		id: "r2",
		title: "R2",
		badge: "Default",
		body: "Plays the uploaded MP4 from your R2 bucket, through the Worker. One quality, and no cost beyond R2 storage.",
	},
	{
		id: "stream",
		title: "Cloudflare Stream",
		badge: null,
		body: "Adaptive streaming (HLS): the quality follows each learner's connection. Each published video is copied to Stream, billed per minute stored and delivered.",
	},
] as const;

const when = (ms: number) =>
	`${new Date(ms).toLocaleString("en", {
		timeZone: "UTC",
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	})} UTC`;

/** Settings › System: where lessons play from. R2 keeps every video either way. */
export function VideoDeliveryCard({ d }: { d: VideoDeliveryData }) {
	const revalidator = useRevalidator();
	const [busy, setBusy] = useState<"check" | "switch" | "send" | null>(null);
	const s = d.summary;
	const canStream = d.hasToken && d.stream.ok;

	async function check() {
		setBusy("check");
		try {
			const res = await api<{ ok: boolean; error: string | null }>(
				"/admin/system/stream/check",
				{
					body: {},
				},
			);
			if (res.ok) toast.success("Stream works with this token.");
			else toast.error(res.error ?? "Stream didn't accept the token.");
			await revalidator.revalidate();
		} catch {
			toast.error("Couldn't check Stream. Try again.");
		} finally {
			setBusy(null);
		}
	}

	async function choose(delivery: "r2" | "stream") {
		if (delivery === d.delivery) return;
		setBusy("switch");
		try {
			await api("/admin/system/video-delivery", { method: "PUT", body: { delivery } });
			toast.success(
				delivery === "stream"
					? "Lessons play from Stream once their videos are copied there."
					: "Lessons play from R2.",
			);
			await revalidator.revalidate();
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "no_stream_token"
					? "Add STREAM_API_TOKEN first."
					: error instanceof ApiError && error.code === "check_stream_first"
						? "Check Stream first."
						: "Couldn't change it.",
			);
		} finally {
			setBusy(null);
		}
	}

	async function sendExisting() {
		setBusy("send");
		try {
			const res = await api<{ queued: number }>("/admin/system/stream/send-existing", {
				body: {},
			});
			toast.success(
				res.queued
					? `Copying ${res.queued} video${res.queued === 1 ? "" : "s"} to Stream.`
					: "Every published video is already on Stream.",
			);
			await revalidator.revalidate();
		} catch {
			toast.error("Couldn't queue the copies.");
		} finally {
			setBusy(null);
		}
	}

	return (
		<section
			aria-labelledby="video-delivery"
			className="flex flex-col gap-3 rounded-xl border p-5"
		>
			<div className="flex flex-col gap-1">
				<h2 id="video-delivery" className="m-0 text-base font-semibold">
					Video delivery
				</h2>
				<p className="m-0 text-[13px] leading-[1.55] text-muted-foreground">
					Where lessons play from. R2 keeps every uploaded video either way, with its
					audio tracks, captions and chapter images.
				</p>
			</div>
			<div
				role="radiogroup"
				aria-label="Video delivery"
				className="grid gap-2 sm:grid-cols-2"
			>
				{OPTIONS.map((o) => {
					const selected = d.delivery === o.id;
					const disabled = busy !== null || (o.id === "stream" && !canStream);
					return (
						// biome-ignore lint/a11y/useSemanticElements: radio cards, like Settings › General
						<button
							key={o.id}
							type="button"
							role="radio"
							aria-checked={selected}
							disabled={disabled && !selected}
							onClick={() => choose(o.id)}
							className={cn(
								"flex items-start gap-3 rounded-[10px] border px-3.5 py-3 text-start disabled:cursor-not-allowed disabled:opacity-60",
								selected
									? "border-zinc-900 bg-zinc-50"
									: "border-zinc-200 bg-white",
							)}
						>
							<span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border">
								<span
									className={cn(
										"size-2 rounded-full",
										selected ? "bg-zinc-900" : "bg-transparent",
									)}
								/>
							</span>
							<span className="flex flex-col gap-0.5">
								<span className="flex items-center gap-2 font-medium">
									{o.title}
									{o.badge ? (
										<span className="rounded-md border px-1.5 text-[11px] font-medium text-muted-foreground">
											{o.badge}
										</span>
									) : null}
								</span>
								<span className="text-[13px] leading-normal text-muted-foreground">
									{o.body}
								</span>
							</span>
						</button>
					);
				})}
			</div>

			{!d.hasToken ? (
				<p className="m-0 text-[13px] leading-[1.55] text-zinc-600">
					To use Stream, create a Cloudflare API token with <b>Stream: Edit</b> and add it
					to your Worker as the secret <code className="font-mono">STREAM_API_TOKEN</code>
					. Then come back and choose Check Stream.
				</p>
			) : (
				<div className="flex flex-col gap-2">
					<span
						className={cn(
							"flex items-center gap-1.5 text-[13px] font-medium",
							d.stream.ok
								? "text-success"
								: d.stream.error
									? "text-red-700"
									: "text-muted-foreground",
						)}
					>
						{d.stream.ok ? (
							<CircleCheck className="size-3.5" aria-hidden="true" />
						) : d.stream.error ? (
							<CircleX className="size-3.5" aria-hidden="true" />
						) : null}
						{d.stream.ok
							? "Stream is ready"
							: d.stream.error
								? `Stream didn't work: ${d.stream.error}`
								: "Token set. Check Stream before you choose it."}
						{d.stream.checkedAt ? (
							<span className="font-normal text-muted-foreground">
								· checked {when(d.stream.checkedAt)}
							</span>
						) : null}
					</span>
					<button
						type="button"
						onClick={check}
						disabled={busy !== null}
						className="flex h-8 items-center gap-1.5 self-start rounded-lg border bg-white px-3 text-[13px] font-medium hover:bg-zinc-50 disabled:opacity-50"
					>
						{busy === "check" ? (
							<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
						) : (
							<RefreshCw className="size-3.5" aria-hidden="true" />
						)}
						Check Stream
					</button>
				</div>
			)}

			{d.delivery === "stream" ? (
				<div className="flex flex-col gap-2 border-t pt-3 text-[13px]">
					<span>
						{s.ready} of {s.published} published video{s.published === 1 ? "" : "s"}{" "}
						play from Stream
						{s.copying ? ` · ${s.copying} copying` : ""}
						{s.failed.length ? ` · ${s.failed.length} failed` : ""}
						{s.waiting ? ` · ${s.waiting} not sent yet` : ""}. The rest play from R2.
					</span>
					{s.failed.length ? (
						<ul className="m-0 flex list-none flex-col gap-1 p-0 text-red-700">
							{s.failed.slice(0, 5).map((f) => (
								<li key={f.id}>
									<span className="font-mono">{f.slug}</span>:{" "}
									{f.error ?? "failed"}
								</li>
							))}
						</ul>
					) : null}
					<button
						type="button"
						onClick={sendExisting}
						disabled={busy !== null || s.waiting + s.failed.length === 0}
						className="flex h-8 items-center gap-1.5 self-start rounded-lg border bg-white px-3 text-[13px] font-medium hover:bg-zinc-50 disabled:opacity-50"
					>
						{busy === "send" ? (
							<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
						) : (
							<CloudUpload className="size-3.5" aria-hidden="true" />
						)}
						Send existing videos to Stream
					</button>
					<span className="text-xs leading-normal text-muted-foreground">
						New videos are copied when they're published. Stream fetches each one from
						this academy's address, so it has to be reachable from the internet. Going
						back to R2 keeps the copies on Stream, and their storage cost, until you
						delete them in the Stream dashboard.
					</span>
				</div>
			) : null}
		</section>
	);
}

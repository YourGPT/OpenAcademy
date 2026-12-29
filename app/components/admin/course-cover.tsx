/** A course's own cover: its picture, and what to do with it. Each change is saved when it's made. */
import { ImageIcon, Loader2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { useRevalidator } from "react-router";
import { toast } from "sonner";
import { buttonClass } from "@/components/admin/bits";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { pictureOf } from "@/lib/video-file.client";

/** Wide enough for the course page and for shared links. */
const COVER_WIDTH = 1280;

const UNREADABLE = "This image can't be used. Try a WebP, PNG or JPG.";
const ERRORS: Record<string, string> = {
	unsupported_type: UNREADABLE,
	file_too_large: "This image is too large. Try a smaller one.",
	not_your_course: "You no longer have permission to edit this course.",
	not_found: "This course was deleted.",
};

export function CourseCover(props: {
	courseId: string;
	url: string | null;
	/** What cards show without a cover: the first video's. */
	fallbackUrl: string | null;
}) {
	const { url, fallbackUrl } = props;
	const revalidator = useRevalidator();
	const input = useRef<HTMLInputElement>(null);
	const [busy, setBusy] = useState(false);
	const shown = url ?? fallbackUrl;

	async function save(done: string, body?: FormData) {
		try {
			await api(`/admin/courses/${props.courseId}/cover`, {
				method: body ? "PUT" : "DELETE",
				body,
			});
			await revalidator.revalidate();
			toast.success(done);
		} catch (error) {
			const code = error instanceof ApiError ? error.code : "";
			toast.error(ERRORS[code] ?? "Couldn't save the cover. Try again.");
		}
	}

	async function add(file: File) {
		setBusy(true);
		// Made smaller here, so a photo straight from a camera works too.
		const picture = await pictureOf(file, COVER_WIDTH);
		if (picture) {
			const body = new FormData();
			body.set("file", new File([picture], "cover", { type: picture.type }));
			await save(url ? "Cover replaced" : "Cover added", body);
		} else toast.error(UNREADABLE);
		setBusy(false);
	}

	async function remove() {
		if (!confirm("Remove the cover? Learners stop seeing it straight away.")) return;
		setBusy(true);
		await save("Cover removed");
		setBusy(false);
	}

	return (
		<section aria-labelledby="cover-h" className="flex flex-col gap-3 rounded-xl border p-5">
			<h2 id="cover-h" className="m-0 text-base font-semibold">
				Cover
			</h2>
			<div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-lg border bg-zinc-100 text-zinc-500">
				{shown ? (
					<img
						src={shown}
						alt={url ? "The course's cover" : "The first video's cover"}
						className={cn("size-full object-cover", busy && "opacity-40")}
					/>
				) : busy ? null : (
					<ImageIcon className="size-6" aria-hidden="true" />
				)}
				{busy ? (
					<Loader2 className="absolute size-5 animate-spin" aria-hidden="true" />
				) : null}
			</div>
			<p className="m-0 text-[13px] text-muted-foreground">
				{url
					? "On the course's card and page, and in shared links."
					: fallbackUrl
						? "This is the first video's cover. The course's card shows it until you add one here."
						: "The course's card has no picture until you add one."}{" "}
				WebP, PNG or JPG. 16:9 works best, such as 1280 × 720.
			</p>
			<div className="flex flex-wrap gap-2">
				<button
					type="button"
					className={cn(buttonClass.outline, "h-8 text-[13px]")}
					disabled={busy}
					onClick={() => input.current?.click()}
				>
					<Upload className="size-3.5" aria-hidden="true" />
					{url ? "Replace cover" : "Upload cover"}
				</button>
				{url ? (
					<button
						type="button"
						className={cn(buttonClass.ghost, "h-8 text-[13px] text-red-700")}
						disabled={busy}
						onClick={() => void remove()}
					>
						Remove
					</button>
				) : null}
			</div>
			<input
				ref={input}
				type="file"
				accept="image/webp,image/png,image/jpeg"
				aria-label="Cover image"
				className="hidden"
				onChange={(e) => {
					const file = e.target.files?.[0];
					if (file) void add(file);
					e.target.value = "";
				}}
			/>
		</section>
	);
}

import { Link, useRevalidator } from "react-router";
import { toast } from "sonner";
import { buttonClass } from "@/components/admin/bits";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

/** Videos that arrived but were never saved as a lesson, on their course's page. */
export function UnpublishedUploads({
	uploads,
	days,
}: {
	uploads: { id: string; name: string; replaces: string | null; uploaded: string }[];
	/** Without changes for this long, they're deleted. */
	days: number;
}) {
	const revalidator = useRevalidator();
	async function remove(id: string, name: string) {
		if (!confirm(`Delete the upload “${name}” and its files?`)) return;
		try {
			await api(`/admin/uploads/${id}`, { method: "DELETE" });
			toast.success("Upload deleted");
		} catch {
			toast.error("Couldn't delete the upload.");
		}
		await revalidator.revalidate();
	}
	if (!uploads.length) return null;
	return (
		<section
			aria-labelledby="unpublished-uploads"
			className="overflow-hidden rounded-xl border border-warning-line"
		>
			<div className="flex flex-col gap-1 bg-warning-soft px-5 py-4">
				<h2 id="unpublished-uploads" className="m-0 text-base font-semibold">
					Not published yet
				</h2>
				<span className="text-[13px] text-warning-ink">
					Uploaded, but not saved as a video of this course. An upload is deleted after{" "}
					{days} days without changes.
				</span>
			</div>
			<ul className="m-0 list-none p-0">
				{uploads.map((u) => (
					<li
						key={u.id}
						className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t px-5 py-3"
					>
						<span className="flex min-w-0 flex-[1_1_220px] flex-col">
							<span className="truncate text-sm font-medium">{u.name}</span>
							<span className="truncate text-xs text-muted-foreground">
								{[u.uploaded, u.replaces && `Replaces “${u.replaces}”`]
									.filter(Boolean)
									.join(" · ")}
							</span>
						</span>
						<span className="flex items-center gap-2">
							<Link
								to={`/admin/uploads/${u.id}`}
								aria-label={`Continue with ${u.name}`}
								className={cn(buttonClass.outline, "h-8 text-[13px]")}
							>
								Continue
							</Link>
							<button
								type="button"
								aria-label={`Delete the upload ${u.name}`}
								onClick={() => remove(u.id, u.name)}
								className={cn(buttonClass.ghost, "h-8 text-[13px] text-red-700")}
							>
								Delete
							</button>
						</span>
					</li>
				))}
			</ul>
		</section>
	);
}

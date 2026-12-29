import { useEffect, useState } from "react";
import { useRevalidator } from "react-router";
import { toast } from "sonner";
import { buttonClass } from "@/components/admin/bits";
import { Input } from "@/components/ui/input";
import { ApiError, api } from "@/lib/api";

/** The course page's address, on the course's Details tab. */
export function CourseAddress({ courseId, slug }: { courseId: string; slug: string }) {
	const revalidator = useRevalidator();
	const [value, setValue] = useState(slug);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	useEffect(() => setValue(slug), [slug]);

	async function save(e: React.FormEvent) {
		e.preventDefault();
		setSaving(true);
		setError("");
		try {
			const saved = await api<{ slug: string }>(`/admin/courses/${courseId}`, {
				method: "PATCH",
				body: { slug: value },
			});
			setValue(saved.slug);
			toast.success(`The course is at /courses/${saved.slug}`);
			await revalidator.revalidate();
		} catch (e) {
			setError(
				e instanceof ApiError && e.code === "address_required"
					? "Use letters a to z or numbers."
					: "Couldn't save the address. Try again.",
			);
		}
		setSaving(false);
	}

	return (
		<form onSubmit={save} className="flex max-w-2xl flex-col gap-1.5 border-t pt-6">
			<label htmlFor="course-address" className="font-medium">
				Address
			</label>
			<div className="flex flex-wrap items-center gap-2">
				<span className="text-muted-foreground">/courses/</span>
				<Input
					id="course-address"
					value={value}
					maxLength={60}
					autoCapitalize="none"
					spellCheck={false}
					dir="ltr"
					className="w-auto min-w-0 flex-[1_1_200px]"
					aria-invalid={error ? true : undefined}
					aria-describedby="course-address-help"
					onChange={(e) => {
						setValue(e.target.value);
						setError("");
					}}
				/>
				<button
					type="submit"
					className={buttonClass.outline}
					disabled={saving || value.trim() === slug}
				>
					Save address
				</button>
			</div>
			<span
				id="course-address-help"
				role={error ? "alert" : undefined}
				className={error ? "text-[13px] text-red-700" : "text-xs text-muted-foreground"}
			>
				{error ||
					"Letters a to z, numbers and dashes. Links to the old address keep working."}
			</span>
		</form>
	);
}

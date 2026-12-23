import { GraduationCap } from "lucide-react";
import { cn } from "@/lib/utils";

/** The academy's mark: the uploaded logo, or a graduation cap on a dark tile. */
export function BrandMark({
	logoUrl,
	size = 30,
	inverted = false,
	className,
}: {
	logoUrl?: string | null;
	size?: number;
	inverted?: boolean;
	className?: string;
}) {
	if (logoUrl) {
		return (
			<img
				src={logoUrl}
				alt=""
				width={size}
				height={size}
				className={cn("shrink-0 rounded-lg object-contain", className)}
				style={{ width: size, height: size }}
			/>
		);
	}
	return (
		<span
			aria-hidden="true"
			className={cn(
				"flex shrink-0 items-center justify-center rounded-lg",
				inverted ? "bg-zinc-50 text-zinc-950" : "bg-zinc-900 text-white",
				className,
			)}
			style={{ width: size, height: size }}
		>
			<GraduationCap style={{ width: size * 0.53, height: size * 0.53 }} strokeWidth={2} />
		</span>
	);
}

import {
	CircleCheckIcon,
	InfoIcon,
	Loader2Icon,
	OctagonXIcon,
	TriangleAlertIcon,
} from "lucide-react";
import { Toaster as Sonner, type ToasterProps } from "sonner";

/** Toasts in the design's style: dark, rounded, bottom center. */
const Toaster = ({ ...props }: ToasterProps) => {
	return (
		<Sonner
			theme="dark"
			position="bottom-center"
			className="toaster group"
			icons={{
				success: <CircleCheckIcon className="size-4 text-green-400" />,
				info: <InfoIcon className="size-4" />,
				warning: <TriangleAlertIcon className="size-4" />,
				error: <OctagonXIcon className="size-4" />,
				loading: <Loader2Icon className="size-4 animate-spin" />,
			}}
			style={
				{
					"--normal-bg": "#18181b",
					"--normal-text": "#fafafa",
					"--normal-border": "#18181b",
					"--border-radius": "12px",
				} as React.CSSProperties
			}
			{...props}
		/>
	);
};

export { Toaster };

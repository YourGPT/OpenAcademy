import { useEffect, useRef } from "react";
import { type Blocker, useBlocker } from "react-router";
import { buttonClass } from "@/components/admin/bits";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";

/**
 * Stops someone who leaves with unsaved changes: links and Back wait for the blocker, and closing
 * the tab gets the browser's own warning. `unsaved` is asked at that moment.
 */
export function useLeaveGuard(unsaved: () => boolean): Blocker {
	const ask = useRef(unsaved);
	ask.current = unsaved;
	const blocker = useBlocker(
		({ currentLocation, nextLocation }) =>
			currentLocation.pathname !== nextLocation.pathname && ask.current(),
	);
	useEffect(() => {
		const warn = (e: BeforeUnloadEvent) => {
			if (ask.current()) e.preventDefault();
		};
		window.addEventListener("beforeunload", warn);
		return () => window.removeEventListener("beforeunload", warn);
	}, []);
	return blocker;
}

export function LeaveDialog({
	blocker,
	open = true,
	title = "Leave without saving?",
	children,
}: {
	blocker: Blocker;
	title?: string;
	/** False while something else, such as a save, may still settle it. */
	open?: boolean;
	children: React.ReactNode;
}) {
	return (
		<Dialog
			open={open && blocker.state === "blocked"}
			onOpenChange={(next) => !next && blocker.reset?.()}
		>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{children}</DialogDescription>
				</DialogHeader>
				<DialogFooter className="gap-2">
					<button
						type="button"
						onClick={() => blocker.reset?.()}
						className={buttonClass.outline}
					>
						Stay
					</button>
					<button
						type="button"
						onClick={() => blocker.proceed?.()}
						className="inline-flex h-9 items-center rounded-lg bg-red-600 px-3.5 text-sm font-medium text-white hover:bg-red-700"
					>
						Leave
					</button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

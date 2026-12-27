import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { cn } from "@/lib/utils";
import { ADMIN_SECTIONS, isSection, SETTINGS_SECTIONS } from "./nav";
import { inSettings, usePendingPath } from "./pending";
import { AdminHeader } from "./shell";

/** Below this, a page that's nearly there opens without a flash of placeholders. */
const SKELETON_DELAY_MS = 120;

function useDelayed<T>(value: T | null): T | null {
	const [ready, setReady] = useState(false);
	const waiting = value !== null;
	useEffect(() => {
		if (!waiting) return;
		const timer = setTimeout(() => setReady(true), SKELETON_DELAY_MS);
		return () => {
			clearTimeout(timer);
			setReady(false);
		};
	}, [waiting]);
	return ready ? value : null;
}

/**
 * The page inside the admin's frame, or placeholders for the next one while it loads. The old page
 * is hidden, not removed, so nothing typed there is lost if the move is cancelled.
 */
export function PageOrSkeleton({
	frame,
	children,
}: {
	/** "admin" is beside the sidebar. "settings" is beside the settings menu. */
	frame: "admin" | "settings";
	children: React.ReactNode;
}) {
	const { pathname } = useLocation();
	const pending = usePendingPath();
	// Between two settings pages, only the part beside the settings menu changes.
	const owner = pending && inSettings(pending) && inSettings(pathname) ? "settings" : "admin";
	const path = useDelayed(owner === frame ? pending : null);
	return (
		<>
			<div className={path ? "hidden" : "contents"}>{children}</div>
			{path ? (
				frame === "settings" ? (
					<SettingsSkeleton path={path} />
				) : (
					<AdminSkeleton path={path} />
				)
			) : null}
		</>
	);
}

function Bar({ className }: { className?: string }) {
	return <span className={cn("block rounded-md bg-zinc-100", className)} />;
}

/** Tells screen readers what's loading. The shapes are only for the eye. */
function Placeholders({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<>
			<p role="status" className="sr-only">
				Loading {label}
			</p>
			<div aria-hidden="true" className="flex flex-col gap-6 motion-safe:animate-pulse">
				{children}
			</div>
		</>
	);
}

const ROWS = ["w-2/5", "w-3/5", "w-1/2", "w-2/3", "w-2/5"];

function Rows() {
	return (
		<div className="flex flex-col divide-y rounded-xl border">
			{ROWS.map((width, i) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: fixed shapes, never reordered
				<div key={i} className="flex h-14 items-center gap-4 px-4">
					<Bar className="size-8 shrink-0" />
					<span className="min-w-0 flex-1">
						<Bar className={cn("h-3.5", width)} />
					</span>
					<Bar className="h-3.5 w-16 shrink-0" />
				</div>
			))}
		</div>
	);
}

function AdminSkeleton({ path }: { path: string }) {
	const settings = inSettings(path);
	const section =
		ADMIN_SECTIONS.find((s) => isSection(s, path)) ??
		// Uploading and checking a video are part of Courses.
		ADMIN_SECTIONS.find((s) => s.slug === "courses")!;
	const label = section.label;
	return (
		<>
			<AdminHeader crumbs={[{ label }]} />
			<main aria-busy="true" className="flex flex-col gap-6 px-8 pt-7 pb-12 max-sm:px-4">
				{settings || path === section.to ? (
					<h1 className="m-0 text-2xl font-semibold tracking-[-0.02em]">{label}</h1>
				) : (
					<Bar className="h-8 w-64 max-w-full" />
				)}
				{settings ? (
					<div className="flex flex-wrap items-start gap-x-10 gap-y-6">
						<div
							aria-hidden="true"
							className="flex max-w-[220px] flex-[1_1_190px] flex-col gap-2 motion-safe:animate-pulse max-md:hidden"
						>
							{SETTINGS_SECTIONS.map((s) => (
								<Bar key={s.to} className="h-7" />
							))}
						</div>
						<div className="flex min-w-0 max-w-[900px] flex-[999_1_560px] flex-col gap-7">
							<SettingsSkeleton path={path} />
						</div>
					</div>
				) : (
					<Placeholders label={label}>
						<Bar className="h-4 w-full max-w-lg" />
						<div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-4">
							{["a", "b", "c", "d"].map((k) => (
								<div key={k} className="flex flex-col gap-3 rounded-xl border p-4">
									<Bar className="h-3 w-20" />
									<Bar className="h-6 w-14" />
								</div>
							))}
						</div>
						<Rows />
					</Placeholders>
				)}
			</main>
		</>
	);
}

function SettingsSkeleton({ path }: { path: string }) {
	const section = SETTINGS_SECTIONS.find((s) => isSection(s, path));
	const label = section?.label ?? "Settings";
	return (
		<Placeholders label={label}>
			<div className="flex flex-col gap-3">
				<Bar className="h-6 w-40" />
				<Bar className="h-4 w-full max-w-lg" />
			</div>
			<Rows />
		</Placeholders>
	);
}

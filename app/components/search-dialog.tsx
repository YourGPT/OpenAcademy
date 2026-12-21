import { BookOpen, PlayCircle, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { localizedPath } from "@/lib/paths";
import { cn } from "@/lib/utils";

interface Item {
	type: "course" | "lesson";
	title: string;
	subtitle: string;
	course: string;
	lesson?: string;
}

/** ⌘K search across public courses and their lessons. */
export function SearchDialog({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const t = useT();
	const locale = useLocale();
	const { site } = useRootData();
	const navigate = useNavigate();
	const [items, setItems] = useState<Item[] | null>(null);
	const [q, setQ] = useState("");
	const [active, setActive] = useState(0);
	const listRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!open) return;
		setQ("");
		setActive(0);
		setItems(null);
		api<{ items: Item[] }>(`/catalog?locale=${locale}`)
			.then((r) => setItems(r.items))
			.catch(() => setItems([]));
	}, [open, locale]);

	const results = useMemo(() => {
		const all = items ?? [];
		const query = q.trim().toLocaleLowerCase(locale);
		if (!query) return all.slice(0, 12);
		return all
			.filter((i) => `${i.title} ${i.subtitle}`.toLocaleLowerCase(locale).includes(query))
			.slice(0, 20);
	}, [items, q, locale]);

	function go(item: Item) {
		onOpenChange(false);
		navigate(
			localizedPath(
				`/courses/${item.course}${item.lesson ? `/${item.lesson}` : ""}`,
				locale,
				site.defaultLocale,
			),
		);
	}

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				showCloseButton={false}
				className="top-[15%] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl"
			>
				<DialogTitle className="sr-only">{t("search.title")}</DialogTitle>
				<DialogDescription className="sr-only">{t("search.placeholder")}</DialogDescription>
				<div className="flex items-center gap-2.5 border-b px-4">
					<Search className="size-4 text-muted-foreground" aria-hidden="true" />
					<input
						autoFocus
						role="combobox"
						aria-expanded="true"
						aria-controls="search-results"
						aria-activedescendant={results[active] ? `search-${active}` : undefined}
						aria-label={t("search.placeholder")}
						value={q}
						onChange={(e) => {
							setQ(e.target.value);
							setActive(0);
						}}
						onKeyDown={(e) => {
							if (e.key === "ArrowDown") {
								e.preventDefault();
								setActive((a) => Math.min(results.length - 1, a + 1));
							} else if (e.key === "ArrowUp") {
								e.preventDefault();
								setActive((a) => Math.max(0, a - 1));
							} else if (e.key === "Enter" && results[active]) {
								e.preventDefault();
								go(results[active]);
							}
						}}
						placeholder={t("search.placeholder")}
						className="h-12 flex-1 bg-transparent text-[15px] outline-none"
					/>
					<kbd className="rounded border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
						Esc
					</kbd>
				</div>
				<div
					id="search-results"
					ref={listRef}
					role="listbox"
					aria-label={t("search.title")}
					className="max-h-80 overflow-y-auto p-2"
				>
					{items === null ? (
						<p className="m-0 px-3 py-6 text-center text-sm text-muted-foreground">…</p>
					) : results.length ? (
						results.map((item, i) => (
							<div
								key={`${item.type}-${item.course}-${item.lesson ?? ""}`}
								id={`search-${i}`}
								role="option"
								tabIndex={-1}
								aria-selected={i === active}
								onMouseEnter={() => setActive(i)}
								onClick={() => go(item)}
								onKeyDown={() => {}}
								className={cn(
									"flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5",
									i === active && "bg-zinc-100",
								)}
							>
								{item.type === "course" ? (
									<BookOpen
										className="size-4 shrink-0 text-zinc-500"
										aria-hidden="true"
									/>
								) : (
									<PlayCircle
										className="size-4 shrink-0 text-zinc-500"
										aria-hidden="true"
									/>
								)}
								<span className="flex min-w-0 flex-col">
									<span className="truncate text-sm font-medium">
										{item.title}
									</span>
									{item.subtitle ? (
										<span className="truncate text-xs text-muted-foreground">
											{item.subtitle}
										</span>
									) : null}
								</span>
							</div>
						))
					) : (
						<p className="m-0 px-3 py-6 text-center text-sm text-muted-foreground">
							{t("search.empty", { q: q.trim() })}
						</p>
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}

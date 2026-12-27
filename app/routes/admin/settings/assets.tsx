import { type Locale, localeDir, localeName } from "@locales/index";
import { getAppContext } from "@server/context";
import {
	ASSET_KINDS,
	ASSET_LIMITS,
	ASSET_TYPES,
	type AssetKind,
	type AssetUse,
	type AssetWithUses,
	acceptFor,
	formatBytes,
	lastingUrl,
} from "@server/lib/asset-model";
import { can } from "@server/lib/permissions";
import type { Text } from "@server/lib/theme";
import { listAssets } from "@server/services/assets";
import { ExternalLink, Images, Loader2, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, redirect, useRevalidator } from "react-router";
import { toast } from "sonner";
import {
	AssetThumb,
	assetProblem,
	SearchBox,
	UploadButton,
	uploadAsset,
} from "@/components/admin/assets";
import { buttonClass, CopyButton, EmptyState } from "@/components/admin/bits";
import { Field, inputClass, LanguageTabs, Segmented } from "@/components/admin/editor-bits";
import { SETTINGS_SECTIONS } from "@/components/admin/nav";
import { visibleSections } from "@/components/admin/shell";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/assets";

export async function loader({ context }: Route.LoaderArgs) {
	const { env, db, session, site } = getAppContext(context);
	const role = session?.user.role ?? null;
	if (!can(role, "assets.edit")) {
		const first = visibleSections(SETTINGS_SECTIONS, role)[0];
		throw redirect(first?.to ?? "/admin");
	}
	return {
		assets: await listAssets(env, db),
		locales: site.locales as Locale[],
		defaultLocale: site.defaultLocale as Locale,
	};
}

const PAGE = 60;
const FILTERS: { value: "all" | AssetKind; label: string }[] = [
	{ value: "all", label: "All" },
	{ value: "image", label: "Images" },
	{ value: "document", label: "PDFs" },
	{ value: "font", label: "Fonts" },
];

const day = (at: number) =>
	new Date(at).toLocaleDateString("en", {
		timeZone: "UTC",
		month: "short",
		day: "numeric",
		year: "numeric",
	});
const typeLabel = (type: string) => ASSET_TYPES[type].ext.toUpperCase();
const usedLabel = (uses: AssetUse[]) =>
	uses.length ? `Used in ${uses.length} place${uses.length === 1 ? "" : "s"}` : "Not used";

export default function AssetsSettings({ loaderData: d }: Route.ComponentProps) {
	const { revalidate } = useRevalidator();
	const [filter, setFilter] = useState<"all" | AssetKind>("all");
	const [search, setSearch] = useState("");
	const [limit, setLimit] = useState(PAGE);
	const [openId, setOpenId] = useState<string | null>(null);
	const [dropping, setDropping] = useState(false);
	const words = search.trim().toLowerCase();
	const found = d.assets.filter(
		(a) => (filter === "all" || a.kind === filter) && a.name.toLowerCase().includes(words),
	);
	const opened = d.assets.find((a) => a.id === openId);

	async function upload(files: File[]) {
		let added = 0;
		for (const file of files) {
			try {
				await uploadAsset(file, ASSET_KINDS);
				added++;
			} catch (error) {
				toast.error(`${file.name}: ${assetProblem(error, ASSET_KINDS)}`);
			}
		}
		if (!added) return;
		await revalidate();
		toast.success(added === 1 ? "File uploaded." : `${added} files uploaded.`);
	}

	return (
		<>
			<div className="flex flex-wrap items-end justify-between gap-4">
				<div className="flex min-w-64 flex-1 flex-col gap-1">
					<h2 className="m-0 text-xl font-semibold tracking-[-0.01em]">Assets</h2>
					<p className="m-0 max-w-2xl text-sm leading-[1.55] text-muted-foreground">
						Images, PDFs and fonts for your pages, components and emails. Replace a file
						here and it changes everywhere it's used. Anyone who has a file's address
						can open it.
					</p>
				</div>
				<UploadButton
					kinds={ASSET_KINDS}
					multiple
					label="Upload files"
					className={buttonClass.primary}
					onFiles={upload}
				/>
			</div>
			<section
				aria-label="Files"
				className={cn(
					"flex flex-col gap-4 rounded-xl outline-2 outline-offset-8 outline-transparent",
					dropping && "outline-dashed outline-zinc-400",
				)}
				onDragOver={(e) => {
					if (!e.dataTransfer.types.includes("Files")) return;
					e.preventDefault();
					setDropping(true);
				}}
				onDragLeave={(e) => {
					if (!e.currentTarget.contains(e.relatedTarget as Node | null))
						setDropping(false);
				}}
				onDrop={(e) => {
					e.preventDefault();
					setDropping(false);
					void upload([...e.dataTransfer.files]);
				}}
			>
				<div className="flex flex-wrap items-center gap-3">
					<Segmented label="Kind" value={filter} onChange={setFilter} options={FILTERS} />
					<div className="flex min-w-52 flex-1 sm:max-w-xs">
						<SearchBox value={search} onChange={setSearch} />
					</div>
				</div>
				{found.length ? (
					<ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3 p-0">
						{found.slice(0, limit).map((a) => (
							<li key={a.id}>
								<button
									type="button"
									onClick={() => setOpenId(a.id)}
									className="flex w-full flex-col gap-2 rounded-xl border p-2.5 text-start hover:border-zinc-400"
								>
									<AssetThumb asset={a} className="h-28 w-full" />
									<span className="flex w-full min-w-0 flex-col px-0.5">
										<span className="truncate text-[13px] font-medium">
											{a.name}
										</span>
										<span className="text-xs text-muted-foreground">
											{typeLabel(a.type)} · {formatBytes(a.bytes)}
										</span>
										<span className="text-xs text-muted-foreground">
											{usedLabel(a.uses)}
										</span>
									</span>
								</button>
							</li>
						))}
					</ul>
				) : d.assets.length ? (
					<p className="m-0 rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
						No file matches.
					</p>
				) : (
					<EmptyState icon={Images} title="No files yet">
						Upload files, or drop them here. Images up to{" "}
						{formatBytes(ASSET_LIMITS.image)}, PDFs up to{" "}
						{formatBytes(ASSET_LIMITS.document)}, fonts up to{" "}
						{formatBytes(ASSET_LIMITS.font)}.
					</EmptyState>
				)}
				{found.length > limit ? (
					<button
						type="button"
						onClick={() => setLimit(limit + PAGE)}
						className={cn(buttonClass.outline, "self-center")}
					>
						Show more ({found.length - limit})
					</button>
				) : null}
			</section>
			{opened ? (
				<AssetDialog
					key={opened.id}
					asset={opened}
					locales={d.locales}
					defaultLocale={d.defaultLocale}
					onClose={() => setOpenId(null)}
				/>
			) : null}
		</>
	);
}

function AssetDialog({
	asset,
	locales,
	defaultLocale,
	onClose,
}: {
	asset: AssetWithUses;
	locales: Locale[];
	defaultLocale: Locale;
	onClose: () => void;
}) {
	const { revalidate } = useRevalidator();
	const [name, setName] = useState(asset.name);
	const [alt, setAlt] = useState<Text>(asset.alt);
	const [lang, setLang] = useState(defaultLocale);
	const [busy, setBusy] = useState(false);
	const [asking, setAsking] = useState(false);
	const changed =
		name.trim() !== asset.name ||
		locales.some((l) => (alt[l] ?? "").trim() !== (asset.alt[l] ?? ""));

	async function save() {
		setBusy(true);
		try {
			await api(`/admin/assets/${asset.id}`, { method: "PATCH", body: { name, alt } });
			await revalidate();
			toast.success("Saved.");
			onClose();
		} catch {
			toast.error("Couldn't save. Try again.");
			setBusy(false);
		}
	}

	async function replace([file]: File[]) {
		const body = new FormData();
		body.set("file", file);
		try {
			await api(`/admin/assets/${asset.id}/file`, { method: "PUT", body });
			await revalidate();
			toast.success("File replaced.");
		} catch (error) {
			toast.error(assetProblem(error, [asset.kind]));
		}
	}

	async function remove() {
		setBusy(true);
		try {
			await api(`/admin/assets/${asset.id}`, { method: "DELETE" });
			onClose();
			toast.success("File deleted.");
		} catch (error) {
			const used = error instanceof ApiError && error.code === "in_use";
			toast.error(used ? "Something uses this file now." : "Couldn't delete the file.");
			setAsking(false);
			setBusy(false);
		}
		await revalidate();
	}

	const inUse = asset.uses.length > 0;
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle className="truncate pe-6">{asset.name}</DialogTitle>
					<DialogDescription>
						{typeLabel(asset.type)} · {formatBytes(asset.bytes)} · added{" "}
						{day(asset.createdAt)}
						{asset.uploadedBy ? ` by ${asset.uploadedBy}` : ""}
					</DialogDescription>
				</DialogHeader>
				<div className="grid gap-5 sm:grid-cols-2">
					<div className="flex min-w-0 flex-col gap-3">
						{asset.kind === "font" ? (
							<FontSample url={asset.url} variable={asset.variable} />
						) : (
							<AssetThumb asset={asset} className="h-52 w-full" />
						)}
						<div className="flex flex-wrap gap-2">
							<CopyButton
								label="Copy address"
								text={`${window.location.origin}${lastingUrl(asset.url)}`}
							/>
							<a
								href={asset.url}
								target="_blank"
								rel="noreferrer"
								className={cn(buttonClass.outline, "h-8 text-[13px]")}
							>
								<ExternalLink className="size-3.5" aria-hidden="true" />
								Open
							</a>
							<UploadButton
								kinds={[asset.kind]}
								accept={acceptFor([asset.kind])}
								label="Replace"
								className="h-8 text-[13px]"
								onFiles={replace}
							/>
						</div>
					</div>
					<div className="flex min-w-0 flex-col gap-4">
						<Field label="Name" htmlFor="asset-name">
							<input
								id="asset-name"
								className={inputClass}
								maxLength={120}
								value={name}
								onChange={(e) => setName(e.target.value)}
							/>
						</Field>
						{asset.kind === "image" ? (
							<Field
								label={
									locales.length > 1
										? `What it shows · ${localeName(lang)}`
										: "What it shows"
								}
								htmlFor="asset-alt"
								hint="Read aloud by screen readers, wherever the image has no description of its own."
							>
								<LanguageTabs locales={locales} value={lang} onChange={setLang} />
								<input
									id="asset-alt"
									dir={localeDir(lang)}
									className={inputClass}
									maxLength={300}
									value={alt[lang] ?? ""}
									placeholder={
										lang === defaultLocale ? undefined : alt[defaultLocale]
									}
									onChange={(e) => setAlt({ ...alt, [lang]: e.target.value })}
								/>
							</Field>
						) : null}
						<div className="flex flex-col gap-1.5">
							<span className="text-[13px] font-medium">Used in</span>
							{inUse ? (
								<ul className="m-0 flex max-h-40 list-none flex-col gap-1 overflow-y-auto p-0 text-[13px]">
									{asset.uses.map((u) => (
										<li key={`${u.kind}-${u.id}`}>
											<Link to={u.to} className="text-link">
												{u.name}
											</Link>{" "}
											<span className="text-muted-foreground">
												· {USE[u.kind]}
												{u.live ? "" : ", not published"}
											</span>
										</li>
									))}
								</ul>
							) : (
								<span className="text-[13px] text-muted-foreground">
									Nothing in the academy. Other websites could still link to it.
								</span>
							)}
						</div>
					</div>
				</div>
				<DialogFooter className="items-center sm:justify-between">
					{asking ? (
						<span className="flex flex-wrap items-center gap-2 text-[13px]">
							Delete it for good?
							<button
								type="button"
								disabled={busy}
								onClick={remove}
								className="inline-flex h-8 items-center rounded-lg bg-red-600 px-3 text-[13px] font-medium text-white hover:bg-red-700 disabled:opacity-50"
							>
								Delete
							</button>
							<button
								type="button"
								onClick={() => setAsking(false)}
								className={cn(buttonClass.ghost, "h-8 text-[13px]")}
							>
								Keep it
							</button>
						</span>
					) : (
						<button
							type="button"
							disabled={inUse || busy}
							title={
								inUse ? "Take it out of the places that use it first." : undefined
							}
							onClick={() => setAsking(true)}
							className={cn(buttonClass.ghost, "hover:text-red-600")}
						>
							<Trash2 className="size-4" aria-hidden="true" />
							Delete file
						</button>
					)}
					<button
						type="button"
						disabled={!changed || !name.trim() || busy}
						onClick={save}
						className={buttonClass.primary}
					>
						{busy && !asking ? (
							<Loader2 className="size-4 animate-spin" aria-hidden="true" />
						) : null}
						Save
					</button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

const USE: Record<AssetUse["kind"], string> = {
	page: "page",
	component: "component",
	email: "email",
	appearance: "fonts, menus or custom code",
	course: "course",
	lesson: "video",
	settings: "settings",
};

function FontSample({ url, variable }: { url: string; variable: boolean }) {
	const family = `asset-${url.replace(/\W+/g, "-")}`;
	return (
		<div className="flex h-52 flex-col justify-center gap-2 overflow-hidden rounded-lg border bg-zinc-50 p-4">
			<style>{`@font-face{font-family:"${family}";src:url("${url}");font-weight:${variable ? "100 900" : "400"}}`}</style>
			<span className="text-4xl leading-tight" style={{ fontFamily: `"${family}"` }}>
				Aa Bb 123
			</span>
			<span className="text-base" style={{ fontFamily: `"${family}"` }}>
				The quick brown fox jumps over the lazy dog.
			</span>
			<span className="text-xs text-muted-foreground">
				{variable ? "Every weight, in one file" : "One weight"}
			</span>
		</div>
	);
}

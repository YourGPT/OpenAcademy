/**
 * The asset library in the editors: uploading, picking a file, and the fields that hold one. Its own
 * page is app/routes/admin/settings/assets.tsx.
 */
import {
	ASSET_LIMITS,
	ASSET_TYPES,
	type AssetInfo,
	type AssetKind,
	type AssetUse,
	type AssetWithUses,
	acceptFor,
	formatBytes,
} from "@server/lib/asset-model";
import { FileText, Images, Loader2, Paperclip, Search, Type, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { buttonClass } from "@/components/admin/bits";
import { ImageInput, inputClass } from "@/components/admin/editor-bits";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";

const NOUN: Record<AssetKind, string> = { image: " image", document: "", font: " font" };

/** "PNG, JPEG or GIF" */
const oneOf = (list: string[]) =>
	new Intl.ListFormat("en-GB", { type: "disjunction" }).format(list);

/** "a PNG, JPEG or GIF image": the files of a kind that a field takes. */
const what = (kind: AssetKind, types?: readonly string[]) =>
	`a ${oneOf(
		Object.entries(ASSET_TYPES)
			.filter(([type, t]) => t.kind === kind && (!types || types.includes(type)))
			.map(([, t]) => t.name),
	)}${NOUN[kind]}`;

/** Why a file wasn't taken, in words. */
export function assetProblem(
	error: unknown,
	kinds: readonly AssetKind[],
	types?: readonly string[],
): string {
	const { code, data } = error instanceof ApiError ? error : new ApiError("", 0);
	switch (code) {
		case "file_too_large":
			return `That file is too large: ${formatBytes(Number(data.maxBytes))} at most.`;
		case "unsupported_type":
			return `Use ${oneOf(kinds.map((k) => what(k, types)))}.`;
		case "wrong_kind":
			return `Use ${what(kinds[0])}, like the file it replaces.`;
		case "not_for_email":
			return "An email uses this image. Email apps need a PNG, JPEG or GIF.";
		case "not_allowed_there":
			return `Your role can't change ${new Intl.ListFormat("en").format((data.uses as AssetUse[]).map((u) => `“${u.name}”`))}, which uses this file. Ask an Admin to replace it.`;
		case "file_required":
			return "That file is empty.";
		default:
			return "Couldn't upload the file. Try again.";
	}
}

/** Adds a file to the library. `kinds` and `types`: what the field it's for can hold. */
export async function uploadAsset(
	file: File,
	kinds: readonly AssetKind[],
	types?: readonly string[],
): Promise<AssetWithUses> {
	const body = new FormData();
	body.set("file", file);
	body.set("kinds", kinds.join(","));
	if (types) body.set("types", types.join(","));
	return (await api<{ asset: AssetWithUses }>("/admin/assets", { method: "POST", body })).asset;
}

/** An image itself, or an icon for the other kinds. */
export function AssetThumb({ asset, className }: { asset: AssetInfo; className?: string }) {
	const Icon = asset.kind === "font" ? Type : FileText;
	return (
		<span
			className={cn(
				"flex items-center justify-center overflow-hidden rounded-lg border bg-zinc-50",
				className,
			)}
		>
			{asset.kind === "image" ? (
				<img
					src={asset.url}
					alt=""
					loading="lazy"
					decoding="async"
					className="size-full object-contain"
				/>
			) : (
				<Icon className="size-6 text-zinc-400" aria-hidden="true" />
			)}
		</span>
	);
}

export function UploadButton({
	kinds,
	accept = acceptFor(kinds),
	multiple = false,
	label = "Upload",
	className,
	onFiles,
}: {
	kinds: readonly AssetKind[];
	accept?: string;
	multiple?: boolean;
	label?: string;
	className?: string;
	onFiles: (files: File[]) => Promise<void>;
}) {
	const ref = useRef<HTMLInputElement>(null);
	const [busy, setBusy] = useState(false);
	const Icon = busy ? Loader2 : Upload;
	return (
		<>
			<button
				type="button"
				disabled={busy}
				onClick={() => ref.current?.click()}
				className={cn(buttonClass.outline, "shrink-0", className)}
			>
				<Icon className={cn("size-4", busy && "animate-spin")} aria-hidden="true" />
				{label}
			</button>
			<input
				ref={ref}
				type="file"
				aria-label={label}
				accept={accept}
				multiple={multiple}
				className="hidden"
				onChange={async (e) => {
					const files = [...(e.target.files ?? [])];
					e.target.value = "";
					if (!files.length) return;
					setBusy(true);
					await onFiles(files).finally(() => setBusy(false));
				}}
			/>
		</>
	);
}

interface PickerProps {
	kinds: readonly AssetKind[];
	/** Only these file types, such as the ones email apps show. */
	types?: readonly string[];
	title: string;
	onPick: (asset: AssetInfo) => void;
}

function AssetPicker({
	kinds,
	types,
	title,
	onPick,
	onClose,
}: PickerProps & { onClose: () => void }) {
	const [assets, setAssets] = useState<AssetInfo[] | null>(null);
	const [failed, setFailed] = useState(false);
	const [search, setSearch] = useState("");
	/** Closed before an upload ended: the file stays in the library, and the field as it is. */
	const closed = useRef(false);
	useEffect(() => {
		closed.current = false;
		return () => {
			closed.current = true;
		};
	}, []);
	useEffect(() => {
		api<{ assets: AssetInfo[] }>("/admin/assets").then(
			(res) => setAssets(res.assets),
			() => setFailed(true),
		);
	}, []);
	const shown = (assets ?? []).filter(
		(a) =>
			kinds.includes(a.kind) &&
			(!types || types.includes(a.type)) &&
			a.name.toLowerCase().includes(search.trim().toLowerCase()),
	);
	const pick = (asset: AssetInfo) => {
		onPick(asset);
		onClose();
	};
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="grid-rows-[auto_auto_minmax(0,1fr)] sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>
						From the asset library, or upload a new one:{" "}
						{kinds
							.map((k) => `${what(k, types)} up to ${formatBytes(ASSET_LIMITS[k])}`)
							.join(", or ")}
						.
					</DialogDescription>
				</DialogHeader>
				<div className="flex items-center gap-2">
					<SearchBox value={search} onChange={setSearch} />
					<UploadButton
						kinds={kinds}
						accept={types?.join(",")}
						onFiles={async ([file]) => {
							try {
								const asset = await uploadAsset(file, kinds, types);
								if (!closed.current) pick(asset);
							} catch (error) {
								toast.error(assetProblem(error, kinds, types));
							}
						}}
					/>
				</div>
				<div className="h-[min(420px,50vh)] overflow-y-auto">
					{shown.length ? (
						<ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-3 p-1">
							{shown.map((a) => (
								<li key={a.id}>
									<button
										type="button"
										onClick={() => pick(a)}
										className="flex w-full flex-col gap-1.5 rounded-lg text-start outline-none focus-visible:ring-2 focus-visible:ring-zinc-900/20"
									>
										<AssetThumb
											asset={a}
											className="h-24 w-full hover:border-zinc-400"
										/>
										<span className="w-full truncate text-xs" title={a.name}>
											{a.name}
										</span>
									</button>
								</li>
							))}
						</ul>
					) : (
						<p className="m-0 py-10 text-center text-sm text-muted-foreground">
							{failed
								? "Couldn't load the library. Close this and try again."
								: !assets
									? "Loading…"
									: search
										? "No file has this name."
										: "Nothing here yet. Upload the first one."}
						</p>
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}

export function SearchBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
	return (
		<span className="relative min-w-0 flex-1">
			<Search
				className="pointer-events-none absolute start-3 top-2.5 size-4 text-zinc-400"
				aria-hidden="true"
			/>
			<input
				type="search"
				aria-label="Search files by name"
				placeholder="Search by name"
				className={cn(inputClass, "ps-9")}
				value={value}
				onChange={(e) => onChange(e.target.value)}
			/>
		</span>
	);
}

/** Opens the library, to pick a file. */
export function PickAssetButton({
	label,
	icon: Icon = Paperclip,
	className,
	...picker
}: PickerProps & { label: string; icon?: typeof Paperclip; className?: string }) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<button
				type="button"
				onClick={() => setOpen(true)}
				className={cn(buttonClass.outline, "h-8 shrink-0 px-3 text-[13px]", className)}
			>
				<Icon className="size-3.5" aria-hidden="true" />
				{label}
			</button>
			{open ? <AssetPicker {...picker} onClose={() => setOpen(false)} /> : null}
		</>
	);
}

/** An image field: upload one, or pick one from the library. */
export function AssetImageInput({
	value,
	onChange,
	types,
}: {
	value: string;
	onChange: (url: string) => void;
	types?: readonly string[];
}) {
	return (
		<ImageInput
			value={value}
			onChange={onChange}
			label="Upload"
			accept={types?.join(",") ?? acceptFor(["image"])}
			upload={async (file) => (await uploadAsset(file, ["image"], types)).url}
			problem={(error) => assetProblem(error, ["image"], types)}
		>
			<PickAssetButton
				label="Library"
				icon={Images}
				title="Pick an image"
				kinds={["image"]}
				types={types}
				onPick={(a) => onChange(a.url)}
			/>
		</ImageInput>
	);
}

/** For a link: any file someone might open or download. */
export function PickFileForLink({ onPick }: { onPick: (url: string) => void }) {
	return (
		<PickAssetButton
			label="Pick a file"
			title="Link to a file"
			kinds={["document", "image"]}
			className="self-start"
			onPick={(a) => onPick(a.url)}
		/>
	);
}

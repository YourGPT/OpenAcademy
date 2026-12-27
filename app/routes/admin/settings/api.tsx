import { getAppContext } from "@server/context";
import { siteOrigin } from "@server/env";
import { can, canManageRole, ROLE_LABELS } from "@server/lib/permissions";
import { type KeyStatus, listKeys } from "@server/services/api-keys";
import { teamActivity } from "@server/services/team";
import { KeyRound, Loader2, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { redirect, useRevalidator } from "react-router";
import { toast } from "sonner";
import {
	ActivityList,
	buttonClass,
	CopyButton,
	EmptyState,
	Pill,
	type PillTone,
} from "@/components/admin/bits";
import { Field, inputClass, Segmented } from "@/components/admin/editor-bits";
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
import type { Route } from "./+types/api";

export async function loader({ context, request }: Route.LoaderArgs) {
	const { db, env, session } = getAppContext(context);
	const role = session?.user.role ?? null;
	if (!can(role, "api.manage")) {
		const first = visibleSections(SETTINGS_SECTIONS, role)[0];
		throw redirect(first?.to ?? "/admin");
	}
	const [keys, activity] = await Promise.all([
		listKeys(db),
		teamActivity(db, 10, { withKeys: true }),
	]);
	const origin = siteOrigin(env, request);
	return {
		keys,
		activity,
		me: { id: session!.user.id, role },
		mcpUrl: `${origin}/api/mcp`,
		apiUrl: `${origin}/api/v1`,
	};
}

type KeyItem = Route.ComponentProps["loaderData"]["keys"][number];
type Access = "read" | "write";

const STATUS: Record<KeyStatus, { label: string; tone: PillTone }> = {
	active: { label: "Active", tone: "ok" },
	expired: { label: "Expired", tone: "warn" },
	revoked: { label: "Revoked", tone: "off" },
	no_access: { label: "Creator left", tone: "off" },
};

const ACCESS_LABEL: Record<Access, string> = { read: "Read only", write: "Read and write" };

const EXPIRY = [
	{ value: "30", label: "30 days" },
	{ value: "90", label: "90 days" },
	{ value: "365", label: "1 year" },
	{ value: "", label: "Never" },
];

const ERRORS: Record<string, string> = {
	name_required: "Give the key a name.",
	too_many_keys: "There are 50 active keys already. Revoke one you don't use first.",
	forbidden: "Only the Owner can change the Owner's keys.",
	key_revoked: "This key is revoked, so it can't be renamed.",
	not_found: "This key is gone. Reload the page.",
};

const errorText = (error: unknown) =>
	(error instanceof ApiError && ERRORS[error.code]) || "That didn't work. Try again.";

/** The same text on the server and in the browser. */
const day = (ms: number | null, none: string) =>
	ms
		? new Date(ms).toLocaleDateString("en", {
				timeZone: "UTC",
				year: "numeric",
				month: "short",
				day: "numeric",
			})
		: none;

export default function ApiSettings({ loaderData: d }: Route.ComponentProps) {
	const revalidator = useRevalidator();
	const [creating, setCreating] = useState(false);
	const [made, setMade] = useState<{ name: string; token: string } | null>(null);
	const [revoking, setRevoking] = useState<KeyItem | null>(null);
	const [renaming, setRenaming] = useState<KeyItem | null>(null);
	const [busy, setBusy] = useState(false);

	/** Your own keys, and those of people whose role you can manage. The API checks it too. */
	const canChange = (k: KeyItem) =>
		k.status !== "revoked" &&
		(k.creator.id === d.me.id || !k.creator.role || canManageRole(d.me.role, k.creator.role));

	async function revoke(key: KeyItem) {
		setBusy(true);
		try {
			await api(`/admin/api-keys/${key.id}`, { method: "DELETE" });
			toast.success(`“${key.name}” is revoked.`);
			setRevoking(null);
			await revalidator.revalidate();
		} catch (error) {
			toast.error(errorText(error));
		} finally {
			setBusy(false);
		}
	}

	return (
		<>
			<div className="flex flex-wrap items-end justify-between gap-4">
				<div className="flex flex-col gap-1">
					<h2 className="m-0 text-xl font-semibold tracking-[-0.01em]">API keys & MCP</h2>
					<p className="m-0 max-w-2xl text-sm leading-[1.55] text-muted-foreground">
						Manage courses, exams, learners, pages and settings from your own scripts,
						or from AI apps such as Claude. A key acts as the person who made it: it
						can't do more than their role allows, and it stops when they leave the team.
					</p>
				</div>
				{!creating ? (
					<button
						type="button"
						onClick={() => setCreating(true)}
						className={buttonClass.primary}
					>
						<Plus className="size-4" aria-hidden="true" />
						New key
					</button>
				) : null}
			</div>

			{creating ? (
				<CreateForm
					onCancel={() => setCreating(false)}
					onMade={async (key) => {
						setMade(key);
						setCreating(false);
						await revalidator.revalidate();
					}}
				/>
			) : null}

			<section aria-labelledby="keys-title" className="flex flex-col gap-3">
				<h3 id="keys-title" className="m-0 text-base font-semibold">
					Keys
				</h3>
				{d.keys.length ? (
					<div className="relative overflow-x-auto rounded-xl border">
						<table className="w-full min-w-[640px] border-collapse text-[13px]">
							<thead className="bg-zinc-50 text-xs text-muted-foreground">
								<tr>
									{["Key", "Access", "Made by", "Last used", "Expires"].map(
										(h) => (
											<th
												key={h}
												className="px-3 py-2 first:ps-4 last:pe-4 text-start font-medium"
											>
												{h}
											</th>
										),
									)}
									<th className="sticky end-0 bg-zinc-50 px-3 py-2 first:ps-4 last:pe-4">
										<span className="sr-only">Actions</span>
									</th>
								</tr>
							</thead>
							<tbody>
								{d.keys.map((k) => (
									<tr key={k.id} className="border-t">
										<td className="min-w-44 px-3 py-3 first:ps-4 last:pe-4">
											<span className="flex flex-col gap-0.5">
												<span className="flex flex-wrap items-center gap-2 text-sm font-medium">
													<span className="flex min-w-0 items-start gap-1">
														<span className="min-w-0 wrap-anywhere">
															{k.name}
														</span>
														{canChange(k) ? (
															<button
																type="button"
																title="Rename"
																aria-label={`Rename ${k.name}`}
																onClick={() => setRenaming(k)}
																className="-my-1 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-zinc-100 hover:text-foreground"
															>
																<Pencil
																	className="size-3.5"
																	aria-hidden="true"
																/>
															</button>
														) : null}
													</span>
													{k.status !== "active" ? (
														<Pill tone={STATUS[k.status].tone}>
															{STATUS[k.status].label}
														</Pill>
													) : null}
												</span>
												<code className="font-mono text-xs text-muted-foreground">
													{k.prefix}…
												</code>
											</span>
										</td>
										<td className="whitespace-nowrap px-3 py-3 first:ps-4 last:pe-4">
											{ACCESS_LABEL[k.access]}
										</td>
										<td className="min-w-40 px-3 py-3 first:ps-4 last:pe-4">
											<span className="flex flex-col">
												<span className="wrap-anywhere">
													{k.creator.name}
												</span>
												<span className="text-xs text-muted-foreground">
													{k.creator.role
														? ROLE_LABELS[k.creator.role]
														: "Not on the team"}{" "}
													· {day(k.createdAt, "")}
												</span>
											</span>
										</td>
										<td className="whitespace-nowrap px-3 py-3 first:ps-4 last:pe-4 text-zinc-600">
											{day(k.lastUsedAt, "Never")}
										</td>
										<td className="whitespace-nowrap px-3 py-3 first:ps-4 last:pe-4 text-zinc-600">
											{day(k.expiresAt, "Never")}
										</td>
										<td className="sticky end-0 bg-white px-3 py-3 first:ps-4 last:pe-4">
											{canChange(k) ? (
												<span className="flex justify-end">
													<button
														type="button"
														aria-label={`Revoke ${k.name}`}
														onClick={() => setRevoking(k)}
														className="inline-flex h-8 items-center rounded-lg border bg-white px-3 text-[13px] font-medium text-red-700 hover:bg-red-50"
													>
														Revoke
													</button>
												</span>
											) : null}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				) : (
					<EmptyState icon={KeyRound} title="No API keys yet">
						Make one to connect a script or an AI app.
					</EmptyState>
				)}
				{d.keys.length ? (
					<p className="m-0 text-[13px] leading-normal text-muted-foreground">
						A full key is shown only once, when it's made, because the academy doesn't
						keep it. The start of each key is here so you can tell which one an app
						uses. Lost a key? Revoke it and make a new one.
					</p>
				) : null}
			</section>

			<Connect mcpUrl={d.mcpUrl} apiUrl={d.apiUrl} />

			<section aria-labelledby="key-activity-title" className="flex flex-col gap-3">
				<div className="flex flex-col">
					<h3 id="key-activity-title" className="m-0 text-base font-semibold">
						Changes made with keys
					</h3>
					<span className="text-[13px] text-muted-foreground">
						The last 10. They're in Team activity too.
					</span>
				</div>
				<ActivityList items={d.activity} when={(at) => day(at, "")} />
			</section>

			<Dialog open={Boolean(made)} onOpenChange={(open) => !open && setMade(null)}>
				{made ? (
					<DialogContent className="sm:max-w-xl">
						<DialogHeader>
							<DialogTitle>Copy your key now</DialogTitle>
							<DialogDescription>
								This is the only time{" "}
								<span className="wrap-anywhere">“{made.name}”</span> is shown in
								full. Keep it like a password: anyone who has it can use it.
							</DialogDescription>
						</DialogHeader>
						<Snippet name="the key" text={made.token} />
						<div className="flex flex-col gap-1.5">
							<span className="text-[13px] font-medium">Add it to Claude Code</span>
							<Snippet
								name="the Claude Code command"
								text={claudeCode(d.mcpUrl, made.token)}
							/>
						</div>
						<DialogFooter>
							<button
								type="button"
								onClick={() => setMade(null)}
								className={buttonClass.primary}
							>
								I've copied it
							</button>
						</DialogFooter>
					</DialogContent>
				) : null}
			</Dialog>

			<Dialog open={Boolean(renaming)} onOpenChange={(open) => !open && setRenaming(null)}>
				{renaming ? (
					<RenameForm
						key={renaming.id}
						item={renaming}
						onCancel={() => setRenaming(null)}
						onDone={async () => {
							setRenaming(null);
							await revalidator.revalidate();
						}}
					/>
				) : null}
			</Dialog>

			<Dialog open={Boolean(revoking)} onOpenChange={(open) => !open && setRevoking(null)}>
				{revoking ? (
					<DialogContent>
						<DialogHeader>
							<DialogTitle className="leading-snug wrap-anywhere">
								Revoke “{revoking.name}”?
							</DialogTitle>
							<DialogDescription>
								Scripts and AI apps that use it stop working at once. This can't be
								undone.
							</DialogDescription>
						</DialogHeader>
						<DialogFooter>
							<button
								type="button"
								onClick={() => setRevoking(null)}
								className={buttonClass.outline}
							>
								Cancel
							</button>
							<button
								type="button"
								disabled={busy}
								onClick={() => revoke(revoking)}
								className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-red-600 px-3.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
							>
								{busy ? (
									<Loader2 className="size-4 animate-spin" aria-hidden="true" />
								) : null}
								Revoke key
							</button>
						</DialogFooter>
					</DialogContent>
				) : null}
			</Dialog>
		</>
	);
}

function RenameForm({
	item,
	onCancel,
	onDone,
}: {
	item: KeyItem;
	onCancel: () => void;
	onDone: () => void;
}) {
	const [name, setName] = useState(item.name);
	const [busy, setBusy] = useState(false);

	async function save(e: React.FormEvent) {
		e.preventDefault();
		setBusy(true);
		try {
			await api(`/admin/api-keys/${item.id}`, { method: "PATCH", body: { name } });
			toast.success("The key is renamed.");
			onDone();
		} catch (error) {
			toast.error(errorText(error));
			setBusy(false);
		}
	}

	return (
		<DialogContent>
			<form onSubmit={save} className="flex min-w-0 flex-col gap-4">
				<DialogHeader>
					<DialogTitle>Rename key</DialogTitle>
					<DialogDescription>
						Only the name changes. Scripts and AI apps that use the key keep working.
					</DialogDescription>
				</DialogHeader>
				<Field label="Name" htmlFor="rename-key">
					<input
						id="rename-key"
						className={inputClass}
						value={name}
						maxLength={60}
						required
						onChange={(e) => setName(e.target.value)}
					/>
				</Field>
				<DialogFooter>
					<button type="button" onClick={onCancel} className={buttonClass.outline}>
						Cancel
					</button>
					<button
						type="submit"
						disabled={busy || !name.trim()}
						className={buttonClass.primary}
					>
						{busy ? (
							<Loader2 className="size-4 animate-spin" aria-hidden="true" />
						) : null}
						Save
					</button>
				</DialogFooter>
			</form>
		</DialogContent>
	);
}

function CreateForm({
	onCancel,
	onMade,
}: {
	onCancel: () => void;
	onMade: (key: { name: string; token: string }) => void;
}) {
	const [name, setName] = useState("");
	const [access, setAccess] = useState<Access>("read");
	const [expiry, setExpiry] = useState("90");
	const [busy, setBusy] = useState(false);

	async function create(e: React.FormEvent) {
		e.preventDefault();
		setBusy(true);
		try {
			const res = await api<{ token: string }>("/admin/api-keys", {
				body: { name, access, expiresInDays: expiry ? Number(expiry) : null },
			});
			onMade({ name: name.trim(), token: res.token });
		} catch (error) {
			toast.error(errorText(error));
		} finally {
			setBusy(false);
		}
	}

	return (
		<form
			onSubmit={create}
			aria-labelledby="new-key-title"
			className="flex flex-col gap-4 rounded-xl border p-5"
		>
			<h3 id="new-key-title" className="m-0 text-base font-semibold">
				New API key
			</h3>
			<Field label="Name" htmlFor="key-name" hint="What will use it, so you know later.">
				<input
					id="key-name"
					className={cn(inputClass, "max-w-sm")}
					value={name}
					maxLength={60}
					required
					placeholder="Claude on my laptop"
					onChange={(e) => setName(e.target.value)}
				/>
			</Field>
			<div className="flex flex-col items-start gap-1.5">
				<span className="text-[13px] font-medium">Access</span>
				<Segmented
					label="Access"
					value={access}
					onChange={setAccess}
					options={[
						{ value: "read", label: ACCESS_LABEL.read },
						{ value: "write", label: ACCESS_LABEL.write },
					]}
				/>
				<span className="text-xs leading-normal text-muted-foreground">
					{access === "read"
						? "Sees what you can see, learners' names and emails included. Can't change anything."
						: "Can also change, publish and delete what you can, and email learners. It can't change keys, the team or deploy settings."}
				</span>
			</div>
			<Field label="Expires after" htmlFor="key-expiry">
				<select
					id="key-expiry"
					className={cn(inputClass, "max-w-40")}
					value={expiry}
					onChange={(e) => setExpiry(e.target.value)}
				>
					{EXPIRY.map((o) => (
						<option key={o.value} value={o.value}>
							{o.label}
						</option>
					))}
				</select>
			</Field>
			<div className="flex gap-2">
				<button
					type="submit"
					disabled={busy || !name.trim()}
					className={buttonClass.primary}
				>
					{busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
					Create key
				</button>
				<button type="button" onClick={onCancel} className={buttonClass.outline}>
					Cancel
				</button>
			</div>
		</form>
	);
}

const PLACEHOLDER = "YOUR_API_KEY";

const claudeCode = (url: string, key: string) =>
	`claude mcp add --transport http academy ${url} --header "Authorization: Bearer ${key}"`;

type Client = "code" | "claude" | "other" | "api";

/** How to connect each kind of client. The key itself is never here: it's shown once, above. */
function Connect({ mcpUrl, apiUrl }: { mcpUrl: string; apiUrl: string }) {
	const [client, setClient] = useState<Client>("code");
	const config = JSON.stringify(
		{
			mcpServers: {
				academy: {
					type: "http",
					url: mcpUrl,
					headers: { Authorization: `Bearer ${PLACEHOLDER}` },
				},
			},
		},
		null,
		2,
	);
	return (
		<section aria-labelledby="connect-title" className="flex flex-col gap-3">
			<div className="flex flex-col">
				<h3 id="connect-title" className="m-0 text-base font-semibold">
					Connect
				</h3>
				<span className="text-[13px] text-muted-foreground">
					Replace {PLACEHOLDER} with your key. With a read-only key, an AI app only sees
					the tools that read.
				</span>
			</div>
			<div className="flex flex-col gap-4 rounded-xl border p-4">
				<div className="flex flex-col gap-1.5">
					<span className="text-[13px] font-medium">MCP address</span>
					<Snippet name="the MCP address" text={mcpUrl} />
				</div>
				<Segmented
					label="Where to connect"
					size="sm"
					className="flex-wrap self-start"
					value={client}
					onChange={setClient}
					options={[
						{ value: "code", label: "Claude Code" },
						{ value: "claude", label: "Claude app" },
						{ value: "other", label: "Other AI apps" },
						{ value: "api", label: "HTTP API" },
					]}
				/>
				{client === "code" ? (
					<Snippet
						name="the Claude Code command"
						text={claudeCode(mcpUrl, PLACEHOLDER)}
					/>
				) : client === "claude" ? (
					<ol className="m-0 flex list-decimal flex-col gap-1.5 ps-5 text-sm leading-normal">
						<li>Open Claude's connector settings and add a custom connector.</li>
						<li>Paste the MCP address above.</li>
						<li>
							Under request headers, add <code>Authorization</code> with the value{" "}
							<code>Bearer {PLACEHOLDER}</code>.
						</li>
						<li>
							Claude connects from the internet, so the academy must be deployed: a
							localhost address won't work.
						</li>
					</ol>
				) : client === "other" ? (
					<div className="flex flex-col gap-1.5">
						<span className="text-[13px] text-muted-foreground">
							Most apps take this in their MCP settings file. Some name the fields
							differently, so check the app's own docs.
						</span>
						<Snippet name="the MCP settings" text={config} />
					</div>
				) : (
					<div className="flex flex-col gap-1.5">
						<Snippet
							name="the example request"
							text={`curl ${apiUrl}/courses -H "Authorization: Bearer ${PLACEHOLDER}"`}
						/>
						<span className="text-[13px] text-muted-foreground">
							Every endpoint is described in{" "}
							<a href={`${apiUrl}/openapi.json`} target="_blank" rel="noreferrer">
								openapi.json
							</a>
							.
						</span>
					</div>
				)}
			</div>
		</section>
	);
}

function Snippet({ text, name }: { text: string; name: string }) {
	return (
		<div className="flex min-w-0 items-start gap-2 rounded-lg border bg-zinc-50 p-2 ps-3">
			<pre className="m-0 min-w-0 flex-1 self-center overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs leading-relaxed">
				{text}
			</pre>
			<CopyButton text={text} name={name} />
		</div>
	);
}

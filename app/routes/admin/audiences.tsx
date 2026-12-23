import { type Locale, localeName } from "@locales/index";
import { audienceList } from "@server/api/growth";
import { getAppContext } from "@server/context";
import { can } from "@server/lib/permissions";
import type { Destination, Rule } from "@server/services/audiences";
import { listCourses } from "@server/services/catalog";
import { Check, Copy, Download, Plus, RefreshCw, Send, Trash2, Webhook, X } from "lucide-react";
import { useEffect, useState } from "react";
import { data, useRevalidator, useSearchParams } from "react-router";
import { toast } from "sonner";
import { buttonClass, EmptyState, PageTitle, Pill } from "@/components/admin/bits";
import { AdminHeader } from "@/components/admin/shell";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/audiences";

export async function loader({ context }: Route.LoaderArgs) {
	const { db, session, site } = getAppContext(context);
	if (
		!can(session?.user.role, "audiences.manage") &&
		!can(session?.user.role, "exports.download")
	)
		throw data(null, { status: 403 });
	const [list, courses] = await Promise.all([audienceList(db), listCourses(db, "en")]);
	return {
		...list,
		courses: courses.map((c) => ({ id: c.id, title: c.title })),
		locales: site.locales as string[],
		canManage: can(session?.user.role, "audiences.manage"),
		canExport: can(session?.user.role, "exports.download"),
	};
}

export function meta() {
	return [{ title: "Audiences · Admin" }];
}

type Data = Route.ComponentProps["loaderData"];
type AudienceRow = Data["audiences"][number];

const DEST_LABEL: Record<Destination, string> = {
	webhook: "Webhook",
	n8n: "n8n",
	zapier: "Zapier",
	make: "Make",
	csv: "CSV only",
};

const RULE_LABEL: Record<Rule["type"], string> = {
	progress: "Progress",
	lastWatched: "Last watched",
	finished: "Finished a course",
	exam: "Exam",
	certificate: "Certificate",
	source: "Came from",
	videos: "Videos watched",
	minutes: "Minutes watched",
	signedUp: "Signed up",
	language: "Language",
	canEmail: "Can email",
};

const DEFAULT_RULE: Record<Rule["type"], Rule> = {
	progress: { type: "progress", courseId: null, min: 10, max: 90 },
	lastWatched: { type: "lastWatched", op: "more", days: 7 },
	finished: { type: "finished", courseId: null, op: "any", days: 2 },
	exam: { type: "exam", courseId: null, passed: false },
	certificate: { type: "certificate", courseId: null },
	source: { type: "source", value: "call" },
	videos: { type: "videos", op: "atLeast", n: 2 },
	minutes: { type: "minutes", op: "atMost", n: 0 },
	signedUp: { type: "signedUp", op: "more", days: 1 },
	language: { type: "language", value: "en" },
	canEmail: { type: "canEmail" },
};

const field = "h-8 rounded-md border bg-white px-2 text-sm";

function langName(code: string) {
	try {
		return localeName(code as Locale) ?? code;
	} catch {
		return code;
	}
}

function RuleRow({
	rule,
	courses,
	locales,
	onChange,
	onRemove,
	first,
}: {
	rule: Rule;
	courses: Data["courses"];
	locales: string[];
	onChange: (r: Rule) => void;
	onRemove: () => void;
	first: boolean;
}) {
	const courseSelect = (value: string | null, set: (v: string | null) => void) => (
		<select
			aria-label="Course"
			value={value ?? ""}
			onChange={(e) => set(e.target.value || null)}
			className={cn(field, "max-w-[200px]")}
		>
			<option value="">any course</option>
			{courses.map((c) => (
				<option key={c.id} value={c.id}>
					{c.title}
				</option>
			))}
		</select>
	);
	const numberInput = (value: number, set: (n: number) => void, label: string, max = 100000) => (
		<input
			aria-label={label}
			type="number"
			min={0}
			max={max}
			value={value}
			onChange={(e) => set(Number(e.target.value))}
			className={cn(field, "w-20")}
		/>
	);
	let body: React.ReactNode = null;
	switch (rule.type) {
		case "progress":
			body = (
				<>
					<span>is between</span>
					{numberInput(
						rule.min,
						(min) => onChange({ ...rule, min }),
						"From percent",
						100,
					)}
					<span>% and</span>
					{numberInput(rule.max, (max) => onChange({ ...rule, max }), "To percent", 100)}
					<span>% in</span>
					{courseSelect(rule.courseId, (courseId) => onChange({ ...rule, courseId }))}
				</>
			);
			break;
		case "lastWatched":
		case "signedUp":
			body = (
				<>
					<select
						aria-label="More or less"
						value={rule.op}
						onChange={(e) =>
							onChange({ ...rule, op: e.target.value as "more" | "less" })
						}
						className={field}
					>
						<option value="more">more than</option>
						<option value="less">less than</option>
					</select>
					{numberInput(rule.days, (days) => onChange({ ...rule, days }), "Days", 3650)}
					<span>days ago</span>
				</>
			);
			break;
		case "finished":
			body = (
				<>
					{courseSelect(rule.courseId, (courseId) => onChange({ ...rule, courseId }))}
					<select
						aria-label="When"
						value={rule.op}
						onChange={(e) =>
							onChange({ ...rule, op: e.target.value as "any" | "more" | "less" })
						}
						className={field}
					>
						<option value="any">at any time</option>
						<option value="more">more than</option>
						<option value="less">less than</option>
					</select>
					{rule.op !== "any" ? (
						<>
							{numberInput(
								rule.days,
								(days) => onChange({ ...rule, days }),
								"Days",
								3650,
							)}
							<span>days ago</span>
						</>
					) : null}
				</>
			);
			break;
		case "exam":
			body = (
				<>
					<select
						aria-label="Passed"
						value={rule.passed ? "yes" : "no"}
						onChange={(e) => onChange({ ...rule, passed: e.target.value === "yes" })}
						className={field}
					>
						<option value="yes">is passed</option>
						<option value="no">is not passed</option>
					</select>
					<span>in</span>
					{courseSelect(rule.courseId, (courseId) => onChange({ ...rule, courseId }))}
				</>
			);
			break;
		case "certificate":
			body = (
				<>
					<span>is valid, in</span>
					{courseSelect(rule.courseId, (courseId) => onChange({ ...rule, courseId }))}
				</>
			);
			break;
		case "source":
			body = (
				<>
					<span>is</span>
					<select
						aria-label="Source"
						value={rule.value}
						onChange={(e) => onChange({ ...rule, value: e.target.value as "website" })}
						className={field}
					>
						<option value="call">Booked a call</option>
						<option value="website">Website</option>
						<option value="invite">Invited</option>
						<option value="link">Share link</option>
					</select>
				</>
			);
			break;
		case "videos":
		case "minutes":
			body = (
				<>
					<select
						aria-label="At least or at most"
						value={rule.op}
						onChange={(e) =>
							onChange({ ...rule, op: e.target.value as "atLeast" | "atMost" })
						}
						className={field}
					>
						<option value="atLeast">at least</option>
						<option value="atMost">at most</option>
					</select>
					{numberInput(rule.n, (n) => onChange({ ...rule, n }), "Number")}
				</>
			);
			break;
		case "language":
			body = (
				<>
					<span>is</span>
					<select
						aria-label="Language"
						value={rule.value}
						onChange={(e) => onChange({ ...rule, value: e.target.value })}
						className={field}
					>
						{locales.map((l) => (
							<option key={l} value={l}>
								{langName(l)}
							</option>
						))}
					</select>
				</>
			);
			break;
		case "canEmail":
			body = <span>opted in to course emails</span>;
			break;
	}
	return (
		<li className="flex flex-wrap items-center gap-2 text-sm">
			<span className="w-8 text-xs text-muted-foreground">{first ? "" : "and"}</span>
			<select
				aria-label="Rule"
				value={rule.type}
				onChange={(e) => onChange(DEFAULT_RULE[e.target.value as Rule["type"]])}
				className={cn(field, "font-medium")}
			>
				{(Object.keys(RULE_LABEL) as Rule["type"][]).map((t) => (
					<option key={t} value={t}>
						{RULE_LABEL[t]}
					</option>
				))}
			</select>
			{body}
			<button
				type="button"
				onClick={onRemove}
				aria-label="Remove rule"
				className="ms-auto flex size-8 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-100"
			>
				<X className="size-4" aria-hidden="true" />
			</button>
		</li>
	);
}

function AudienceEditor({ d, audience }: { d: Data; audience: AudienceRow }) {
	const revalidator = useRevalidator();
	const [name, setName] = useState(audience.name);
	const [description, setDescription] = useState(audience.description ?? "");
	const [rules, setRules] = useState<Rule[]>(audience.rules as Rule[]);
	const [destination, setDestination] = useState<Destination>(audience.destination);
	const [url, setUrl] = useState(audience.destinationUrl ?? "");
	const [counts, setCounts] = useState({
		people: audience.people,
		emailable: audience.emailable,
	});
	const [busy, setBusy] = useState(false);
	const dirty =
		name !== audience.name ||
		description !== (audience.description ?? "") ||
		JSON.stringify(rules) !== JSON.stringify(audience.rules) ||
		destination !== audience.destination ||
		url !== (audience.destinationUrl ?? "");
	useEffect(() => {
		const timer = setTimeout(async () => {
			try {
				const res = await api<{ people: number; emailable: number }>(
					"/admin/audiences/preview",
					{ body: { rules } },
				);
				setCounts({ people: res.people, emailable: res.emailable });
			} catch {}
		}, 300);
		return () => clearTimeout(timer);
	}, [rules]);

	async function save() {
		setBusy(true);
		try {
			await api(`/admin/audiences/${audience.id}`, {
				method: "PUT",
				body: { name, description, rules, destination, destinationUrl: url },
			});
			toast.success("Audience saved");
			await revalidator.revalidate();
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "bad_url"
					? "The webhook URL must start with https://"
					: "Couldn't save the audience.",
			);
		} finally {
			setBusy(false);
		}
	}
	async function sendNow() {
		try {
			await api(`/admin/audiences/${audience.id}/send`, { body: {} });
			toast.success("Queued. It's sent within a minute, and again every hour.");
			setTimeout(() => revalidator.revalidate(), 4000);
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "not_connected"
					? "Save a webhook URL first."
					: "Couldn't queue the send.",
			);
		}
	}
	async function remove() {
		if (
			!window.confirm(
				`Delete “${audience.name}”? Tools stop getting it. Learners aren't affected.`,
			)
		)
			return;
		await api(`/admin/audiences/${audience.id}`, { method: "DELETE" });
		toast.success("Audience deleted");
		await revalidator.revalidate();
	}
	async function rotate() {
		await api(`/admin/audiences/${audience.id}/secret`, { body: {} });
		toast.success("New signing secret made. Update it in your tool.");
		await revalidator.revalidate();
	}
	const last = audience.lastSend;
	return (
		<section
			aria-label={audience.name}
			className="flex flex-[1_1_380px] flex-col gap-4 rounded-xl border p-5"
		>
			<div className="flex flex-col gap-2">
				<Input
					aria-label="Name"
					value={name}
					onChange={(e) => setName(e.target.value)}
					disabled={!d.canManage}
					className="h-9 text-base font-semibold"
				/>
				<Input
					aria-label="What it's for"
					value={description}
					onChange={(e) => setDescription(e.target.value)}
					disabled={!d.canManage}
					placeholder="What it's for"
					className="h-8 text-sm"
				/>
			</div>
			<div className="flex flex-col gap-2">
				<span className="text-sm font-medium">People where</span>
				<ul className="m-0 flex list-none flex-col gap-2 p-0">
					{rules.map((r, i) => (
						<RuleRow
							// biome-ignore lint/suspicious/noArrayIndexKey: rules are edited in place, in order.
							key={i}
							rule={r}
							first={i === 0}
							courses={d.courses}
							locales={d.locales}
							onChange={(next) => setRules(rules.map((x, j) => (j === i ? next : x)))}
							onRemove={() => setRules(rules.filter((_, j) => j !== i))}
						/>
					))}
				</ul>
				{rules.length ? null : (
					<p className="m-0 text-sm text-muted-foreground">
						No rules: everyone is in it.
					</p>
				)}
				{d.canManage && rules.length < 12 ? (
					<button
						type="button"
						onClick={() => setRules([...rules, DEFAULT_RULE.progress])}
						className={cn(buttonClass.ghost, "h-8 self-start text-[13px]")}
					>
						<Plus className="size-4" aria-hidden="true" />
						Add rule
					</button>
				) : null}
			</div>
			<div className="flex flex-wrap gap-6 rounded-lg bg-zinc-50 px-4 py-3">
				<span className="flex flex-col">
					<span className="text-xl font-semibold">
						{counts.people.toLocaleString("en")}
					</span>
					<span className="text-xs text-muted-foreground">people</span>
				</span>
				<span className="flex flex-col">
					<span className="text-xl font-semibold">
						{counts.emailable.toLocaleString("en")}
					</span>
					<span className="text-xs text-muted-foreground">can email</span>
				</span>
			</div>
			<div className="flex flex-col gap-2">
				<span className="text-sm font-medium">Send to</span>
				<div className="flex flex-wrap gap-2">
					<select
						aria-label="Destination"
						value={destination}
						onChange={(e) => setDestination(e.target.value as Destination)}
						disabled={!d.canManage}
						className={cn(field, "h-9")}
					>
						{(Object.keys(DEST_LABEL) as Destination[]).map((k) => (
							<option key={k} value={k}>
								{DEST_LABEL[k]}
							</option>
						))}
					</select>
					{destination !== "csv" ? (
						<Input
							aria-label="Webhook URL"
							value={url}
							onChange={(e) => setUrl(e.target.value)}
							disabled={!d.canManage}
							placeholder="https://…"
							className="h-9 min-w-0 flex-1 font-mono text-xs"
						/>
					) : null}
				</div>
				{destination !== "csv" && audience.signingSecret ? (
					<span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
						Signed with{" "}
						<code className="rounded bg-zinc-100 px-1">
							X-Academy-Signature: sha256=…
						</code>{" "}
						using
						<button
							type="button"
							onClick={async () => {
								await navigator.clipboard.writeText(audience.signingSecret!);
								toast.success("Secret copied");
							}}
							className="inline-flex items-center gap-1 font-medium text-foreground"
						>
							<Copy className="size-3" aria-hidden="true" />
							the secret
						</button>
						{d.canManage ? (
							<button
								type="button"
								onClick={rotate}
								className="inline-flex items-center gap-1 font-medium text-foreground"
							>
								<RefreshCw className="size-3" aria-hidden="true" />
								New secret
							</button>
						) : null}
					</span>
				) : null}
				{last ? (
					<span
						className={cn(
							"text-xs",
							last.status === "failed" ? "text-red-700" : "text-muted-foreground",
						)}
					>
						Last send{" "}
						{new Intl.DateTimeFormat("en", {
							day: "numeric",
							month: "short",
							hour: "numeric",
							minute: "2-digit",
							timeZone: "UTC",
							timeZoneName: "short",
						}).format(last.at)}
						:{" "}
						{last.status === "sent"
							? `${last.count} people, ${last.added} joined, ${last.removed} left`
							: last.status === "failed"
								? `failed (${last.error ?? last.httpStatus}). The queue tries again.`
								: "queued"}
					</span>
				) : null}
			</div>
			<div className="flex flex-wrap items-center gap-2 border-t pt-4">
				{d.canManage ? (
					<button
						type="button"
						onClick={save}
						disabled={!dirty || busy || !name.trim()}
						className={buttonClass.primary}
					>
						Save
					</button>
				) : null}
				{d.canManage && audience.destination !== "csv" && audience.destinationUrl ? (
					<button
						type="button"
						onClick={sendNow}
						disabled={dirty}
						className={buttonClass.outline}
					>
						<Send className="size-4" aria-hidden="true" />
						Send to {DEST_LABEL[audience.destination]} now
					</button>
				) : null}
				{d.canExport ? (
					<a
						href={`/api/admin/audiences/${audience.id}/people.csv`}
						className={buttonClass.outline}
					>
						<Download className="size-4" aria-hidden="true" />
						Export CSV
					</a>
				) : null}
				{d.canManage ? (
					<button
						type="button"
						onClick={remove}
						aria-label="Delete audience"
						className={cn(buttonClass.ghost, "ms-auto text-red-700 hover:bg-red-50")}
					>
						<Trash2 className="size-4" aria-hidden="true" />
					</button>
				) : null}
			</div>
			<p className="m-0 text-xs text-muted-foreground">
				People join and leave the audience as they watch. Lists are sent again every hour,
				with who joined and who left.
			</p>
		</section>
	);
}

const TOOLS: { id: Destination; name: string; steps: string[] }[] = [
	{
		id: "webhook",
		name: "Webhook",
		steps: [
			"Any tool that takes a JSON POST.",
			"Paste its URL as the audience's webhook URL and save.",
			"Check X-Academy-Signature (HMAC-SHA256 of the body with the audience's secret) to know it came from your academy.",
		],
	},
	{
		id: "n8n",
		name: "n8n",
		steps: [
			"Add a Webhook node, method POST, and copy its Production URL.",
			"Paste it as the audience's webhook URL, pick n8n and save.",
			"Activate the workflow. Each hour the node gets the list, with who joined and who left.",
		],
	},
	{
		id: "zapier",
		name: "Zapier",
		steps: [
			"Make a Zap with “Webhooks by Zapier” › Catch Hook, and copy its URL.",
			"Paste it as the audience's webhook URL, pick Zapier and save.",
			"Use “Send now” once so Zapier sees a sample.",
		],
	},
	{
		id: "make",
		name: "Make",
		steps: [
			"Add a Webhooks › Custom webhook module and copy its address.",
			"Paste it as the audience's webhook URL, pick Make and save.",
			"Use “Send now” once so Make learns the data structure.",
		],
	},
];

export default function Audiences({ loaderData: d }: Route.ComponentProps) {
	const revalidator = useRevalidator();
	const [params, setParams] = useSearchParams();
	const [creating, setCreating] = useState(false);
	const [help, setHelp] = useState<(typeof TOOLS)[number] | null>(null);
	const selected = d.audiences.find((a) => a.id === params.get("id")) ?? d.audiences[0] ?? null;
	const [hookUrl, setHookUrl] = useState(d.eventsWebhook.url);
	const [hookOn, setHookOn] = useState(d.eventsWebhook.enabled);

	async function starters() {
		const res = await api<{ added: number }>("/admin/audiences/starters", { body: {} });
		toast.success(`Added ${res.added} audiences to start from`);
		await revalidator.revalidate();
	}
	async function saveHook(enabled: boolean) {
		try {
			await api("/admin/events-webhook", { method: "PUT", body: { url: hookUrl, enabled } });
			setHookOn(enabled && !!hookUrl);
			toast.success(enabled ? "Events go to this webhook every hour" : "Saved");
			await revalidator.revalidate();
		} catch {
			toast.error("The URL must start with https://");
		}
	}

	return (
		<>
			<AdminHeader
				crumbs={[{ label: "Audiences" }]}
				actions={
					d.canManage ? (
						<button
							type="button"
							onClick={() => setCreating(true)}
							className={buttonClass.primary}
						>
							<Plus className="size-4" aria-hidden="true" />
							New audience
						</button>
					) : null
				}
			/>
			<main className="flex flex-col gap-6 px-8 pt-7 pb-12 max-sm:px-4">
				<PageTitle
					title="Audiences"
					sub="Groups of learners built from what they watched, finished and passed. Send them to your email tool for reminders, nurture series and course launches."
				/>
				<p className="m-0 rounded-lg border border-info-line bg-info-soft px-4 py-3 text-sm text-info">
					{d.optedIn.toLocaleString("en")} of {d.learners.toLocaleString("en")} learners
					opted in to course emails. Only they're marked “Can email” and sent to tools.
					Everyone else stays in audiences for reporting.
				</p>
				{d.audiences.length ? (
					<div className="flex flex-wrap items-start gap-6">
						<div className="min-w-0 flex-[999_1_480px] overflow-x-auto rounded-xl border">
							<table className="w-full border-separate border-spacing-0 text-sm">
								<thead>
									<tr className="text-left text-muted-foreground">
										{["Audience", "People", "Can email", "Sent to"].map((h) => (
											<th
												key={h}
												className="h-10 border-b px-4 font-medium whitespace-nowrap"
											>
												{h}
											</th>
										))}
									</tr>
								</thead>
								<tbody>
									{d.audiences.map((a, i) => {
										const on = selected?.id === a.id;
										const cell = cn(
											"px-4 py-3 align-middle",
											i < d.audiences.length - 1 && "border-b",
										);
										const connected =
											a.destination !== "csv" && a.destinationUrl;
										return (
											<tr key={a.id} className={cn(on && "bg-zinc-50")}>
												<th
													scope="row"
													className={cn(cell, "text-left font-normal")}
												>
													<button
														type="button"
														aria-pressed={on}
														onClick={() =>
															setParams(
																{ id: a.id },
																{ preventScrollReset: true },
															)
														}
														className="flex flex-col text-left"
													>
														<span className="font-medium">
															{a.name}
														</span>
														{a.description ? (
															<span className="text-xs text-muted-foreground">
																{a.description}
															</span>
														) : null}
													</button>
												</th>
												<td className={cell}>
													{a.people.toLocaleString("en")}
												</td>
												<td className={cell}>
													{a.emailable.toLocaleString("en")}
												</td>
												<td className={cell}>
													{connected ? (
														<span className="flex items-center gap-1.5">
															{a.lastStatus?.startsWith("failed") ? (
																<Pill tone="error">Failing</Pill>
															) : (
																<Webhook
																	className="size-3.5 text-success"
																	aria-hidden="true"
																/>
															)}
															{DEST_LABEL[a.destination]}
														</span>
													) : (
														<span className="text-muted-foreground">
															Not sent
														</span>
													)}
												</td>
											</tr>
										);
									})}
								</tbody>
							</table>
						</div>
						{selected ? (
							<AudienceEditor
								key={
									selected.id +
									JSON.stringify(selected.rules) +
									selected.destinationUrl
								}
								d={d}
								audience={selected}
							/>
						) : null}
					</div>
				) : (
					<EmptyState title="No audiences yet">
						<div className="flex flex-col items-center gap-3">
							<span>
								Make one from scratch, or start from the usual ones: stopped
								mid-course, finished but not certified, certified, watched before
								their call, and never watched.
							</span>
							{d.canManage ? (
								<button
									type="button"
									onClick={starters}
									className={buttonClass.outline}
								>
									Add starter audiences
								</button>
							) : null}
						</div>
					</EmptyState>
				)}

				<section className="flex flex-col gap-3">
					<div className="flex flex-col gap-0.5">
						<h2 className="m-0 text-base font-semibold">Where audiences go</h2>
						<p className="m-0 text-sm text-muted-foreground">
							Send them to any email or automation tool through a webhook, n8n, Zapier
							or Make. Or export a CSV.
						</p>
					</div>
					<div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3">
						{TOOLS.map((t) => {
							const n = d.audiences.filter(
								(a) => a.destination === t.id && a.destinationUrl,
							).length;
							return (
								<div
									key={t.id}
									className="flex flex-col gap-2 rounded-xl border p-4"
								>
									<span className="font-medium">{t.name}</span>
									<span className="text-xs text-muted-foreground">
										{n
											? `Connected · ${n} audience${n === 1 ? "" : "s"}`
											: "Not connected"}
									</span>
									<button
										type="button"
										onClick={() => setHelp(t)}
										className={cn(
											buttonClass.outline,
											"h-8 self-start text-[13px]",
										)}
									>
										{n ? "How it works" : "Connect"}
									</button>
								</div>
							);
						})}
					</div>
				</section>

				<section className="flex flex-col gap-3">
					<div className="flex flex-col gap-0.5">
						<h2 className="m-0 text-base font-semibold">What we track</h2>
						<p className="m-0 text-sm text-muted-foreground">
							Sent to a webhook every hour as events, with the learner's email, so you
							can trigger your own flows.
						</p>
					</div>
					<div className="overflow-x-auto rounded-xl border">
						<table className="w-full border-separate border-spacing-0 text-sm">
							<thead>
								<tr className="text-left text-muted-foreground">
									<th className="h-10 border-b px-4 font-medium">Event</th>
									<th className="h-10 border-b px-4 font-medium">When</th>
									<th className="h-10 border-b px-4 text-right font-medium whitespace-nowrap">
										Last 30 days
									</th>
								</tr>
							</thead>
							<tbody>
								{d.events.map((e, i) => (
									<tr key={e.type}>
										<td
											className={cn(
												"px-4 py-2.5 font-mono text-xs",
												i < d.events.length - 1 && "border-b",
											)}
										>
											{e.type}
										</td>
										<td
											className={cn(
												"px-4 py-2.5",
												i < d.events.length - 1 && "border-b",
											)}
										>
											{e.when}
										</td>
										<td
											className={cn(
												"px-4 py-2.5 text-right",
												i < d.events.length - 1 && "border-b",
											)}
										>
											{e.count.toLocaleString("en")}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
					{d.canManage ? (
						<div className="flex flex-wrap items-center gap-3 rounded-xl border p-4">
							<label className="flex min-w-0 flex-[1_1_320px] flex-col gap-1.5">
								<span className="text-sm font-medium">Send events to</span>
								<Input
									value={hookUrl}
									onChange={(e) => setHookUrl(e.target.value)}
									placeholder="https://… (an n8n, Zapier or Make webhook)"
									className="h-9 font-mono text-xs"
								/>
							</label>
							<label className="flex items-center gap-2 self-end text-sm">
								<Switch
									checked={hookOn}
									onCheckedChange={(on) => saveHook(on)}
									disabled={!hookUrl}
								/>
								{hookOn ? "On" : "Off"}
							</label>
							<button
								type="button"
								onClick={() => saveHook(hookOn)}
								className={cn(buttonClass.outline, "self-end")}
							>
								Save
							</button>
							{d.eventsWebhook.secret ? (
								<button
									type="button"
									onClick={async () => {
										await navigator.clipboard.writeText(d.eventsWebhook.secret);
										toast.success("Secret copied");
									}}
									className={cn(buttonClass.ghost, "self-end text-[13px]")}
								>
									<Copy className="size-3.5" aria-hidden="true" />
									Signing secret
								</button>
							) : null}
						</div>
					) : null}
				</section>
			</main>
			{creating ? (
				<NewAudience
					onClose={() => setCreating(false)}
					onCreated={(id) => setParams({ id })}
				/>
			) : null}
			<Dialog open={!!help} onOpenChange={(open) => !open && setHelp(null)}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>Send audiences to {help?.name}</DialogTitle>
						<DialogDescription>
							Each audience has its own URL. Lists go out every hour through the job
							queue, which retries when the tool doesn't answer.
						</DialogDescription>
					</DialogHeader>
					<ol className="m-0 flex flex-col gap-2 ps-5 text-sm">
						{help?.steps.map((s) => (
							<li key={s}>{s}</li>
						))}
					</ol>
					<DialogFooter>
						<button
							type="button"
							onClick={() => setHelp(null)}
							className={buttonClass.primary}
						>
							<Check className="size-4" aria-hidden="true" />
							Got it
						</button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

function NewAudience({
	onClose,
	onCreated,
}: {
	onClose: () => void;
	onCreated: (id: string) => void;
}) {
	const revalidator = useRevalidator();
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	async function create() {
		setBusy(true);
		try {
			const res = await api<{ id: string }>("/admin/audiences", {
				body: { name, rules: [DEFAULT_RULE.progress] },
			});
			await revalidator.revalidate();
			onCreated(res.id);
			onClose();
		} catch {
			toast.error("Couldn't make the audience.");
		} finally {
			setBusy(false);
		}
	}
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>New audience</DialogTitle>
					<DialogDescription>
						Name it, then pick its rules and where it goes.
					</DialogDescription>
				</DialogHeader>
				<label className="flex flex-col gap-1.5">
					<span className="text-sm font-medium">Name</span>
					<Input
						value={name}
						onChange={(e) => setName(e.target.value)}
						placeholder="Stopped mid-course"
						autoFocus
						className="h-9"
					/>
				</label>
				<DialogFooter>
					<button type="button" onClick={onClose} className={buttonClass.ghost}>
						Cancel
					</button>
					<button
						type="button"
						onClick={create}
						disabled={busy || !name.trim()}
						className={buttonClass.primary}
					>
						Create
					</button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

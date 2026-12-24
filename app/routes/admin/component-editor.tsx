import { type Locale, localeDir, localeName } from "@locales/index";
import { getAppContext } from "@server/context";
import { COMPONENT_FIELD_TYPES, type ComponentField } from "@server/lib/page-model";
import { can } from "@server/lib/permissions";
import { fillTemplate } from "@server/lib/sandbox";
import { getSetting } from "@server/lib/settings";
import { frameVars } from "@server/lib/theme";
import { builderData } from "@server/services/builder";
import { componentReach, componentUsage, getComponent } from "@server/services/components";
import { ensureBuiltinPage } from "@server/services/pages";
import { readTheme } from "@server/services/theme";
import {
	ArrowLeft,
	Check,
	Copy,
	Loader2,
	Lock,
	Moon,
	Plus,
	ShieldCheck,
	Sun,
	Trash2,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { data, Link, useNavigate } from "react-router";
import { toast } from "sonner";
import { inputClass, Segmented, savedMessage, saveLabel } from "@/components/admin/editor-bits";
import { FieldInput } from "@/components/admin/field-input";
import { LeaveDialog, useLeaveGuard } from "@/components/admin/leave-guard";
import { PageBuilder } from "@/components/admin/page-builder";
import { CodeFrame } from "@/components/code-frame";
import { Switch } from "@/components/ui/switch";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/component-editor";

export async function loader({ params, context }: Route.LoaderArgs) {
	const { db, session, site } = getAppContext(context);
	const role = session?.user.role ?? null;
	if (!can(role, "pages.edit")) throw data(null, { status: 403 });
	const component = await getComponent(db, params.componentId);
	if (!component) throw data(null, { status: 404 });
	const usedOn = (await componentUsage(db)).get(component.id)?.length ?? 0;
	const reach = await componentReach(db, component.id);
	const locales = site.locales as Locale[];
	const defaultLocale = site.defaultLocale as Locale;
	if (component.kind === "section") {
		const [extra, home] = await Promise.all([
			builderData(db, defaultLocale),
			ensureBuiltinPage(db, "@home"),
		]);
		return {
			kind: "section" as const,
			component,
			usedOn,
			reach,
			homeId: home.id,
			locales,
			defaultLocale,
			canCode: can(role, "components.edit"),
			...extra,
		};
	}
	if (!can(role, "components.edit")) throw data(null, { status: 403 });
	const theme = await readTheme(db);
	const extra = await builderData(db, defaultLocale);
	return {
		kind: "code" as const,
		component,
		usedOn,
		reach,
		repo: component.id.startsWith("repo:"),
		locales,
		defaultLocale,
		scripts: await getSetting(db, "components.scripts"),
		vars: frameVars(theme),
		darkVars: frameVars({ ...theme, mode: "dark", preset: "violet" }),
		pickers: extra.pickers,
	};
}

export function meta({ loaderData }: Route.MetaArgs) {
	return [
		{ title: `${loaderData?.component.name ?? "Component"} · Components` },
		{ name: "robots", content: "noindex" },
	];
}

export default function ComponentEditorRoute({ loaderData: d }: Route.ComponentProps) {
	if (d.kind === "section") {
		return (
			<PageBuilder
				key={d.component.id}
				target={{
					mode: "component",
					id: d.component.id,
					name: d.component.name,
					usedOn: d.usedOn,
					reach: d.reach,
					previewPageId: d.homeId,
				}}
				doc={{
					title: {},
					description: {},
					sections: d.component.section ? [d.component.section] : [],
				}}
				locales={d.locales}
				defaultLocale={d.defaultLocale}
				components={d.components}
				pickers={d.pickers}
				canCode={d.canCode}
			/>
		);
	}
	return <CodeEditor d={d} />;
}

type CodeData = Extract<Route.ComponentProps["loaderData"], { kind: "code" }>;

const TYPE_LABELS: Record<ComponentField["type"], string> = {
	text: "Text",
	longtext: "Long text",
	image: "Image",
	link: "Link",
	date: "Date",
	number: "Number",
	bool: "Yes/no",
	course: "Course",
	color: "Color",
};

/** Lines and a simple check: tags that open without closing. */
function htmlProblems(html: string): string[] {
	const stack: string[] = [];
	const voids = new Set([
		"br",
		"img",
		"hr",
		"input",
		"meta",
		"link",
		"source",
		"wbr",
		"area",
		"col",
		"embed",
		"track",
	]);
	const problems: string[] = [];
	for (const m of html
		.replace(/<!--[\s\S]*?-->/g, "")
		.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9-]*)[^>]*?(\/?)>/g)) {
		const tag = m[1].toLowerCase();
		if (voids.has(tag) || m[2] === "/") continue;
		if (m[0].startsWith("</")) {
			if (stack.at(-1) === tag) stack.pop();
			else problems.push(`</${tag}> doesn't match an open tag`);
		} else stack.push(tag);
	}
	for (const t of stack) problems.push(`<${t}> isn't closed`);
	return problems.slice(0, 3);
}

function CodeEditor({ d }: { d: CodeData }) {
	const navigate = useNavigate();
	const [name, setName] = useState(d.component.name);
	const [html, setHtml] = useState(d.component.html);
	const [css, setCss] = useState(d.component.css);
	const [fields, setFields] = useState<ComponentField[]>(d.component.fields);
	const [tab, setTab] = useState<"html" | "css" | "fields">("html");
	const [lang, setLang] = useState<Locale>(d.defaultLocale);
	const [dark, setDark] = useState(false);
	const [busy, setBusy] = useState(false);
	const [samples, setSamples] = useState<Record<string, Record<string, unknown>>>(() => {
		const out: Record<string, Record<string, unknown>> = { [d.defaultLocale]: {} };
		for (const f of d.component.fields)
			out[d.defaultLocale][f.key] = f.type === "link" ? "#" : f.label;
		return out;
	});
	const saved = useMemo(
		() =>
			JSON.stringify({
				name: d.component.name,
				html: d.component.html,
				css: d.component.css,
				fields: d.component.fields,
			}),
		[d.component],
	);
	const now = JSON.stringify({ name, html, css, fields });
	/** What was last sent: the server may tidy it, such as spaces around the name. */
	const [sent, setSent] = useState(saved);
	const dirty = now !== saved && now !== sent;
	const deleted = useRef(false);
	const blocker = useLeaveGuard(() => dirty && !deleted.current);
	const problems = useMemo(() => htmlProblems(html), [html]);
	const values = useMemo(() => {
		const out: Record<string, unknown> = {};
		for (const f of fields) {
			const mine = f.perLanguage ? samples[lang]?.[f.key] : samples[d.defaultLocale]?.[f.key];
			out[f.key] = mine ?? samples[d.defaultLocale]?.[f.key] ?? "";
		}
		return out;
	}, [fields, samples, lang, d.defaultLocale]);
	const missing =
		lang !== d.defaultLocale && fields.some((f) => f.perLanguage && !samples[lang]?.[f.key]);
	const usedLabel = `Used on ${d.usedOn} page${d.usedOn === 1 ? "" : "s"}`;

	async function save() {
		setBusy(true);
		try {
			const res = await api<{ pagesUpdated: number }>(`/admin/components/${d.component.id}`, {
				method: "PUT",
				body: { name, html, css, fields },
			});
			setSent(now);
			toast.success(savedMessage(res.pagesUpdated, d.reach.drafts));
			navigate(".", { replace: true });
		} catch {
			toast.error("Couldn't save the component.");
		} finally {
			setBusy(false);
		}
	}

	async function copyToLibrary() {
		setBusy(true);
		try {
			const res = await api<{ id: string }>("/admin/components", {
				method: "POST",
				body: { kind: "code", name: `${d.component.name} (copy)`, from: d.component.id },
			});
			navigate(`/admin/components/${res.id}`);
		} catch {
			toast.error("Couldn't copy the component.");
		} finally {
			setBusy(false);
		}
	}

	async function remove() {
		try {
			await api(`/admin/components/${d.component.id}`, { method: "DELETE" });
			deleted.current = true;
			toast.success("Component deleted.");
			navigate("/admin/settings/components");
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "in_use"
					? "Remove it from the pages that use it first."
					: "Couldn't delete the component.",
			);
		}
	}

	const source = tab === "css" ? css : html;
	const lines = source.split("\n").length;
	return (
		<div className="flex h-svh flex-col bg-zinc-50">
			<LeaveDialog blocker={blocker}>
				Your changes to this component will be lost.
			</LeaveDialog>
			<header className="flex h-14 shrink-0 items-center gap-3 border-b bg-white px-4">
				<Link
					to="/admin/settings/components"
					aria-label="Back to Components"
					className="flex size-8 items-center justify-center rounded-lg text-zinc-600 hover:bg-zinc-100"
				>
					<ArrowLeft className="size-4 rtl:rotate-180" aria-hidden="true" />
				</Link>
				{d.repo ? (
					<span className="text-[15px] font-semibold">{name}</span>
				) : (
					<input
						aria-label="Component name"
						value={name}
						onChange={(e) => setName(e.target.value)}
						className="h-8 w-56 rounded-md border border-transparent px-2 text-[15px] font-semibold hover:border-zinc-200 focus:border-zinc-300"
					/>
				)}
				<span className="rounded-md bg-zinc-900 px-2 py-0.5 text-xs font-medium text-zinc-50">
					Code
				</span>
				{d.repo ? (
					<span className="rounded-md border px-2 py-0.5 text-xs text-muted-foreground">
						From the repo · read only
					</span>
				) : null}
				<span className="text-xs text-muted-foreground">{usedLabel}</span>
				<span className="flex-1" />
				{d.repo ? (
					<button
						type="button"
						onClick={copyToLibrary}
						disabled={busy}
						className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-zinc-900 px-3 text-[13px] font-medium text-zinc-50 hover:bg-zinc-800 disabled:opacity-50"
					>
						<Copy className="size-3.5" aria-hidden="true" />
						Copy to your library
					</button>
				) : (
					<>
						{!d.usedOn ? (
							<button
								type="button"
								onClick={remove}
								className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-white px-3 text-[13px] font-medium text-red-700 hover:bg-red-50"
							>
								<Trash2 className="size-3.5" aria-hidden="true" />
								Delete
							</button>
						) : null}
						<button
							type="button"
							disabled={!dirty || busy}
							onClick={() => {
								setName(d.component.name);
								setHtml(d.component.html);
								setCss(d.component.css);
								setFields(d.component.fields);
							}}
							className="inline-flex h-8 items-center rounded-lg border bg-white px-3 text-[13px] font-medium hover:bg-zinc-50 disabled:opacity-50"
						>
							Discard
						</button>
						<button
							type="button"
							onClick={save}
							disabled={!dirty || busy}
							className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-zinc-900 px-3 text-[13px] font-medium text-zinc-50 hover:bg-zinc-800 disabled:opacity-50"
						>
							{busy ? (
								<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
							) : null}
							{saveLabel(d.reach.live)}
						</button>
					</>
				)}
			</header>
			<div className="flex min-h-0 flex-1 max-lg:flex-col">
				<section className="flex min-w-0 flex-1 flex-col border-e bg-white">
					<div className="flex items-center justify-between gap-3 border-b px-4 py-2.5">
						<Segmented
							label="Edit"
							value={tab}
							onChange={setTab}
							options={[
								{ value: "html", label: "HTML" },
								{ value: "css", label: "CSS" },
								{ value: "fields", label: `Fields · ${fields.length}` },
							]}
						/>
						{tab !== "fields" ? (
							<span
								className={cn(
									"flex items-center gap-1.5 text-xs",
									problems.length ? "text-amber-700" : "text-success",
								)}
							>
								{problems.length ? (
									problems[0]
								) : (
									<>
										<Check className="size-3.5" aria-hidden="true" />
										No errors
									</>
								)}
							</span>
						) : null}
					</div>
					{tab === "fields" ? (
						<div className="flex flex-col gap-3 overflow-y-auto p-4">
							<p className="m-0 text-[13px] text-muted-foreground">
								Fields are what editors fill in when they add this component to a
								page. Use them in the HTML as{" "}
								<code className="rounded bg-zinc-100 px-1 font-mono text-xs">
									{"{{ text }}"}
								</code>
								.
							</p>
							<div className="overflow-x-auto rounded-lg border">
								<table className="w-full min-w-[560px] text-sm">
									<thead>
										<tr className="h-9 border-b text-muted-foreground">
											<th className="px-3 text-start font-medium">Key</th>
											<th className="px-3 text-start font-medium">Label</th>
											<th className="px-3 text-start font-medium">Type</th>
											<th className="px-3 text-start font-medium">
												Per language
											</th>
											<th className="px-3 text-start font-medium">
												Required
											</th>
											<th className="w-10" />
										</tr>
									</thead>
									<tbody>
										{fields.map((f, i) => (
											<tr
												key={f.key + String(i)}
												className="border-b last:border-0"
											>
												<td className="px-3 py-2">
													<input
														aria-label="Key"
														disabled={d.repo}
														className={cn(
															inputClass,
															"h-8 font-mono text-xs",
														)}
														value={f.key}
														onChange={(e) =>
															setFields(
																fields.map((x, j) =>
																	j === i
																		? {
																				...x,
																				key: e.target.value.replace(
																					/[^a-zA-Z0-9_]/g,
																					"_",
																				),
																			}
																		: x,
																),
															)
														}
													/>
												</td>
												<td className="px-3 py-2">
													<input
														aria-label="Label"
														disabled={d.repo}
														className={cn(inputClass, "h-8")}
														value={f.label}
														onChange={(e) =>
															setFields(
																fields.map((x, j) =>
																	j === i
																		? {
																				...x,
																				label: e.target
																					.value,
																			}
																		: x,
																),
															)
														}
													/>
												</td>
												<td className="px-3 py-2">
													<select
														aria-label="Type"
														disabled={d.repo}
														className={cn(inputClass, "h-8")}
														value={f.type}
														onChange={(e) =>
															setFields(
																fields.map((x, j) =>
																	j === i
																		? {
																				...x,
																				type: e.target
																					.value as ComponentField["type"],
																			}
																		: x,
																),
															)
														}
													>
														{COMPONENT_FIELD_TYPES.map((t) => (
															<option key={t} value={t}>
																{TYPE_LABELS[t]}
															</option>
														))}
													</select>
												</td>
												<td className="px-3 py-2">
													<Switch
														aria-label="Per language"
														disabled={
															d.repo ||
															![
																"text",
																"longtext",
																"image",
																"link",
															].includes(f.type)
														}
														checked={f.perLanguage}
														onCheckedChange={(v) =>
															setFields(
																fields.map((x, j) =>
																	j === i
																		? { ...x, perLanguage: v }
																		: x,
																),
															)
														}
													/>
												</td>
												<td className="px-3 py-2">
													<Switch
														aria-label="Required"
														disabled={d.repo}
														checked={f.required}
														onCheckedChange={(v) =>
															setFields(
																fields.map((x, j) =>
																	j === i
																		? { ...x, required: v }
																		: x,
																),
															)
														}
													/>
												</td>
												<td className="px-2 py-2">
													{!d.repo ? (
														<button
															type="button"
															aria-label="Remove field"
															onClick={() =>
																setFields(
																	fields.filter(
																		(_, j) => j !== i,
																	),
																)
															}
															className="flex size-8 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-100"
														>
															<Trash2
																className="size-3.5"
																aria-hidden="true"
															/>
														</button>
													) : null}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
							{!d.repo ? (
								<button
									type="button"
									onClick={() =>
										setFields([
											...fields,
											{
												key: `field_${fields.length + 1}`,
												label: "New field",
												type: "text",
												perLanguage: true,
												required: false,
											},
										])
									}
									className="inline-flex h-8 items-center gap-1.5 self-start rounded-lg border px-3 text-[13px] font-medium hover:bg-zinc-50"
								>
									<Plus className="size-3.5" aria-hidden="true" />
									Add field
								</button>
							) : null}
							<p className="m-0 text-xs text-muted-foreground">
								Types: text, long text, image, link, date, number, yes/no, course,
								color. A date field called hide_after hides the component after that
								day.
							</p>
						</div>
					) : (
						<div className="flex min-h-0 flex-1 overflow-auto font-mono text-[13px] leading-6">
							<div
								aria-hidden="true"
								className="select-none border-e bg-zinc-50 px-3 py-3 text-end text-zinc-400"
							>
								{Array.from({ length: lines }, (_, i) => i + 1).map((n) => (
									<div key={n}>{n}</div>
								))}
							</div>
							<textarea
								aria-label={tab === "css" ? "CSS" : "HTML"}
								spellCheck={false}
								readOnly={d.repo}
								value={source}
								onChange={(e) =>
									tab === "css" ? setCss(e.target.value) : setHtml(e.target.value)
								}
								className="min-h-full flex-1 resize-none whitespace-pre bg-white px-3 py-3 outline-none"
								style={{ tabSize: 2 }}
								wrap="off"
							/>
						</div>
					)}
					<div className="flex items-center gap-2 border-t px-4 py-2.5 text-xs text-muted-foreground">
						<ShieldCheck className="size-4 text-success" aria-hidden="true" />
						<span className="font-medium text-foreground">Sandboxed</span>
						<span>
							HTML and CSS · Scripts{" "}
							{d.scripts ? "on (set by the Owner in System)" : "off"} · Uses your
							template's colors through CSS variables: var(--primary), var(--link),
							var(--radius-lg)
						</span>
					</div>
				</section>
				<section className="flex w-[480px] shrink-0 flex-col overflow-y-auto max-lg:w-full">
					<div className="flex flex-wrap items-center justify-between gap-2 border-b bg-white px-4 py-2.5">
						<span className="text-[13px] font-semibold">Preview</span>
						<span className="flex items-center gap-2">
							{d.locales.length > 1 ? (
								<Segmented
									size="sm"
									label="Language"
									value={lang}
									onChange={setLang}
									options={d.locales.map((l) => ({
										value: l,
										label: l.toUpperCase(),
										title: localeName(l),
									}))}
								/>
							) : null}
							<button
								type="button"
								onClick={() => setDark((v) => !v)}
								aria-pressed={dark}
								className="inline-flex h-7 items-center gap-1.5 rounded-md border bg-white px-2 text-xs font-medium hover:bg-zinc-50"
							>
								{dark ? (
									<Sun className="size-3.5" aria-hidden="true" />
								) : (
									<Moon className="size-3.5" aria-hidden="true" />
								)}
								{dark ? "Preview on a light page" : "Preview on a dark page"}
							</button>
						</span>
					</div>
					<div
						className={cn(
							"flex flex-col gap-2 p-5",
							dark ? "bg-[#09090B]" : "bg-zinc-50",
						)}
					>
						<span
							className={cn(
								"text-xs",
								dark ? "text-zinc-400" : "text-muted-foreground",
							)}
						>
							On a page with {dark ? "a dark" : "your"} template
						</span>
						<div className={cn("rounded-lg p-3", dark ? "bg-[#09090B]" : "bg-white")}>
							<CodeFrame
								html={fillTemplate(html, values, fields)}
								css={css}
								themeVars={dark ? d.darkVars : d.vars}
								scripts={d.scripts}
								title={`Preview of ${name}`}
							/>
						</div>
						{missing ? (
							<span className="text-xs text-amber-600">
								No {localeName(lang)} sample text yet. Shows{" "}
								{localeName(d.defaultLocale)}.
							</span>
						) : null}
					</div>
					<div className="flex flex-col gap-3 border-t bg-white p-4">
						<span className="flex items-center justify-between text-[13px] font-semibold">
							What editors fill in
							<span className="text-xs font-normal text-muted-foreground">
								Sample values
							</span>
						</span>
						{fields.map((f) => {
							const key = f.perLanguage ? lang : d.defaultLocale;
							return (
								<label
									key={f.key}
									htmlFor={`sample-${f.key}`}
									className="flex flex-col gap-1.5 text-[13px] font-medium"
								>
									<span>
										{f.label}
										{f.perLanguage ? ` · ${localeName(lang)}` : ""}
										{f.required ? (
											<span className="text-muted-foreground">
												{" "}
												· required
											</span>
										) : null}
									</span>
									<FieldInput
										id={`sample-${f.key}`}
										dir={f.perLanguage ? localeDir(lang) : undefined}
										field={{ ...f, type: f.type === "bool" ? "bool" : f.type }}
										value={samples[key]?.[f.key]}
										fallback={samples[d.defaultLocale]?.[f.key]}
										pickers={d.pickers}
										onChange={(v) =>
											setSamples((s) => ({
												...s,
												[key]: { ...(s[key] ?? {}), [f.key]: v },
											}))
										}
									/>
								</label>
							);
						})}
						{!fields.length ? (
							<span className="text-sm text-muted-foreground">
								No fields. Add some in the Fields tab.
							</span>
						) : null}
					</div>
					{d.repo ? (
						<p className="m-0 flex items-center gap-2 border-t bg-white px-4 py-3 text-xs text-muted-foreground">
							<Lock className="size-3.5" aria-hidden="true" />
							Repo components change in the repo's components/ folder. Copy it to
							change it here.
						</p>
					) : null}
				</section>
			</div>
		</div>
	);
}

import { LOCALES, type Locale, localeDir, localeName } from "@locales/index";
import { getAppContext } from "@server/context";
import { courseScope } from "@server/lib/course-access";
import { can } from "@server/lib/permissions";
import { getSettings } from "@server/lib/settings";
import { translationTable } from "@server/services/translations";
import { lessonsWithoutSpeech } from "@server/services/uploads";
import { Captions, Check, Globe } from "lucide-react";
import { useMemo, useState } from "react";
import { data, Link, useRevalidator } from "react-router";
import { toast } from "sonner";
import { buttonClass, PageTitle, Pill } from "@/components/admin/bits";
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
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/languages";

const ENGLISH: Record<string, string> = { en: "English", es: "Spanish", hi: "Hindi", he: "Hebrew" };

export async function loader({ context }: Route.LoaderArgs) {
	const { db, session, site } = getAppContext(context);
	if (!can(session?.user.role, "languages.edit")) throw data(null, { status: 403 });
	// Editors limited to some courses translate those; which languages the academy offers is
	// for people who can edit every course.
	const scope = courseScope(session?.user);
	const [all, settings, enabledRows, withoutSpeech] = await Promise.all([
		translationTable(db),
		getSettings(db, ["languages.fallback", "languages.options"]),
		db.query.languages.findMany(),
		lessonsWithoutSpeech(db),
	]);
	const enabled = enabledRows.length
		? enabledRows.filter((l) => l.enabled).map((l) => l.code)
		: [...LOCALES];
	return {
		table: scope ? all.filter((c) => scope.includes(c.id)) : all,
		academyWide: !scope,
		withoutSpeech,
		enabled,
		defaultLocale: site.defaultLocale,
		fallback: settings["languages.fallback"],
		options: settings["languages.options"],
	};
}

export function meta() {
	return [{ title: "Languages · Admin" }];
}

export default function LanguagesPage({ loaderData: d }: Route.ComponentProps) {
	const revalidator = useRevalidator();
	const [editing, setEditing] = useState<Locale | null>(null);
	const published = d.table.flatMap((c) => c.lessons.filter((l) => l.status === "published"));

	const coverage = useMemo(
		() =>
			Object.fromEntries(
				LOCALES.map((code) => {
					const audio = published.filter(
						(l) => l.originalLocale === code || l.audio.includes(code),
					).length;
					const captions = published.filter((l) => l.captions.includes(code)).length;
					const titles =
						d.table.filter((c) => c.titles[code]?.title).length +
						d.table.flatMap((c) => c.lessons).filter((l) => l.titles[code]?.title)
							.length;
					const total = d.table.length + d.table.flatMap((c) => c.lessons).length;
					return [code, { audio, captions, titles, total }];
				}),
			),
		[d.table, published],
	);

	const missing = published.flatMap((l) => {
		if (d.withoutSpeech.includes(l.id)) return [];
		const course = d.table.find((c) => c.lessons.some((x) => x.id === l.id))!;
		const title = l.titles[l.originalLocale]?.title || l.folder || "Video";
		const files = d.enabled
			.filter((code) => code !== l.originalLocale && !l.captions.includes(code))
			.map((code) => `${code}.vtt`);
		const required = !l.captions.includes(l.originalLocale)
			? [`captions/${l.originalLocale}.vtt (original)`]
			: [];
		const all = [...required, ...files];
		return all.length
			? [
					{
						id: l.id,
						courseId: course.id,
						title,
						folder: l.folder,
						uploadId: l.uploadId,
						files: all,
					},
				]
			: [];
	});

	async function saveLanguages(enabled: string[], defaultLocale: string) {
		try {
			await api("/admin/languages", { method: "PUT", body: { enabled, defaultLocale } });
			toast.success("Languages saved");
			await revalidator.revalidate();
		} catch {
			toast.error("Couldn't save the languages.");
		}
	}

	async function saveSettings(body: Record<string, unknown>) {
		try {
			await api("/admin/languages/settings", { method: "PUT", body });
			await revalidator.revalidate();
		} catch {
			toast.error("Couldn't save.");
		}
	}

	return (
		<>
			<AdminHeader crumbs={[{ label: "Languages" }]} />
			<main className="flex flex-col gap-6 px-8 pb-12 pt-7 max-sm:px-4">
				<PageTitle
					title="Languages"
					sub="Turn on the languages learners can choose. A video plays in a language when its folder has audio or captions for it. Nothing is translated automatically."
				/>
				{d.academyWide ? null : (
					<p className="m-0 rounded-lg border bg-zinc-50 px-3.5 py-2.5 text-[13px] text-muted-foreground">
						You can translate the titles of your courses. Which languages the academy
						offers, and what learners see when one is missing, are set by the Owner,
						Admins and Editors of all courses.
					</p>
				)}

				<div className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-4">
					{LOCALES.map((code) => {
						const on = d.enabled.includes(code);
						const c = coverage[code];
						const total = published.length || 1;
						return (
							<div
								key={code}
								className={cn(
									"flex flex-col gap-3 rounded-xl border p-4",
									!on && "bg-zinc-50",
								)}
							>
								<div className="flex items-center justify-between">
									<span className="flex flex-col">
										<span
											className="self-start font-semibold"
											dir={localeDir(code)}
										>
											{localeName(code)}
										</span>
										<span className="text-xs text-muted-foreground">
											{ENGLISH[code]}
										</span>
									</span>
									<Pill tone={on ? "ok" : "off"}>{on ? "On" : "Off"}</Pill>
								</div>
								{[
									["Audio", c.audio],
									["Captions", c.captions],
								].map(([label, n]) => (
									<div
										key={label as string}
										className="flex flex-col gap-1 text-xs"
									>
										<span className="flex justify-between">
											<span>{label}</span>
											<span className="text-muted-foreground">
												{n} / {published.length}
											</span>
										</span>
										<span className="h-1 overflow-hidden rounded-full bg-zinc-200">
											<span
												className="block h-full bg-zinc-900"
												style={{
													width: `${((n as number) / total) * 100}%`,
												}}
											/>
										</span>
									</div>
								))}
							</div>
						);
					})}
				</div>

				<section className="overflow-hidden rounded-xl border">
					<div className="flex flex-col gap-1 px-5 pb-3 pt-5">
						<h2 className="m-0 text-base font-semibold">Portal languages</h2>
						<span className="text-[13px] text-muted-foreground">
							Menus and buttons come translated. Course and video titles you translate
							here, by hand.
						</span>
					</div>
					<table className="w-full border-separate border-spacing-0 text-sm">
						<thead>
							<tr>
								{[
									"Language",
									"Menus and buttons",
									"Course and video titles",
									"Default",
									"Learners can choose",
								].map((h) => (
									<th
										key={h}
										scope="col"
										className="h-10 border-y px-5 text-start font-medium text-muted-foreground"
									>
										{h}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{LOCALES.map((code) => {
								const on = d.enabled.includes(code);
								const isDefault = d.defaultLocale === code;
								const c = coverage[code];
								return (
									<tr key={code}>
										<th
											scope="row"
											className="border-b px-5 py-3 text-start font-normal"
										>
											<span className="flex flex-col">
												<span
													className="self-start font-medium"
													dir={localeDir(code)}
												>
													{localeName(code)}
													{localeDir(code) === "rtl" ? (
														<span className="ms-2 rounded bg-zinc-100 px-1 text-[10px]">
															RTL
														</span>
													) : null}
												</span>
												<span className="text-xs text-muted-foreground">
													{ENGLISH[code]}
												</span>
											</span>
										</th>
										<td className="border-b px-5 py-3 text-zinc-600">
											Built in
										</td>
										<td className="border-b px-5 py-3">
											<span className="flex items-center gap-3">
												<span className="tabular-nums">
													{c.titles} / {c.total}
												</span>
												<button
													type="button"
													onClick={() => setEditing(code)}
													className="text-[13px] font-medium underline underline-offset-2"
												>
													Edit
												</button>
											</span>
										</td>
										<td className="border-b px-5 py-3">
											<button
												type="button"
												aria-pressed={isDefault}
												disabled={isDefault || !d.academyWide}
												onClick={() =>
													saveLanguages(
														[...new Set([...d.enabled, code])],
														code,
													)
												}
												className={cn(
													"h-7 rounded-md border px-2.5 text-xs font-medium",
													isDefault
														? "border-zinc-900 bg-zinc-900 text-zinc-50"
														: "hover:bg-zinc-50",
												)}
											>
												{isDefault ? "Default" : "Make default"}
											</button>
										</td>
										<td className="border-b px-5 py-3">
											{isDefault ? (
												<span className="text-xs text-muted-foreground">
													Always
												</span>
											) : (
												<Switch
													checked={on}
													disabled={!d.academyWide}
													aria-label={`${ENGLISH[code]} for learners`}
													onCheckedChange={(v) =>
														saveLanguages(
															v
																? [...d.enabled, code]
																: d.enabled.filter(
																		(x) => x !== code,
																	),
															d.defaultLocale,
														)
													}
												/>
											)}
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
					<p className="m-0 px-5 py-3 text-xs text-muted-foreground">
						The default language is served at the root of the site; the others get a
						prefix, such as /es/.
					</p>
				</section>

				<div className="flex flex-wrap items-start gap-6">
					<div className="flex min-w-0 flex-[999_1_520px] flex-col gap-6">
						<section className="flex flex-col gap-3 rounded-xl border p-5">
							<div className="flex flex-col gap-1">
								<h2 className="m-0 text-base font-semibold">
									When a video is missing a language
								</h2>
								<span className="text-[13px] text-muted-foreground">
									What a learner gets if the folder has no audio for their
									language.
								</span>
							</div>
							<div
								role="radiogroup"
								aria-label="Missing language"
								className="flex flex-col gap-2"
							>
								{(
									[
										[
											"captions",
											"Original audio with captions in their language",
											"Recommended. Without captions in their language either, they get the original language's captions.",
										],
										[
											"hide",
											"Hide the video for them",
											"Only videos with audio in their language show.",
										],
										[
											"original",
											"Play it in the original language",
											"Original audio and captions.",
										],
									] as const
								).map(([id, title, body]) => {
									const selected = d.fallback === id;
									return (
										// biome-ignore lint/a11y/useSemanticElements: radio cards
										<button
											key={id}
											type="button"
											role="radio"
											aria-checked={selected}
											disabled={!d.academyWide}
											onClick={() => saveSettings({ fallback: id })}
											className={cn(
												"flex items-start gap-3 rounded-[10px] border px-3.5 py-3 text-start",
												selected
													? "border-zinc-900 bg-zinc-50"
													: "border-zinc-200",
											)}
										>
											<span
												className={cn(
													"mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
													selected
														? "border-zinc-900"
														: "border-zinc-400",
												)}
											>
												<span
													className={cn(
														"size-2 rounded-full",
														selected ? "bg-zinc-900" : "",
													)}
												/>
											</span>
											<span className="flex flex-col gap-0.5">
												<span className="font-medium">{title}</span>
												<span className="text-[13px] text-muted-foreground">
													{body}
												</span>
											</span>
										</button>
									);
								})}
							</div>
						</section>

						<section className="overflow-hidden rounded-xl border">
							<div className="flex flex-col gap-1 px-5 pb-3 pt-5">
								<h2 className="m-0 text-base font-semibold">Missing files</h2>
								<span className="text-[13px] text-muted-foreground">
									Add them on the video's page.
								</span>
							</div>
							{missing.length ? (
								<table className="w-full border-separate border-spacing-0 text-sm">
									<thead>
										<tr>
											{["Video", "Missing", "Action"].map((h) => (
												<th
													key={h}
													scope="col"
													className="h-10 border-y px-5 text-start font-medium text-muted-foreground"
												>
													{h}
												</th>
											))}
										</tr>
									</thead>
									<tbody>
										{missing.slice(0, 12).map((m) => (
											<tr key={m.id}>
												<th
													scope="row"
													className="border-b px-5 py-3 text-start font-normal"
												>
													<span className="flex flex-col">
														<span className="font-medium">
															{m.title}
														</span>
														<span className="font-mono text-xs text-muted-foreground">
															{m.folder}
														</span>
													</span>
												</th>
												<td className="border-b px-5 py-3">
													<span className="flex items-center gap-1.5 text-[13px]">
														<Captions
															className="size-3.5 text-zinc-500"
															aria-hidden="true"
														/>
														{m.files.join(", ")}
													</span>
												</td>
												<td className="border-b px-5 py-3">
													<Link
														to={
															m.uploadId
																? `/admin/uploads/${m.uploadId}`
																: `/admin/upload?course=${m.courseId}&replace=${m.id}`
														}
														className="text-[13px] font-medium text-foreground"
													>
														{m.uploadId
															? "Edit video"
															: "Replace video"}
													</Link>
												</td>
											</tr>
										))}
									</tbody>
								</table>
							) : (
								<p className="m-0 flex items-center gap-2 px-5 pb-5 text-[13px] text-success">
									<Check className="size-4" aria-hidden="true" />
									Every published video has captions in every language that's on.
								</p>
							)}
						</section>

						<section className="flex flex-col gap-1 rounded-xl border p-5">
							<h2 className="m-0 mb-2 text-base font-semibold">Learner experience</h2>
							{(
								[
									[
										"matchBrowser",
										"Match the browser language",
										"A first visit opens in the learner's browser language if it's on. Otherwise, the default.",
									],
									[
										"keepProgress",
										"Keep progress when switching",
										"Learners can change language mid-course without losing their place.",
									],
								] as const
							).map(([key, title, body], i) => (
								<label
									key={key}
									className={cn(
										"flex items-center gap-4 py-3",
										i > 0 && "border-t",
									)}
								>
									<span className="flex flex-1 flex-col gap-0.5">
										<span className="font-medium">{title}</span>
										<span className="text-[13px] text-muted-foreground">
											{body}
										</span>
									</span>
									<Switch
										checked={d.options[key]}
										disabled={!d.academyWide}
										onCheckedChange={(v) => saveSettings({ [key]: v })}
									/>
								</label>
							))}
						</section>
					</div>

					<aside className="flex flex-[1_1_280px] flex-col gap-3 rounded-xl border p-5">
						<h2 className="m-0 text-base font-semibold">Learner preview</h2>
						<span className="text-[13px] text-muted-foreground">
							The language menu as learners see it.
						</span>
						<div className="flex flex-col gap-0.5 rounded-lg border p-1.5">
							{[
								d.defaultLocale,
								...d.enabled.filter((c) => c !== d.defaultLocale),
							].map((code) => (
								<span
									key={code}
									className="flex items-center justify-between rounded-md px-2.5 py-2 text-sm"
									dir={localeDir(code as Locale)}
								>
									{localeName(code as Locale)}
									{code === d.defaultLocale ? (
										<Globe
											className="size-3.5 text-muted-foreground"
											aria-hidden="true"
										/>
									) : null}
								</span>
							))}
						</div>
						<span className="text-xs text-muted-foreground">
							Hebrew switches the whole portal to right-to-left.
						</span>
					</aside>
				</div>
			</main>

			{editing ? (
				<TranslationsDialog
					locale={editing}
					table={d.table}
					onClose={() => setEditing(null)}
					onSaved={() => {
						setEditing(null);
						void revalidator.revalidate();
					}}
				/>
			) : null}
		</>
	);
}

function TranslationsDialog({
	locale,
	table,
	onClose,
	onSaved,
}: {
	locale: Locale;
	table: Route.ComponentProps["loaderData"]["table"];
	onClose: () => void;
	onSaved: () => void;
}) {
	const [values, setValues] = useState<Record<string, string>>(() => {
		const v: Record<string, string> = {};
		for (const c of table) {
			v[`c:${c.id}`] = c.titles[locale]?.title ?? "";
			for (const l of c.lessons) {
				v[`l:${l.id}`] = l.titles[locale]?.title ?? "";
				for (const ch of l.chapters) v[`ch:${ch.id}`] = ch.titles[locale]?.title ?? "";
			}
		}
		return v;
	});
	const [saving, setSaving] = useState(false);
	const dir = localeDir(locale);
	const set = (key: string, value: string) => setValues((prev) => ({ ...prev, [key]: value }));

	async function save() {
		setSaving(true);
		try {
			await api("/admin/translations", {
				method: "PUT",
				body: {
					locale,
					courses: table.map((c) => ({
						id: c.id,
						title: values[`c:${c.id}`],
						description: c.titles[locale]?.description ?? "",
						label: c.titles[locale]?.label ?? "",
					})),
					lessons: table.flatMap((c) =>
						c.lessons.map((l) => ({
							id: l.id,
							title: values[`l:${l.id}`],
							description: l.titles[locale]?.description ?? "",
						})),
					),
					chapters: table.flatMap((c) =>
						c.lessons.flatMap((l) =>
							l.chapters.map((ch) => ({ id: ch.id, title: values[`ch:${ch.id}`] })),
						),
					),
				},
			});
			toast.success("Translations saved");
			onSaved();
		} catch {
			toast.error("Couldn't save the translations.");
			setSaving(false);
		}
	}

	const original = (titles: Record<string, { title: string }>, code: string) =>
		titles[code]?.title ?? "";

	return (
		<Dialog open onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="max-h-[85svh] overflow-y-auto sm:max-w-3xl">
				<DialogHeader>
					<DialogTitle>Titles in {localeName(locale)}</DialogTitle>
					<DialogDescription>
						Leave one empty to show the original title. Nothing is translated
						automatically.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-6">
					{table.map((c) => (
						<div key={c.id} className="flex flex-col gap-2">
							<label className="flex flex-col gap-1">
								<span className="text-xs text-muted-foreground">
									Course · {original(c.titles, c.originalLocale)}
								</span>
								<Input
									dir={dir}
									value={values[`c:${c.id}`]}
									onChange={(e) => set(`c:${c.id}`, e.target.value)}
									placeholder={original(c.titles, c.originalLocale)}
								/>
							</label>
							{c.lessons.map((l) => (
								<div key={l.id} className="ms-4 flex flex-col gap-2 border-s ps-4">
									<label className="flex flex-col gap-1">
										<span className="text-xs text-muted-foreground">
											Video ·{" "}
											{original(l.titles, l.originalLocale) || l.folder}
										</span>
										<Input
											dir={dir}
											value={values[`l:${l.id}`]}
											onChange={(e) => set(`l:${l.id}`, e.target.value)}
											placeholder={original(l.titles, l.originalLocale)}
										/>
									</label>
									{l.chapters.map((ch, i) => (
										<label key={ch.id} className="ms-4 flex items-center gap-2">
											<span className="w-20 shrink-0 text-xs text-muted-foreground">
												Chapter {i + 1}
											</span>
											<Input
												dir={dir}
												className="h-8"
												value={values[`ch:${ch.id}`]}
												onChange={(e) => set(`ch:${ch.id}`, e.target.value)}
												placeholder={original(ch.titles, l.originalLocale)}
											/>
										</label>
									))}
								</div>
							))}
						</div>
					))}
					{!table.length ? (
						<p className="m-0 text-sm text-muted-foreground">No courses yet.</p>
					) : null}
				</div>
				<DialogFooter>
					<button type="button" onClick={onClose} className={buttonClass.ghost}>
						Cancel
					</button>
					<button
						type="button"
						onClick={save}
						disabled={saving}
						className={buttonClass.primary}
					>
						Save translations
					</button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

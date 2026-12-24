/**
 * Page sections as an API key sends them: for pages, and for sections saved as components.
 */
import { inArray } from "drizzle-orm";
import { courses, lessons } from "../../../db/schema";
import { inChunks } from "../../lib/chunks";
import {
	cleanSection,
	fieldsFor,
	SECTION_TYPES,
	type SectionDoc,
	STYLE_KEYS,
	sectionType,
} from "../../lib/page-model";
import { fieldsOf } from "../../lib/page-resolve";
import { can } from "../../lib/permissions";
import { componentLookup } from "../../services/components";
import { merge, notKept, offLanguages } from "./kept";
import { choice, flag, id, type OperationContext, perLocale, refuse } from "./kit";
import type { Field } from "./schema";

/** Components from the repo have IDs such as repo:webinar-banner. */
export const componentId = (description: string): Field => ({
	type: "string",
	description,
	pattern: "^(repo:)?[A-Za-z0-9_-]{1,64}$",
});

export const sectionField = (description: string): Field => ({
	type: "object",
	description,
	properties: {
		id: { ...id("The section's ID, to keep or change it."), pattern: "^[A-Za-z0-9_-]{1,40}$" },
		type: choice(
			SECTION_TYPES.map((t) => t.type),
			"What it is, from list_section_types. Needed for a new section; can't change later.",
		),
		componentId: componentId("For type component: which one, from list_components."),
		hidden: flag("Keep it on the page without showing it."),
		style: {
			type: "object",
			properties: {
				bg: choice(STYLE_KEYS.bg, "Background."),
				width: choice(STYLE_KEYS.width, "Width."),
				spacing: choice(STYLE_KEYS.spacing, "Space above and below."),
				align: choice(STYLE_KEYS.align, "Text alignment."),
			},
		},
		show: {
			type: "object",
			properties: {
				desktop: flag("On computers."),
				phone: flag("On phones."),
				signedIn: flag("Only to people who are signed in."),
			},
		},
		data: {
			type: "object",
			description: "Fields that are the same in every language, such as links and images.",
			open: true,
		},
		text: perLocale("Fields written per language, such as { en: { heading: … } }.", {
			type: "object",
			open: true,
		}),
	},
});

/** The courses and lessons a section picks must exist: a wrong ID would show nothing. */
async function missingPicks(
	{ db }: OperationContext,
	picks: { at: string; kind: "course" | "lesson"; id: string }[],
): Promise<string[]> {
	const ids = (kind: string) => [
		...new Set(picks.filter((p) => p.kind === kind).map((p) => p.id)),
	];
	const [c, l] = await Promise.all([
		inChunks(ids("course"), (chunk) =>
			db.select({ id: courses.id }).from(courses).where(inArray(courses.id, chunk)).all(),
		),
		inChunks(ids("lesson"), (chunk) =>
			db.select({ id: lessons.id }).from(lessons).where(inArray(lessons.id, chunk)).all(),
		),
	]);
	const known = { course: new Set(c.map((r) => r.id)), lesson: new Set(l.map((r) => r.id)) };
	return picks
		.filter((p) => !known[p.kind].has(p.id))
		.map((p) => `${p.at}: no ${p.kind} has the ID ${p.id}.`);
}

/** Why a section can't be used at all. */
function refusal(
	s: Record<string, any>,
	old: SectionDoc | undefined,
	allowCode: boolean,
	componentFields: (id: string) => unknown,
): string | null {
	const def = sectionType(s.type);
	if (!def) return s.id ? ": no section here has this ID." : ".type is required.";
	if (old && old.type !== s.type) return ".type can't change. Add a new section instead.";
	if (def.locked && !old) return `: ${s.type} is only for the academy's built-in pages.`;
	if (def.codeOnly && !allowCode && !old) return ": only Owners and Admins can add custom HTML.";
	if (s.type !== "component") return null;
	if (!s.componentId) return ".componentId is required.";
	return componentFields(s.componentId) ? null : ".componentId: no component has this ID.";
}

/**
 * The sections to save. One with a known ID changes only in the fields it has; the rest are new.
 * Refuses, in words, what the admin would leave out without saying so.
 */
export async function buildSections(
	ctx: OperationContext,
	sent: Record<string, any>[],
	existing: SectionDoc[],
	locales: string[],
	name: (i: number) => string = (i) => `sections[${i}]`,
): Promise<SectionDoc[]> {
	const allowCode = can(ctx.user.role, "components.edit");
	const olds = sent.map(
		(s) =>
			existing.find((e) => e.id === s.id) ??
			// A page has each built-in block once, so its type is enough to find it.
			(sectionType(s.type)?.locked ? existing.find((e) => e.type === s.type) : undefined),
	);
	const raw = sent.map((s, i): Record<string, any> => {
		const old = olds[i];
		return old ? { ...merge(old, s), id: old.id } : s;
	});
	const lookup = await componentLookup(
		ctx.db,
		raw.filter((s) => s.type === "component" && s.componentId).map((s) => s.componentId),
	);
	const componentFields = fieldsOf(lookup);

	const issues: string[] = [];
	const picks: Parameters<typeof missingPicks>[1] = [];
	const seen = new Set<string>();
	const out: SectionDoc[] = [];
	for (const [i, s] of raw.entries()) {
		const at = name(i);
		const wrong = refusal(s, olds[i], allowCode, componentFields);
		const clean = wrong
			? null
			: cleanSection(s, { locales, allowCode, existing, componentFields });
		if (!clean) {
			issues.push(`${at}${wrong ?? " isn't valid."}`);
			continue;
		}
		if (seen.has(clean.id)) issues.push(`${at}.id is used twice.`);
		seen.add(clean.id);
		out.push(clean);

		issues.push(...offLanguages(sent[i].text, locales, `${at}.text`));
		const { id: _id, text, ...rest } = sent[i];
		const texts = Object.entries(text ?? {}).filter(([l]) => locales.includes(l));
		issues.push(...notKept({ ...rest, text: Object.fromEntries(texts) }, clean, at));
		for (const f of fieldsFor(s as SectionDoc, lookup[s.componentId])) {
			const kind =
				f.type === "lesson" ? "lesson" : f.type.startsWith("course") ? "course" : null;
			if (!kind || sent[i].data?.[f.key] === undefined) continue;
			for (const v of [clean.data[f.key]].flat())
				if (v) picks.push({ at: `${at}.data.${f.key}`, kind, id: String(v) });
		}
	}
	issues.push(...(await missingPicks(ctx, picks)));
	refuse(issues);
	return out;
}

export const sectionList = (description: string): Field => ({
	type: "array",
	description,
	maxItems: 60,
	items: sectionField("A section."),
});

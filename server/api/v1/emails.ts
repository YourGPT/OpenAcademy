/**
 * The academy's emails, for an API key: switches and templates. The kinds are fixed. A template has
 * no draft, so a change is in the next email that goes out.
 */
import { LOCALES } from "../../../locales";
import { defaultEmail } from "../../lib/email-defaults";
import {
	BLOCKS,
	cleanEmailDoc,
	EMAIL_LIMITS,
	EMAILS,
	type EmailDef,
	type EmailDoc,
	type EmailKind,
	emailDef,
	emailVars,
} from "../../lib/email-model";
import { editedEmails, emailSwitches, savedEmail } from "../../services/emails";
import { merge, mergeList, notKept } from "./kept";
import {
	answered,
	choice,
	flag,
	id,
	locale,
	type Operation,
	type OperationContext,
	perLocale,
	refuse,
} from "./kit";
import type { Fields } from "./schema";

const kind = choice(
	EMAILS.map((e) => e.id),
	"Which email, from list_emails.",
);

const NEEDS = {
	code: "A code block, and {code} in every subject.",
	link: "A button to {link}, with a label in the default language.",
};

const templateFields: Fields = {
	subject: perLocale("The subject, per language.", {
		type: "string",
		description: `Up to ${EMAIL_LIMITS.line} characters.`,
	}),
	preheader: perLocale("The line after the subject in the inbox, per language.", {
		type: "string",
		description: `Up to ${EMAIL_LIMITS.line} characters.`,
	}),
	blocks: {
		type: "array",
		description:
			"Every block the email should have, top to bottom: ones left out are removed. Send { id } alone to keep a block as it is, or { id } with the fields that change. A block without a known ID is new.",
		maxItems: EMAIL_LIMITS.blocks,
		items: {
			type: "object",
			properties: {
				id: { ...id("The block's ID."), pattern: "^[A-Za-z0-9_-]{1,40}$" },
				type: choice(
					BLOCKS.map((b) => b.type),
					"What it is, from get_email. Needed for a new block; can't change later.",
				),
				align: choice(["start", "center"], "Alignment."),
				data: {
					type: "object",
					description: "Fields that are the same in every language.",
					open: true,
				},
				text: perLocale("Fields written per language, such as { en: { text: … } }.", {
					type: "object",
					open: true,
				}),
			},
		},
	},
};

async function currentDoc({ db }: OperationContext, kind: EmailKind) {
	const saved = await savedEmail(db, kind);
	return { doc: cleanEmailDoc(saved ?? defaultEmail(kind)), edited: !!saved };
}

/** The template with the input's changes. Refuses what the admin would leave out silently. */
function changedDoc(old: EmailDoc, input: Record<string, any>): EmailDoc {
	const issues: string[] = [];
	const sent: Record<string, any>[] = input.blocks ?? [];
	const seen = new Set<string>();
	for (const [i, b] of sent.entries()) {
		const at = `blocks[${i}]`;
		const same = old.blocks.find((x) => x.id === b.id);
		if (!same && !b.type)
			issues.push(b.id ? `${at}: no block here has this ID.` : `${at}.type is required.`);
		if (same && b.type && b.type !== same.type)
			issues.push(`${at}.type can't change. Add a new block instead.`);
		if (b.id && seen.has(b.id)) issues.push(`${at}.id is used twice.`);
		seen.add(b.id);
	}
	const doc = cleanEmailDoc({
		subject: merge(old.subject, input.subject),
		preheader: merge(old.preheader, input.preheader),
		blocks: input.blocks ? mergeList(old.blocks, sent) : old.blocks,
	});
	if (!issues.length) {
		issues.push(
			...notKept(input.subject, doc.subject, "subject", 1),
			...notKept(input.preheader, doc.preheader, "preheader", 1),
			...sent.flatMap((b, i) => notKept(b, doc.blocks[i], `blocks[${i}]`, 1)),
		);
	}
	refuse(issues);
	return doc;
}

const about = (def: EmailDef, on: Record<string, boolean>, edited: boolean) => ({
	kind: def.id,
	name: def.name,
	event: def.event,
	group: def.group,
	enabled: on[def.id],
	alwaysOn: !!def.locked,
	edited,
});

async function emailData(ctx: OperationContext, kind: EmailKind) {
	const [{ doc, edited }, on] = await Promise.all([currentDoc(ctx, kind), emailSwitches(ctx.db)]);
	return { ...about(emailDef(kind), on, edited), ...doc };
}

export const EMAIL_OPERATIONS: Operation[] = [
	{
		name: "list_emails",
		title: "List emails",
		description:
			"Every email the academy sends: the event behind it, whether it's on, and whether its template was edited.",
		method: "GET",
		path: "/emails",
		access: "read",
		permission: "emails.edit",
		input: {},
		async run({ db }) {
			const [on, edited] = await Promise.all([emailSwitches(db), editedEmails(db)]);
			return {
				data: EMAILS.map((e) => about(e, on, edited.has(e.id))),
			};
		},
	},
	{
		name: "set_email_enabled",
		title: "Turn an email on or off",
		description: "Sign-in codes, test codes and team invites are always on.",
		method: "PATCH",
		path: "/emails/{kind}",
		access: "write",
		permission: "emails.edit",
		input: {
			kind,
			enabled: flag("Whether it's sent."),
		},
		required: ["enabled"],
		run: async (ctx, input) =>
			answered(
				await ctx.admin("PUT", `/emails/${input.kind}/switch`, { enabled: input.enabled }),
			),
	},
	{
		name: "get_email",
		title: "Get an email's template",
		description:
			"One email: its subject and blocks in every language, the {variables} it can use, what it must keep, and the kinds of block there are.",
		method: "GET",
		path: "/emails/{kind}",
		access: "read",
		permission: "emails.edit",
		input: { kind },
		async run(ctx, input) {
			const { needs } = emailDef(input.kind);
			return {
				data: {
					...(await emailData(ctx, input.kind)),
					mustKeep: needs ? NEEDS[needs] : null,
					variables: emailVars(input.kind).map((v) => ({
						write: `{${v.key}}`,
						is: v.label,
						sample: v.sample,
						...(v.url ? { opensAsLink: true } : {}),
					})),
					blockTypes: BLOCKS.map((b) => ({
						type: b.type,
						description: b.description,
						fields: b.fields.map((f) => ({
							key: f.key,
							label: f.label,
							in: f.perLanguage ? "text.<language>" : "data",
							...(f.options ? { oneOf: f.options.map((o) => o.value) } : {}),
							...(f.help ? { help: f.help } : {}),
						})),
					})),
					languages: LOCALES,
				},
			};
		},
	},
	{
		name: "update_email",
		title: "Edit an email's template",
		description:
			"Changes only the fields you send. There is no draft: the next email that goes out uses it. send_test_email can show the change to you first. reset_email goes back to the built-in text.",
		method: "PATCH",
		path: "/emails/{kind}/template",
		access: "write",
		permission: "emails.edit",
		destructive: true,
		input: { kind, ...templateFields },
		async run(ctx, input) {
			const { doc: old } = await currentDoc(ctx, input.kind);
			const doc = changedDoc(old, input);
			await ctx.admin("PUT", `/emails/${input.kind}/template`, { doc });
			return { data: await emailData(ctx, input.kind) };
		},
	},
	{
		name: "reset_email",
		title: "Reset an email to the default",
		description:
			"Drops the edited template and goes back to the built-in one, in every language. The edits can't be brought back.",
		method: "DELETE",
		path: "/emails/{kind}/template",
		access: "write",
		permission: "emails.edit",
		destructive: true,
		input: { kind },
		run: async (ctx, input) =>
			answered(await ctx.admin("DELETE", `/emails/${input.kind}/template`)),
	},
	{
		name: "send_test_email",
		title: "Send a test email",
		description:
			"Emails the template, with sample values, to the person who made this API key and nobody else. Send the fields of update_email to try a change without saving it. 20 an hour.",
		method: "POST",
		path: "/emails/{kind}/test",
		access: "write",
		permission: "emails.edit",
		sendsEmail: true,
		input: {
			kind,
			locale: locale("Language to send it in. Default: the academy's."),
			...templateFields,
		},
		async run(ctx, input) {
			const edits = Object.keys(templateFields).some((k) => input[k] !== undefined);
			const res = await ctx.admin("POST", `/emails/${input.kind}/test`, {
				locale: input.locale,
				doc: edits ? changedDoc((await currentDoc(ctx, input.kind)).doc, input) : undefined,
			});
			// "log": no email sender took it. Settings › System says why.
			return { data: { to: res.to, sent: res.via !== "log" } };
		},
	},
];

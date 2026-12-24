// Merges a release's wrangler.jsonc and package.json into a deployer's copy, for
// scripts/update-academy.mjs. Git can't do this safely: their wrangler.jsonc holds their own
// database, storage and queue names, and a line merge could swap them for ours.
import { isDeepStrictEqual } from "node:util";

const same = isDeepStrictEqual;
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const has = (o, key) => Object.hasOwn(o, key);

/**
 * Reads JSON with comments into nodes that remember where they are in the text, so an edit can
 * leave everything around it alone.
 */
export function parseJsonc(text) {
	let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
	const fail = () => {
		throw new Error(`Not valid JSON near character ${i}`);
	};
	function skip() {
		while (i < text.length) {
			if (/\s/.test(text[i])) i++;
			else if (text.startsWith("//", i)) {
				while (i < text.length && text[i] !== "\n") i++;
			} else if (text.startsWith("/*", i)) {
				const end = text.indexOf("*/", i + 2);
				if (end < 0) fail();
				i = end + 2;
			} else break;
		}
	}
	function token(pattern) {
		pattern.lastIndex = i;
		const found = pattern.exec(text);
		if (!found) fail();
		i += found[0].length;
		return JSON.parse(found[0]);
	}
	const string = () => token(/"(?:[^"\\]|\\.)*"/y);
	function value() {
		skip();
		const start = i;
		const open = text[i];
		if (open !== "{" && open !== "[") {
			const v = open === '"' ? string() : token(/true|false|null|-?\d[\d.eE+-]*/y);
			return { start, end: i, value: v };
		}
		const close = open === "{" ? "}" : "]";
		const node = {
			start,
			end: 0,
			value: open === "{" ? {} : [],
			children: [],
			trailingComma: false,
		};
		i++;
		for (;;) {
			skip();
			if (text[i] === close) break;
			if (node.children.length && !node.trailingComma) fail();
			const from = i;
			let key = node.children.length;
			if (open === "{") {
				key = string();
				if (has(node.value, key)) throw new Error(`"${key}" is there twice`);
				skip();
				if (text[i++] !== ":") fail();
			}
			const child = value();
			node.children.push({ key, from, node: child });
			// defineProperty, so a key called __proto__ stays an ordinary key.
			Object.defineProperty(node.value, key, {
				value: child.value,
				enumerable: true,
				configurable: true,
				writable: true,
			});
			skip();
			node.trailingComma = text[i] === ",";
			if (node.trailingComma) i++;
		}
		i++;
		node.end = i;
		return node;
	}
	const root = value();
	skip();
	if (i < text.length) fail();
	return root;
}

/** Collects edits to a JSONC text and applies them together. */
class Editor {
	edits = [];
	constructor(text, root) {
		this.text = text;
		this.eol = text.includes("\r\n") ? "\r\n" : "\n";
		// From the first setting, not the first indented line, which may be inside a comment.
		this.unit = (root.children.length && this.indentAt(root.children[0].from)) || "\t";
	}
	indentAt(offset) {
		const line = this.text.slice(this.text.lastIndexOf("\n", offset - 1) + 1, offset);
		return /^[\t ]*/.exec(line)[0];
	}
	print(value, indent) {
		return JSON.stringify(value, null, this.unit).replaceAll("\n", this.eol + indent);
	}
	replace(node, value) {
		this.edits.push([node.start, node.end, this.print(value, this.indentAt(node.start))]);
	}
	/** Adds entries at the end of an object ([key, value] pairs) or an array (values). */
	append(node, entries) {
		if (!entries.length) return;
		const inner = this.text.slice(node.start + 1, node.end - 1);
		const last = node.children.at(-1);
		const multiline = inner.includes("\n") || !last;
		const outer = this.indentAt(node.start);
		const indent = last && multiline ? this.indentAt(last.from) : outer + this.unit;
		const items = entries.map((entry) =>
			Array.isArray(node.value)
				? this.print(entry, multiline ? indent : outer)
				: `${JSON.stringify(entry[0])}: ${this.print(entry[1], multiline ? indent : outer)}`,
		);
		if (last && !node.trailingComma) this.edits.push([last.node.end, last.node.end, ","]);
		// After any comment that follows the last entry, so the comment stays with its setting.
		const at = node.start + 1 + inner.trimEnd().length;
		const gap = multiline ? this.eol + indent : " ";
		const close = inner.trim() ? "" : this.eol + outer;
		const end = inner.trim() ? at : node.end - 1;
		const comma = node.trailingComma ? "," : "";
		this.edits.push([at, end, gap + items.join(`,${gap}`) + comma + close]);
	}
	toString() {
		let out = "";
		let at = 0;
		for (const [start, end, text] of this.edits.toSorted((a, b) => a[0] - b[0])) {
			out += this.text.slice(at, start) + text;
			at = end;
		}
		return out + this.text.slice(at);
	}
}

/** Settings the code depends on. A release may change these while they're still its own default. */
const CODE_SETTINGS = new Set([
	"$schema",
	"main",
	"compatibility_date",
	"compatibility_flags",
	"observability",
	"upload_source_maps",
	"triggers",
	"assets",
	"rules",
]);
const CODE_KEYS = new Set([
	"migrations_dir",
	"max_batch_size",
	"max_batch_timeout",
	"max_retries",
	"max_concurrency",
	"retry_delay",
]);
/** Settings that point at something in one Cloudflare account. Ours never fit theirs. */
const POINTS_TO_RESOURCE = /(^|_)(id|name)$|^(queue|service|dataset|namespace|pipeline)$/;
const isCode = (path) => CODE_SETTINGS.has(path[0]) || CODE_KEYS.has(path.at(-1));

/** What identifies an entry in a list of bindings, queues and so on. */
function idOf(item) {
	if (!isObject(item)) return null;
	const key = ["binding", "name", "queue", "tag"].find((k) => typeof item[k] === "string");
	return key ? item[key] : null;
}
const isKeyed = (list) => list.length > 0 && list.every((item) => idOf(item) !== null);

const show = (value) => {
	const text = value === undefined ? "(none)" : JSON.stringify(value);
	return text.length > 200 ? `${text.slice(0, 200)}…` : text;
};

/** Rewrites our default resource names in a release's config to the ones this copy uses. */
function withTheirNames(config, base, theirs) {
	const queues = new Map();
	// Both releases' names, so a queue we renamed is still the one they have.
	for (const { binding, queue } of [
		...(base.queues?.producers ?? []),
		...(config.queues?.producers ?? []),
	]) {
		const own = theirs.queues?.producers?.find?.((p) => p.binding === binding)?.queue;
		if (own) queues.set(queue, own);
	}
	const rename = (text, key) => {
		if (queues.has(text)) return queues.get(text);
		// The Worker's binding to itself.
		if ((key === "service" || key === "script_name") && text === config.name) {
			return theirs.name ?? text;
		}
		// New resources start with the Worker's name, which is unique in an account. With our
		// default name, two academies in one account would share a bucket or a queue.
		return typeof theirs.name === "string" && text.startsWith(`${config.name}-`)
			? theirs.name + text.slice(config.name.length)
			: text;
	};
	const walk = (value, key) => {
		if (typeof value === "string") return rename(value, key);
		if (Array.isArray(value)) return value.map((item) => walk(item, key));
		if (!isObject(value)) return value;
		return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k)]));
	};
	return Object.fromEntries(
		Object.entries(config).map(([k, v]) => [
			k,
			k === "vars" || k === "name" || CODE_SETTINGS.has(k) ? v : walk(v, k),
		]),
	);
}

/** A new database or KV namespace without our ID, so the deploy makes one in their account. */
function withoutOurIds(path, value) {
	if (path[0] !== "d1_databases" && path[0] !== "kv_namespaces") return value;
	if (Array.isArray(value)) return value.map((item) => withoutOurIds(path, item));
	if (!isObject(value)) return value;
	return Object.fromEntries(Object.entries(value).filter(([k]) => !/(^|_)id$/.test(k)));
}

/**
 * Adds a release's new settings to a deployer's wrangler.jsonc. Their values always win:
 * a changed default is only taken for settings the code depends on, and only when they never
 * changed it. Everything skipped is in `kept`, or in `conflicts` when the code may need it.
 * `environments` names their `env` sections, which don't inherit bindings from the top level.
 */
export function mergeWrangler(baseText, theirsText, releaseText) {
	const root = parseJsonc(theirsText);
	if (!isObject(root.value)) throw new Error("wrangler.jsonc isn't an object");
	const rawBase = parseJsonc(baseText).value;
	const base = withTheirNames(rawBase, rawBase, root.value);
	const release = withTheirNames(parseJsonc(releaseText).value, rawBase, root.value);
	const editor = new Editor(theirsText, root);
	const environments = isObject(root.value.env) ? Object.keys(root.value.env) : [];
	const result = { added: [], changed: [], kept: [], conflicts: [], environments };

	const label = (path) => path.join(" › ");
	const note = (list, path, theirs, wanted) =>
		result[list].push({ setting: label(path), theirs: show(theirs), release: show(wanted) });

	function settle(path, before, after, node) {
		const own = node.value;
		if (same(own, after)) return;
		if (isObject(own) && isObject(after)) {
			const old = isObject(before) ? before : {};
			mergeEntries(
				path,
				Object.entries(old),
				Object.entries(after),
				node,
				node.children.map((c) => [c.key, c.node]),
				(entry) => entry,
			);
			return;
		}
		if (Array.isArray(own) && Array.isArray(after)) {
			const old = Array.isArray(before) ? before : [];
			if (isKeyed(after) && (isKeyed(own) || !own.length)) {
				const keyed = (list) => list.map((item) => [idOf(item) ?? "", item]);
				mergeEntries(
					path,
					keyed(old),
					keyed(after),
					node,
					node.children.map((c) => [idOf(c.node.value), c.node]),
					(entry) => entry[1],
				);
				return;
			}
			if (path[0] === "triggers" && !same(own, before)) {
				// Their own schedule. Adding ours would run the jobs on both.
				note("kept", path, own, after);
				return;
			}
			const plain = [...own, ...old, ...after].every((v) => !isObject(v));
			if (isCode(path) && plain && !same(own, before)) {
				// Flags they changed: add what's new, and leave their own entries.
				const fresh = after.filter((v) => !old.includes(v) && !own.includes(v));
				editor.append(node, fresh);
				for (const v of fresh) result.added.push(`${label(path)}: ${show(v)}`);
				const gone = old.filter((v) => !after.includes(v) && own.includes(v));
				if (gone.length) note("kept", path, own, after);
				return;
			}
		}
		if (isCode(path)) {
			// A later date than the release's already covers what the release needs.
			if (path[0] === "compatibility_date" && typeof own === "string" && own > after) return;
			if (before !== undefined && same(own, before)) {
				editor.replace(node, after);
				note("changed", path, own, after);
			} else {
				note("conflicts", path, own, after);
			}
			return;
		}
		note("kept", path, own, after);
	}

	function mergeEntries(path, before, after, node, own, toEntry) {
		const find = (list, key) => list.find(([k]) => k === key)?.[1];
		const fresh = [];
		for (const [key, wanted] of after) {
			const old = find(before, key);
			if (old !== undefined && same(old, wanted)) continue;
			const mine = find(own, key);
			if (mine) settle([...path, key], old, wanted, mine);
			else if (
				old === undefined &&
				!(isObject(node.value) && path[0] !== "vars" && POINTS_TO_RESOURCE.test(key))
			) {
				const value = withoutOurIds([...path, key], wanted);
				fresh.push(toEntry([key, value]));
				result.added.push(`${label([...path, key])}: ${show(value)}`);
			} else note("kept", [...path, key], undefined, wanted);
		}
		for (const [key] of before) {
			const mine = find(own, key);
			if (mine && find(after, key) === undefined) {
				note("kept", [...path, key], mine.value, undefined);
			}
		}
		editor.append(node, fresh);
	}

	settle([], base, release, root);
	const text = editor.toString();
	parseJsonc(text);
	return { text, ...result };
}

/**
 * A three-way merge of package.json by key, so a renamed copy doesn't clash with the version on
 * the next line. Where both sides changed a value, theirs stays and it's listed as a conflict.
 */
export function mergePackageJson(baseText, theirsText, releaseText) {
	const conflicts = [];
	const merge = (path, base, theirs, release) => {
		if (same(theirs, release) || same(base, release)) return theirs;
		if (same(base, theirs) || (path.length === 1 && path[0] === "version")) return release;
		if (isObject(theirs) && isObject(release)) {
			const old = isObject(base) ? base : {};
			const out = {};
			for (const key of new Set([...Object.keys(release), ...Object.keys(theirs)])) {
				const pick = (o) => (has(o, key) ? o[key] : undefined);
				const value = merge([...path, key], pick(old), pick(theirs), pick(release));
				if (value !== undefined) out[key] = value;
			}
			return out;
		}
		conflicts.push({
			setting: path.join(" › "),
			theirs: show(theirs),
			release: show(release),
		});
		return theirs;
	};
	const theirs = JSON.parse(theirsText);
	const value = merge([], JSON.parse(baseText), theirs, JSON.parse(releaseText));
	const unit = /\n([\t ]+)\S/.exec(theirsText)?.[1] ?? "\t";
	return { text: `${JSON.stringify(value, null, unit)}\n`, value, conflicts };
}

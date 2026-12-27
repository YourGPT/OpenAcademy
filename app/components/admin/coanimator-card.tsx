/**
 * What the video still lacks, and a prompt that has CoAnimator add it: chapters, other languages
 * and pictures. The result is a folder, which the admin uploads in place of this video.
 */
import { type Locale, localeName } from "@locales/index";
import { Check, Copy, Download } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { buttonClass } from "@/components/admin/bits";
import { Checkbox } from "@/components/ui/checkbox";
import {
	type CoanimatorPromptInput,
	coanimatorPrompt,
	languageName,
} from "@/lib/coanimator-prompt";
import { cn } from "@/lib/utils";

export function CoanimatorCard(props: {
	/** Languages this video could still be translated into, and whether learners can choose them. */
	languages: { code: string; enabled: boolean }[];
	missing: { chapters: boolean; pictures: boolean };
	/** The captions are still being made: the prompt would go without them. */
	waiting: boolean;
	input: Omit<CoanimatorPromptInput, "languages" | "voices">;
}) {
	const [chosen, setChosen] = useState(() =>
		props.languages.filter((l) => l.enabled).map((l) => l.code),
	);
	const [voices, setVoices] = useState(false);
	const [copied, setCopied] = useState(false);
	const missing = [
		...(props.missing.chapters ? ["chapters"] : []),
		...props.languages.map((l) => languageName(l.code)),
		...(props.missing.pictures ? ["a cover and scrub pictures"] : []),
	];
	if (!missing.length) return null;
	const languages = chosen.filter((code) => props.languages.some((l) => l.code === code));

	async function copy() {
		try {
			await navigator.clipboard.writeText(
				coanimatorPrompt({ ...props.input, languages, voices }),
			);
			setCopied(true);
			setTimeout(() => setCopied(false), 2500);
			toast.success("Prompt copied. Paste it into CoAnimator's chat.");
		} catch {
			toast.error("Your browser didn't let us copy. Try again.");
		}
	}

	return (
		<section
			aria-label="Do more with CoAnimator"
			className="flex flex-col gap-3 rounded-xl border p-5 text-[13px]"
		>
			<div className="flex flex-col gap-1">
				<h2 className="m-0 text-base font-semibold">Do more with CoAnimator</h2>
				<span className="text-muted-foreground">
					This video doesn't have{" "}
					{new Intl.ListFormat("en", { type: "disjunction" }).format(missing)} yet. That's
					fine as it is, or have the CoAnimator app add them.
				</span>
			</div>
			{props.languages.length ? (
				<fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
					<legend className="mb-2 p-0 font-medium">Translate into</legend>
					{props.languages.map(({ code }) => (
						<label key={code} className="flex items-center gap-2">
							<Checkbox
								checked={languages.includes(code)}
								onCheckedChange={(v) =>
									setChosen((all) =>
										v === true
											? [...all, code]
											: all.filter((other) => other !== code),
									)
								}
							/>
							{localeName(code as Locale)}
						</label>
					))}
					<label className="flex items-start gap-2">
						<Checkbox
							className="mt-0.5"
							checked={voices && languages.length > 0}
							disabled={!languages.length}
							onCheckedChange={(v) => setVoices(v === true)}
						/>
						<span>
							Also make translated voices
							<span className="block text-xs text-muted-foreground">
								Uses your ElevenLabs account, which charges for it.
							</span>
						</span>
					</label>
				</fieldset>
			) : null}
			<div className="flex flex-wrap gap-2">
				<button
					type="button"
					disabled={props.waiting}
					onClick={copy}
					className={cn(buttonClass.primary, "h-8 text-[13px]")}
				>
					{copied ? (
						<Check className="size-3.5" aria-hidden="true" />
					) : (
						<Copy className="size-3.5" aria-hidden="true" />
					)}
					Copy prompt
				</button>
				<a
					href="https://coanimator.com/download"
					target="_blank"
					rel="noreferrer"
					className={cn(buttonClass.outline, "h-8 text-[13px]")}
				>
					<Download className="size-3.5" aria-hidden="true" />
					Download CoAnimator
				</a>
			</div>
			<ol className="m-0 flex list-decimal flex-col gap-1 ps-4 text-xs text-muted-foreground">
				<li>
					{props.waiting
						? "Wait until the captions are ready, then copy the prompt."
						: "Copy the prompt. It has private links to this video that work for a day, so don't share it."}
				</li>
				<li>Paste it into CoAnimator's chat. It makes a folder.</li>
				<li>Upload that folder here with Replace video, and check the translations.</li>
			</ol>
		</section>
	);
}

import { parseWidgetId } from "@server/lib/tutor";
import { CircleAlert, ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";

/**
 * The chatbot's widget ID, with the chat it belongs to. A wrong ID shows an empty chat, so the
 * preview is how people see they picked the right one.
 */
export function WidgetIdField({
	value,
	onChange,
	error,
	disabled,
}: {
	value: string;
	onChange: (v: string) => void;
	error?: string | null;
	disabled?: boolean;
}) {
	const id = parseWidgetId(value);
	// Wait until they stop typing before loading the chat.
	const [shown, setShown] = useState(id);
	useEffect(() => {
		const timer = setTimeout(() => setShown(id), 600);
		return () => clearTimeout(timer);
	}, [id]);
	return (
		<div className="flex flex-wrap items-start gap-6">
			<div className="flex min-w-0 flex-[1_1_300px] flex-col gap-3">
				<label className="flex flex-col gap-1.5">
					<span className="font-medium">Widget ID</span>
					<Input
						value={value}
						// Pasting the whole install code works too: only its ID is kept.
						onChange={(e) =>
							onChange(
								/[<\s="]/.test(e.target.value.trim())
									? (parseWidgetId(e.target.value) ?? e.target.value)
									: e.target.value.trim(),
							)
						}
						disabled={disabled}
						spellCheck={false}
						autoComplete="off"
						dir="ltr"
						aria-invalid={Boolean(error)}
						placeholder="a1b2c3d4-5678-90ab-cdef-1234567890ab"
						className="h-[38px] rounded-lg font-mono text-[13px] md:text-[13px]"
					/>
				</label>
				{error ? (
					<p
						role="alert"
						className="m-0 flex items-start gap-1.5 text-[13px] text-red-700"
					>
						<CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
						{error}
					</p>
				) : null}
				<div className="flex flex-col gap-1 text-[13px] leading-[1.6] text-zinc-600">
					<span className="font-medium text-foreground">Where to find it</span>
					<ol className="m-0 flex list-decimal flex-col gap-1 ps-5">
						<li>
							Open your chatbot in{" "}
							<a
								href="https://chatbot.yourgpt.ai/dashboard"
								target="_blank"
								rel="noreferrer"
								className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-2"
							>
								YourGPT
								<ExternalLink className="size-3" aria-hidden="true" />
							</a>
							.
						</li>
						<li>
							Go to <b>Integrations</b> and copy the widget ID.
						</li>
					</ol>
					<span>
						Its colors, welcome message and layout are set in YourGPT, under Widget.
					</span>
				</div>
			</div>
			<div className="flex w-full max-w-[320px] flex-[0_0_auto] flex-col gap-1.5">
				<div className="h-[420px] overflow-hidden rounded-xl border bg-zinc-50">
					{shown ? (
						<iframe
							key={shown}
							src={`https://widget.yourgpt.ai/${encodeURIComponent(shown)}?view=app`}
							title="Your chatbot"
							className="size-full border-0 bg-white"
						/>
					) : (
						<div className="flex h-full items-center justify-center p-8 text-center text-[13px] text-muted-foreground">
							Enter the widget ID to see your chatbot here.
						</div>
					)}
				</div>
				{shown ? (
					<span className="text-xs text-muted-foreground">
						This is your chatbot. If it stays empty, check the ID.
					</span>
				) : null}
			</div>
		</div>
	);
}

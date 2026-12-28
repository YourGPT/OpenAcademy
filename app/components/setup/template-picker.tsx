import { BUILTIN_TEMPLATES, defaultTheme, templateInfo } from "@server/lib/theme";
import { useEffect, useRef, useState } from "react";
import { TemplateThumb } from "@/components/template-thumb";
import { usePreviewSender } from "@/lib/preview";
import { cn } from "@/lib/utils";

/** The real home page in an iframe, drawn at a normal screen width and scaled to fit. */
function LivePreview({ template, name }: { template: string; name: string }) {
	const box = useRef<HTMLDivElement>(null);
	const frame = useRef<HTMLIFrameElement>(null);
	const [width, setWidth] = useState(0);
	usePreviewSender(frame, { theme: defaultTheme(template), name: name.trim() || null });

	useEffect(() => {
		const el = box.current;
		if (!el) return;
		const observer = new ResizeObserver(() => setWidth(el.clientWidth));
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	// A phone gets the phone layout, so the text stays readable.
	const phone = width > 0 && width < 480;
	const site = phone ? 390 : 1280;
	const height = phone ? 560 : 800;
	const scale = width / site;
	return (
		<div
			ref={box}
			className="overflow-hidden rounded-[10px] border bg-zinc-50"
			style={{ height: width ? height * scale : 420 }}
		>
			{width ? (
				<iframe
					ref={frame}
					src="/?preview=1"
					title={`Preview of ${templateInfo(template).name}`}
					className="origin-top-left border-0"
					style={{ width: site, height, transform: `scale(${scale})` }}
				/>
			) : null}
		</div>
	);
}

/** The three built-in templates, with the chosen one shown on the academy's own home page. */
export function TemplatePicker({
	value,
	onChange,
	name,
	logoUrl,
}: {
	value: string;
	onChange: (id: string) => void;
	name: string;
	logoUrl: string | null;
}) {
	return (
		<fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
			<legend className="mb-2 font-medium">Template</legend>
			<div
				role="radiogroup"
				aria-label="Template"
				className="grid grid-cols-[repeat(auto-fit,minmax(min(190px,100%),1fr))] gap-2.5"
			>
				{BUILTIN_TEMPLATES.map((info) => {
					const on = value === info.id;
					return (
						// biome-ignore lint/a11y/useSemanticElements: picture cards, as in the design
						<button
							key={info.id}
							type="button"
							role="radio"
							aria-checked={on}
							aria-label={info.name}
							onClick={() => onChange(info.id)}
							className={cn(
								"flex flex-col gap-2.5 rounded-[10px] border-2 bg-white p-2.5 text-start max-sm:flex-row max-sm:items-center",
								on ? "border-zinc-900" : "border-zinc-200 hover:border-zinc-400",
							)}
						>
							<div className="max-sm:w-[42%] max-sm:shrink-0">
								<TemplateThumb info={info} />
							</div>
							<span className="flex min-w-0 flex-col gap-0.5 px-0.5">
								<span className="text-sm font-semibold">{info.name}</span>
								<span className="text-[13px] leading-normal text-muted-foreground">
									{info.description}
								</span>
							</span>
						</button>
					);
				})}
			</div>
			<div className="flex flex-col gap-1.5">
				<span className="text-[13px] text-muted-foreground">
					Your home page in <b className="text-foreground">{templateInfo(value).name}</b>,
					with sample courses. Scroll to see all of it.
				</span>
				{/* The page reads the logo when it loads. */}
				<LivePreview key={logoUrl} template={value} name={name} />
			</div>
		</fieldset>
	);
}

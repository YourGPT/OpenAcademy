import { REGEXP_ONLY_DIGITS } from "input-otp";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { cn } from "@/lib/utils";

/**
 * Six boxes for the emailed code. Pasting fills all six, and phones offer the code from the
 * email (autocomplete="one-time-code"). The digits always run left to right, even in Hebrew.
 */
export function CodeInput({
	value,
	onChange,
	onComplete,
	invalid,
	disabled,
	label,
	size = "md",
	autoFocus,
}: {
	value: string;
	onChange: (value: string) => void;
	onComplete?: (value: string) => void;
	invalid?: boolean;
	disabled?: boolean;
	label: string;
	size?: "md" | "lg";
	autoFocus?: boolean;
}) {
	return (
		<div dir="ltr" className="w-full">
			<InputOTP
				maxLength={6}
				value={value}
				onChange={onChange}
				onComplete={onComplete}
				pattern={REGEXP_ONLY_DIGITS}
				inputMode="numeric"
				autoComplete="one-time-code"
				aria-label={label}
				aria-invalid={invalid || undefined}
				disabled={disabled}
				autoFocus={autoFocus}
				containerClassName="w-full"
			>
				<InputOTPGroup className="grid w-full grid-cols-6 gap-2">
					{[0, 1, 2, 3, 4, 5].map((i) => (
						<InputOTPSlot
							key={i}
							index={i}
							aria-invalid={invalid || undefined}
							className={cn(
								"w-full rounded-[10px] border border-input bg-background font-mono font-medium shadow-none first:rounded-[10px] last:rounded-[10px] data-[active=true]:border-zinc-900 data-[active=true]:ring-[3px] data-[active=true]:ring-zinc-900/12 aria-invalid:border-red-300",
								size === "lg" ? "h-[52px] text-[22px]" : "h-12 text-xl",
							)}
						/>
					))}
				</InputOTPGroup>
			</InputOTP>
		</div>
	);
}

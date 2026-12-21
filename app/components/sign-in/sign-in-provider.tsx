import type { SessionUser } from "@server/lib/session";
import { X } from "lucide-react";
import { createContext, useCallback, useContext, useId, useMemo, useState } from "react";
import { useRevalidator } from "react-router";
import { toast } from "sonner";
import { BrandMark } from "@/components/brand";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from "@/components/ui/drawer";
import { useIsPhone } from "@/hooks/use-media-query";
import { useRootData, useT } from "@/lib/i18n";
import { SignInFlow, type SignInReason } from "./sign-in-flow";

interface SignInContextValue {
	/** Opens sign-in over the current page, so nobody loses their place. */
	openSignIn: (reason?: SignInReason, onDone?: (user: SessionUser) => void) => void;
}

const SignInContext = createContext<SignInContextValue | null>(null);

export function useSignIn(): SignInContextValue {
	const value = useContext(SignInContext);
	if (!value) throw new Error("useSignIn must be used inside <SignInProvider>");
	return value;
}

/** The sign-in popup on larger screens and a bottom sheet on phones. */
export function SignInProvider({ children }: { children: React.ReactNode }) {
	const t = useT();
	const isPhone = useIsPhone();
	const revalidator = useRevalidator();
	const { site } = useRootData();
	const titleId = useId();
	const [open, setOpen] = useState(false);
	const [reason, setReason] = useState<SignInReason>("signin");
	const [onDone, setOnDone] = useState<((user: SessionUser) => void) | null>(null);
	const [flowKey, setFlowKey] = useState(0);

	const openSignIn = useCallback(
		(r: SignInReason = "signin", done?: (user: SessionUser) => void) => {
			setReason(r);
			setOnDone(() => done ?? null);
			setFlowKey((k) => k + 1);
			setOpen(true);
		},
		[],
	);

	const handleSignedIn = useCallback(
		(user: SessionUser) => {
			setOpen(false);
			toast.success(t(`signIn.toast.${reason}`, { email: user.email }));
			onDone?.(user);
			void revalidator.revalidate();
		},
		[onDone, reason, revalidator, t],
	);

	const value = useMemo(() => ({ openSignIn }), [openSignIn]);
	const flow = (variant: "dialog" | "sheet") => (
		<SignInFlow
			key={flowKey}
			reason={reason}
			variant={variant}
			titleId={titleId}
			onSignedIn={handleSignedIn}
		/>
	);

	return (
		<SignInContext.Provider value={value}>
			{children}
			{isPhone ? (
				<Drawer open={open} onOpenChange={setOpen} repositionInputs>
					<DrawerContent
						aria-labelledby={titleId}
						className="rounded-t-[22px] border-0 px-5 pb-[calc(30px+env(safe-area-inset-bottom))] pt-1 before:hidden"
					>
						<DrawerTitle className="sr-only">{t("common.signIn")}</DrawerTitle>
						<DrawerDescription className="sr-only">
							{t("signIn.signin.sub")}
						</DrawerDescription>
						<div className="pt-3.5">{flow("sheet")}</div>
					</DrawerContent>
				</Drawer>
			) : (
				<Dialog open={open} onOpenChange={setOpen}>
					<DialogContent
						showCloseButton={false}
						aria-labelledby={titleId}
						className="w-[420px] max-w-[calc(100%-32px)] gap-[18px] rounded-2xl border-0 px-7 pb-[26px] pt-6 shadow-[0_24px_64px_-16px_rgba(0,0,0,0.35)] sm:max-w-[420px]"
						overlayClassName="bg-zinc-950/45 backdrop-blur-[2px]"
					>
						<DialogTitle className="sr-only">{t("common.signIn")}</DialogTitle>
						<DialogDescription className="sr-only">
							{t("signIn.signin.sub")}
						</DialogDescription>
						<div className="flex items-center gap-2">
							<BrandMark logoUrl={site.logoUrl} size={32} />
							<span className="flex-1" />
							<button
								type="button"
								onClick={() => setOpen(false)}
								aria-label={t("common.close")}
								className="flex size-8 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
							>
								<X className="size-[18px]" aria-hidden="true" />
							</button>
						</div>
						{flow("dialog")}
					</DialogContent>
				</Dialog>
			)}
		</SignInContext.Provider>
	);
}

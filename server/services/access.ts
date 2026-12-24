/** "Who can watch" in Settings › General. */
import type { Db } from "../db";
import type { SessionUser } from "../lib/session";
import { getSetting } from "../lib/settings";

/** Why someone can't watch lessons: they have to sign in, or they weren't invited. Null: they can. */
export type WatchGate = "sign-in" | "not-invited" | null;

/** The team can always watch. Invited: by an admin under Learners, or by booking a call. */
export async function watchGate(db: Db, user: SessionUser | null): Promise<WatchGate> {
	const mode = await getSetting(db, "access.mode");
	if (mode === "public") return null;
	if (!user) return "sign-in";
	return mode === "invite" && !user.role && !user.invited ? "not-invited" : null;
}

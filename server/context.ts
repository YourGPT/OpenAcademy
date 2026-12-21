import { createContext, type RouterContextProvider } from "react-router";
import type { Db } from "./db";
import type { AppEnv } from "./env";
import type { CurrentSession } from "./lib/session";
import type { Theme } from "./lib/theme";
import type { SiteInfo } from "./services/site";

/** What every page loader gets from the Worker: bindings, the database, the session and site basics. */
export interface AppContext {
	env: AppEnv;
	ctx: ExecutionContext;
	db: Db;
	session: CurrentSession | null;
	site: SiteInfo;
	/** The published theme (from KV). */
	theme: Theme;
}

export const appContext = createContext<AppContext>();

export function getAppContext(context: Readonly<RouterContextProvider>): AppContext {
	return context.get(appContext);
}

import type { AppEnv } from "../env";

export function turnstileEnabled(env: AppEnv): boolean {
	return Boolean(env.TURNSTILE_SECRET && env.TURNSTILE_SITE_KEY);
}

/** Checks a Turnstile token. Always passes when Turnstile isn't configured. */
export async function verifyTurnstile(
	env: AppEnv,
	token: string | undefined,
	request: Request,
): Promise<boolean> {
	if (!turnstileEnabled(env)) return true;
	if (!token) return false;
	const body = new FormData();
	body.append("secret", env.TURNSTILE_SECRET!);
	body.append("response", token);
	const ip = request.headers.get("cf-connecting-ip");
	if (ip) body.append("remoteip", ip);
	try {
		const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
			method: "POST",
			body,
		});
		const data = (await res.json()) as { success?: boolean };
		return data.success === true;
	} catch (error) {
		console.warn("Turnstile check failed", error);
		return false;
	}
}

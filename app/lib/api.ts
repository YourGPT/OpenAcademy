/** Calls the Hono API from the browser. Errors carry the API's error code. */
export class ApiError extends Error {
	constructor(
		public code: string,
		public status: number,
		public data: Record<string, unknown> = {},
	) {
		super(code);
	}
}

export async function api<T = Record<string, unknown>>(
	path: string,
	options: { method?: string; body?: unknown } = {},
): Promise<T> {
	const init: RequestInit = {
		method: options.method ?? (options.body === undefined ? "GET" : "POST"),
		credentials: "same-origin",
		headers: {},
	};
	if (options.body instanceof FormData) {
		init.body = options.body;
	} else if (options.body !== undefined) {
		init.body = JSON.stringify(options.body);
		(init.headers as Record<string, string>)["content-type"] = "application/json";
	}
	let res: Response;
	try {
		res = await fetch(`/api${path}`, init);
	} catch {
		throw new ApiError("network", 0);
	}
	const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
	if (!res.ok || data.ok === false) {
		throw new ApiError(String(data.error ?? `http_${res.status}`), res.status, data);
	}
	return data as T;
}

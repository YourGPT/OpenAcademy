/**
 * The management API, /api/v1: one route per operation, with an API key. It answers
 * `{ ok: true, data, pagination? }`, or `{ ok: false, error, message }`. The same operations are
 * tools of the MCP server at /api/mcp.
 */
import { Hono } from "hono";
import { APP_VERSION, siteOrigin } from "../../env";
import type { HonoEnv } from "../types";
import { OperationError, pathParams } from "./kit";
import { handleMcp } from "./mcp";
import { OPERATIONS } from "./operations";
import {
	asOperationError,
	authenticate,
	errorResponse,
	KEY_LIMIT,
	readBody,
	runOperation,
} from "./run";
import { fromQuery, objectField, toJsonSchema } from "./schema";

export const v1 = new Hono<HonoEnv>();

/** The API's description, the same for every academy, so it needs no key. */
v1.get("/openapi.json", (c) => {
	const paths: Record<string, Record<string, unknown>> = {};
	for (const op of OPERATIONS) {
		const inPath = (k: string) => pathParams(op).includes(k);
		const names = Object.keys(op.input);
		const params = names.filter((k) => inPath(k) || op.method === "GET");
		const body = names.filter((k) => !params.includes(k));
		paths[op.path] ??= {};
		paths[op.path][op.method.toLowerCase()] = {
			operationId: op.name,
			summary: op.title,
			description: `${op.description} ${op.access === "read" ? "Any key." : "Needs a read and write key."}`,
			parameters: params.map((k) => {
				const { description, ...schema } = toJsonSchema(op.input[k]);
				return {
					name: k,
					in: inPath(k) ? "path" : "query",
					required: inPath(k),
					description,
					schema,
				};
			}),
			...(body.length
				? {
						requestBody: {
							required: true,
							content: {
								"application/json": {
									schema: toJsonSchema(
										objectField(
											Object.fromEntries(body.map((k) => [k, op.input[k]])),
											(op.required ?? []).filter((k) => body.includes(k)),
										),
									),
								},
							},
						},
					}
				: {}),
			responses: {
				"200": { description: "{ ok: true, data, pagination? }" },
				default: { description: "{ ok: false, error, message }" },
			},
		};
	}
	return c.json({
		openapi: "3.1.0",
		info: {
			title: "Academy management API",
			version: APP_VERSION,
			description: `Send an API key from Settings › API keys & MCP as a bearer token. ${KEY_LIMIT} requests a minute per key.`,
		},
		servers: [{ url: `${siteOrigin(c.env, c.req.raw)}/api/v1` }],
		security: [{ key: [] }],
		components: { securitySchemes: { key: { type: "http", scheme: "bearer" } } },
		paths,
	});
});

for (const op of OPERATIONS) {
	v1.on(op.method, op.path.replace(/\{(\w+)\}/g, ":$1"), async (c) => {
		const req = await authenticate(c, "api");
		const query = fromQuery(op.input, c.req.query());
		let input: Record<string, unknown> = query;
		if (op.method !== "GET") {
			const body = (await readBody(c, op.maxBody)) ?? {};
			if (typeof body !== "object" || Array.isArray(body))
				throw new OperationError(400, "invalid_json");
			input = { ...query, ...body };
		}
		// The address decides which thing changes, whatever the body says.
		const result = await runOperation(req, op, { ...input, ...c.req.param() });
		c.header("cache-control", "no-store");
		return c.json({ ok: true, ...result });
	});
}

v1.all("*", async (c) => {
	await authenticate(c, "api");
	throw new OperationError(404, "not_found");
});
v1.onError((error) => errorResponse(asOperationError(error)));

export const mcp = new Hono<HonoEnv>();
mcp.all("/", handleMcp);
mcp.onError((error) => errorResponse(asOperationError(error)));

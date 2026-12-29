/**
 * Direct uploads to R2 through presigned URLs, and the bucket's CORS rule that lets the admin's
 * browser use them. Both need an R2 API token (R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY) and
 * R2_ACCOUNT_ID, because the Deploy button can't create tokens.
 */
import { AwsClient } from "aws4fetch";
import type { Db } from "../db";
import { type AppEnv, R2_BUCKET_NAME } from "../env";
import { setSetting } from "./settings";

/** Presigned URLs work for 15 minutes and for one object key only. */
export const PRESIGN_TTL_SEC = 15 * 60;

export interface R2KeyPresence {
	accountId: boolean;
	accessKeyId: boolean;
	secretAccessKey: boolean;
	all: boolean;
}

export function r2KeyPresence(env: AppEnv): R2KeyPresence {
	const accountId = Boolean(env.R2_ACCOUNT_ID?.trim());
	const accessKeyId = Boolean(env.R2_ACCESS_KEY_ID?.trim());
	const secretAccessKey = Boolean(env.R2_SECRET_ACCESS_KEY?.trim());
	return {
		accountId,
		accessKeyId,
		secretAccessKey,
		all: accountId && accessKeyId && secretAccessKey,
	};
}

function client(env: AppEnv): AwsClient {
	return new AwsClient({
		accessKeyId: env.R2_ACCESS_KEY_ID!.trim(),
		secretAccessKey: env.R2_SECRET_ACCESS_KEY!.trim(),
		service: "s3",
		region: "auto",
	});
}

export function bucketEndpoint(env: AppEnv, bucket = R2_BUCKET_NAME): string {
	return `https://${env.R2_ACCOUNT_ID!.trim()}.r2.cloudflarestorage.com/${bucket}`;
}

const encodeKey = (key: string) => key.split("/").map(encodeURIComponent).join("/");

/**
 * Signs a PUT. The content type is part of the signature, so R2 refuses the file unless the browser
 * sends exactly this one.
 */
async function signPut(env: AppEnv, url: URL, contentType: string, ttlSec: number) {
	url.searchParams.set("X-Amz-Expires", String(ttlSec));
	const signed = await client(env).sign(url.toString(), {
		method: "PUT",
		headers: { "content-type": contentType },
		// aws4fetch leaves the content type out unless it's told to sign every header.
		aws: { signQuery: true, allHeaders: true },
	});
	return signed.url;
}

/** A URL the browser can PUT one file of this type to, valid for 15 minutes. */
export async function presignPut(
	env: AppEnv,
	key: string,
	contentType: string,
	ttlSec = PRESIGN_TTL_SEC,
): Promise<string> {
	return signPut(env, new URL(`${bucketEndpoint(env)}/${encodeKey(key)}`), contentType, ttlSec);
}

/** Starts a multipart upload for a large file; returns its upload ID. */
export async function createMultipartUpload(
	env: AppEnv,
	key: string,
	contentType: string,
): Promise<string> {
	const res = await client(env).fetch(`${bucketEndpoint(env)}/${encodeKey(key)}?uploads`, {
		method: "POST",
		headers: { "content-type": contentType },
	});
	const xml = await res.text();
	const id = /<UploadId>([^<]+)<\/UploadId>/.exec(xml)?.[1];
	if (!res.ok || !id) throw new Error(`R2 refused the multipart upload (${res.status})`);
	return id;
}

/** A URL for one part of a multipart upload, valid for 15 minutes. */
export async function presignUploadPart(
	env: AppEnv,
	key: string,
	uploadId: string,
	partNumber: number,
	contentType: string,
	ttlSec = PRESIGN_TTL_SEC,
): Promise<string> {
	const url = new URL(`${bucketEndpoint(env)}/${encodeKey(key)}`);
	url.searchParams.set("partNumber", String(partNumber));
	url.searchParams.set("uploadId", uploadId);
	return signPut(env, url, contentType, ttlSec);
}

export async function completeMultipartUpload(
	env: AppEnv,
	key: string,
	uploadId: string,
	parts: { partNumber: number; etag: string }[],
): Promise<void> {
	const body = `<CompleteMultipartUpload>${parts
		.sort((a, b) => a.partNumber - b.partNumber)
		.map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${p.etag}</ETag></Part>`)
		.join("")}</CompleteMultipartUpload>`;
	const res = await client(env).fetch(
		`${bucketEndpoint(env)}/${encodeKey(key)}?uploadId=${encodeURIComponent(uploadId)}`,
		{ method: "POST", body, headers: { "content-type": "application/xml" } },
	);
	if (!res.ok) throw new Error(`R2 couldn't finish the upload (${res.status})`);
}

/** Drops a multipart upload that was never finished, and its parts. */
export async function abortMultipartUpload(
	env: AppEnv,
	key: string,
	uploadId: string,
): Promise<void> {
	const res = await client(env).fetch(
		`${bucketEndpoint(env)}/${encodeKey(key)}?uploadId=${encodeURIComponent(uploadId)}`,
		{ method: "DELETE" },
	);
	// 404: it was finished, or dropped already.
	if (!res.ok && res.status !== 404)
		throw new Error(`R2 couldn't stop the upload (${res.status})`);
}

export type R2CheckState =
	| "missing" // keys not set
	| "no-bucket" // bucket name unknown at build time
	| "invalid" // R2 refused the keys
	| "ready" // keys work and CORS allows SITE_URL
	| "cors-needed" // keys work; CORS couldn't be set (token can't edit bucket settings)
	| "error";

export interface R2Check {
	state: R2CheckState;
	keys: R2KeyPresence;
	bucket: string;
	origin: string;
	corsSet: boolean;
	message: string | null;
	/** The CORS rule to paste into the dashboard when the token can't set it. */
	corsJson: string;
}

export function corsRuleJson(origin: string): string {
	return JSON.stringify(
		[
			{
				AllowedOrigins: [origin],
				AllowedMethods: ["GET", "PUT", "HEAD"],
				AllowedHeaders: ["*"],
				ExposeHeaders: ["ETag"],
				MaxAgeSeconds: 3600,
			},
		],
		null,
		2,
	);
}

function corsRuleXml(origin: string): string {
	return `<CORSRule><AllowedOrigin>${origin}</AllowedOrigin><AllowedMethod>GET</AllowedMethod><AllowedMethod>PUT</AllowedMethod><AllowedMethod>HEAD</AllowedMethod><AllowedHeader>*</AllowedHeader><ExposeHeader>ETag</ExposeHeader><MaxAgeSeconds>3600</MaxAgeSeconds></CORSRule>`;
}

async function md5Base64(body: string): Promise<string> {
	const digest = await crypto.subtle.digest("MD5", new TextEncoder().encode(body));
	return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

/**
 * Checks the keys against the bucket and makes sure its CORS rule allows `origin`, adding the
 * rule when it's missing. Records the result for the System screen when `db` is given.
 */
export async function checkR2AndCors(env: AppEnv, origin: string, db?: Db): Promise<R2Check> {
	const keys = r2KeyPresence(env);
	const base: R2Check = {
		state: "missing",
		keys,
		bucket: R2_BUCKET_NAME,
		origin,
		corsSet: false,
		message: null,
		corsJson: corsRuleJson(origin),
	};
	const result = await (async (): Promise<R2Check> => {
		if (!keys.all) return base;
		if (!R2_BUCKET_NAME) {
			return {
				...base,
				state: "no-bucket",
				message: "The bucket name is missing from wrangler.jsonc.",
			};
		}
		try {
			const aws = client(env);
			const endpoint = bucketEndpoint(env);
			const list = await aws.fetch(`${endpoint}?list-type=2&max-keys=1`);
			if (list.status === 401 || list.status === 403) {
				return {
					...base,
					state: "invalid",
					message: `R2 refused the keys (${list.status}).`,
				};
			}
			if (list.status === 404) {
				return {
					...base,
					state: "invalid",
					message: `R2 can't find the bucket ${R2_BUCKET_NAME}.`,
				};
			}
			if (!list.ok)
				return { ...base, state: "error", message: `R2 answered ${list.status}.` };

			const current = await aws.fetch(`${endpoint}?cors`);
			let existing = "";
			if (current.ok) {
				existing = await current.text();
				if (existing.includes(`<AllowedOrigin>${origin}</AllowedOrigin>`)) {
					return { ...base, state: "ready", corsSet: true };
				}
			}
			const rules = existing.includes("<CORSRule>")
				? existing.replace(
						"</CORSConfiguration>",
						`${corsRuleXml(origin)}</CORSConfiguration>`,
					)
				: `<CORSConfiguration>${corsRuleXml(origin)}</CORSConfiguration>`;
			const body = rules.replace(/^<\?xml[^>]*>\s*/, "");
			const put = await aws.fetch(`${endpoint}?cors`, {
				method: "PUT",
				body,
				headers: {
					"content-type": "application/xml",
					"content-md5": await md5Base64(body),
				},
			});
			if (put.ok) return { ...base, state: "ready", corsSet: true };
			return {
				...base,
				state: "cors-needed",
				message:
					put.status === 403
						? "The token can read and write files but can't change bucket settings."
						: `R2 didn't accept the CORS rule (${put.status}).`,
			};
		} catch (error) {
			return {
				...base,
				state: "error",
				message: error instanceof Error ? error.message : String(error),
			};
		}
	})();

	if (db) {
		await setSetting(db, "r2.status", {
			checkedAt: Date.now(),
			ok: result.state === "ready",
			error: result.message,
			corsOrigin: result.corsSet ? origin : null,
		});
	}
	return result;
}

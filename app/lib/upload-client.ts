/** Browser side of folder uploads: reading a dropped folder and sending files to R2. */
import { ApiError, api } from "@/lib/api";

export interface PickedFile {
	path: string;
	file: File;
}

type Entry = FileSystemEntry & {
	isFile: boolean;
	isDirectory: boolean;
	file?: (cb: (f: File) => void, err: (e: unknown) => void) => void;
	createReader?: () => {
		readEntries: (cb: (e: Entry[]) => void, err: (e: unknown) => void) => void;
	};
};

async function readEntry(entry: Entry, prefix: string, out: PickedFile[]): Promise<void> {
	if (entry.isFile && entry.file) {
		const file = await new Promise<File>((resolve, reject) => entry.file!(resolve, reject));
		out.push({ path: `${prefix}${entry.name}`, file });
	} else if (entry.isDirectory && entry.createReader) {
		const reader = entry.createReader();
		for (;;) {
			const batch = await new Promise<Entry[]>((resolve, reject) =>
				reader.readEntries(resolve, reject),
			);
			if (!batch.length) break;
			for (const child of batch) await readEntry(child, `${prefix}${entry.name}/`, out);
		}
	}
}

/** Files from a drag and drop of one folder, with paths like "folder/captions/en.vtt". */
export async function filesFromDrop(items: DataTransferItemList): Promise<PickedFile[]> {
	const out: PickedFile[] = [];
	const entries = Array.from(items)
		.map((i) => i.webkitGetAsEntry?.() as Entry | null)
		.filter((e): e is Entry => Boolean(e));
	for (const entry of entries) await readEntry(entry, "", out);
	return out;
}

/** Files from <input webkitdirectory>. */
export function filesFromInput(list: FileList): PickedFile[] {
	return Array.from(list).map((file) => ({
		path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
		file,
	}));
}

/** The video's length, read from the file in the browser. */
export function videoDuration(file: File): Promise<number | null> {
	return new Promise((resolve) => {
		const url = URL.createObjectURL(file);
		const video = document.createElement("video");
		video.preload = "metadata";
		const done = (value: number | null) => {
			URL.revokeObjectURL(url);
			resolve(value);
		};
		video.onloadedmetadata = () =>
			done(Number.isFinite(video.duration) ? video.duration : null);
		video.onerror = () => done(null);
		setTimeout(() => done(null), 10_000);
		video.src = url;
	});
}

/** A file or part that didn't arrive. Status 0: no answer at all. */
class PutError extends Error {
	constructor(
		public status: number,
		message = `Upload failed (${status})`,
	) {
		super(message);
	}
}

/** PUTs a body with progress. Returns the response's ETag (for multipart parts). */
function put(
	url: string,
	body: Blob,
	contentType: string,
	onProgress: (loaded: number) => void,
	signal: AbortSignal,
): Promise<string | null> {
	return new Promise((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		xhr.open("PUT", url);
		xhr.setRequestHeader("content-type", contentType);
		xhr.upload.onprogress = (e) => onProgress(e.loaded);
		xhr.onload = () =>
			xhr.status >= 200 && xhr.status < 300
				? resolve(xhr.getResponseHeader("etag"))
				: reject(new PutError(xhr.status));
		xhr.onerror = () => reject(new PutError(0));
		xhr.onabort = () => reject(new DOMException("Aborted", "AbortError"));
		signal.addEventListener("abort", () => xhr.abort(), { once: true });
		xhr.send(body);
	});
}

/** Where to send one file, as the server answers it. */
export interface UploadTarget {
	path: string;
	size: number;
	contentType: string;
	url?: string;
	multipart?: { uploadId: string; partSize: number; urls: string[] };
}

export type SentParts = Record<string, { partNumber: number; etag: string }[]>;

/** Links work for 15 minutes. One this old is replaced before it's used. */
const LINK_AGE = 10 * 60_000;
/** Seconds before each new try of a file or part: about a minute without a connection. */
const RETRY_AFTER = [1, 3, 10, 20, 30];

/** Whether another try, with a new link, can still work. */
function mayRecover(error: unknown): boolean {
	if (error instanceof PutError && error.status === 403) return true; // the link ran out
	if (!(error instanceof PutError || error instanceof ApiError)) return false;
	return (
		error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500
	);
}

const pause = (ms: number, signal: AbortSignal) =>
	new Promise<void>((resolve, reject) => {
		const stop = () => {
			clearTimeout(timer);
			reject(new DOMException("Aborted", "AbortError"));
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", stop);
			resolve();
		}, ms);
		signal.addEventListener("abort", stop, { once: true });
	});

/**
 * Sends an upload's files, large ones in parts, a few at a time. Returns the parts, for R2 to join.
 * One that doesn't arrive is sent again, so a long upload survives a bad connection.
 */
export async function sendFiles(
	uploadId: string,
	targets: UploadTarget[],
	fileOf: (path: string) => Blob | undefined,
	onProgress: (sent: number) => void,
	cancelled: AbortSignal,
): Promise<SentParts> {
	cancelled.throwIfAborted();
	// Stops the rest when it's cancelled, and when one file fails for good.
	const stop = new AbortController();
	const { signal } = stop;
	const cancel = () => stop.abort();
	cancelled.addEventListener("abort", cancel, { once: true });
	const progress = new Map<string, number>();
	const report = (id: string, loaded: number) => {
		progress.set(id, loaded);
		let total = 0;
		for (const v of progress.values()) total += v;
		onProgress(total);
	};
	const linksMadeAt = Date.now();
	let anyArrived = false;
	const send = async (
		id: string,
		file: { path: string; part: number | null; url: string; body: Blob; type: string },
	) => {
		let { url } = file;
		let madeAt = linksMadeAt;
		for (let tries = 0; ; tries++) {
			signal.throwIfAborted();
			try {
				if (tries || Date.now() - madeAt > LINK_AGE) {
					const { path, part } = file;
					const link = await api<{ url: string }>(`/admin/uploads/${uploadId}/link`, {
						body: { path, part },
					});
					url = link.url;
					madeAt = Date.now();
					signal.throwIfAborted();
				}
				const etag = await put(url, file.body, file.type, (n) => report(id, n), signal);
				anyArrived = true;
				return etag;
			} catch (error) {
				signal.throwIfAborted();
				if (!mayRecover(error)) throw error;
				report(id, 0);
				// When nothing has arrived at all, it's more likely the setup than the connection.
				if (tries >= (anyArrived ? RETRY_AFTER.length : 1)) {
					if (error instanceof PutError && error.status) throw error;
					throw new Error(
						anyArrived
							? "The connection was lost. Try again."
							: "Network error. Check the bucket's CORS rule in Settings › System.",
					);
				}
				await pause(RETRY_AFTER[tries] * 1000, signal);
			}
		}
	};
	const parts: SentParts = {};
	const tasks: (() => Promise<void>)[] = [];
	for (const t of targets) {
		const file = fileOf(t.path);
		if (!file) throw new Error(`Missing ${t.path}`);
		if (t.multipart) {
			const mp = t.multipart;
			parts[t.path] = [];
			mp.urls.forEach((url, i) => {
				tasks.push(async () => {
					const etag = await send(`${t.path}#${i}`, {
						path: t.path,
						part: i + 1,
						url,
						body: file.slice(i * mp.partSize, (i + 1) * mp.partSize),
						type: t.contentType,
					});
					if (!etag)
						throw new Error("R2 didn't return an ETag. Check the bucket's CORS rule.");
					parts[t.path].push({ partNumber: i + 1, etag });
				});
			});
		} else if (t.url) {
			const url = t.url;
			tasks.push(async () => {
				await send(t.path, {
					path: t.path,
					part: null,
					url,
					body: file,
					type: t.contentType,
				});
			});
		}
	}
	try {
		await pool(tasks, 4);
	} finally {
		stop.abort();
		cancelled.removeEventListener("abort", cancel);
	}
	return parts;
}

/** Runs tasks with at most `limit` at a time. */
export async function pool<T>(tasks: (() => Promise<T>)[], limit: number): Promise<T[]> {
	const results: T[] = new Array(tasks.length);
	let next = 0;
	const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
		while (next < tasks.length) {
			const i = next++;
			results[i] = await tasks[i]();
		}
	});
	await Promise.all(workers);
	return results;
}

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	const units = ["KB", "MB", "GB", "TB"];
	let value = bytes / 1024;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

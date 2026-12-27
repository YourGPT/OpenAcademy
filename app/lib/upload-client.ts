/** Browser side of folder uploads: reading a dropped folder and sending files to R2. */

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

/** PUTs a body with progress. Returns the response's ETag (for multipart parts). */
export function put(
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
				: reject(new Error(`Upload failed (${xhr.status})`));
		xhr.onerror = () =>
			reject(new Error("Network error. Check the bucket's CORS rule in Settings › System."));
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

/** Sends files, large ones in parts, a few at a time. Returns the parts, for R2 to join. */
export async function sendFiles(
	targets: UploadTarget[],
	fileOf: (path: string) => Blob | undefined,
	onProgress: (sent: number) => void,
	signal: AbortSignal,
): Promise<SentParts> {
	const progress = new Map<string, number>();
	const report = (id: string, loaded: number) => {
		progress.set(id, loaded);
		let total = 0;
		for (const v of progress.values()) total += v;
		onProgress(total);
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
					const chunk = file.slice(i * mp.partSize, (i + 1) * mp.partSize);
					const etag = await put(
						url,
						chunk,
						t.contentType,
						(n) => report(`${t.path}#${i}`, n),
						signal,
					);
					if (!etag)
						throw new Error("R2 didn't return an ETag. Check the bucket's CORS rule.");
					parts[t.path].push({ partNumber: i + 1, etag });
				});
			});
		} else if (t.url) {
			const url = t.url;
			tasks.push(async () => {
				await put(url, file, t.contentType, (n) => report(t.path, n), signal);
			});
		}
	}
	await pool(tasks, 4);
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

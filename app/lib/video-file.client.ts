/**
 * Reads an MP4 in the browser, before it's uploaded: its sound, for the academy to make captions
 * from, and a cover and scrub pictures. The file itself isn't changed.
 *
 * ".client" keeps this out of the Worker, which has a size limit, and mediabunny (which reads the
 * MP4) loads only when a video needs it.
 */
import { once } from "./chapter-times";

export interface Sound {
	pieces: { start: number; from: number; to: number; blob: Blob }[];
	problem: "no_sound" | "unreadable" | null;
}

/** Pieces are at most this long, and shorter when the sound has a high quality. */
const PIECE_SECONDS = 300;
const PIECE_BYTES = 5 * 1024 * 1024;
/** Each piece starts a little early and ends a little late, so no word is lost at an edge. */
const OVERLAP = 2;

/** Copies the sound out as short .m4a files, without converting it. Takes a second or two per GB. */
export async function readSound(file: File, signal: AbortSignal): Promise<Sound> {
	const none = (problem: Sound["problem"]): Sound => ({ pieces: [], problem });
	try {
		const {
			ALL_FORMATS,
			BlobSource,
			BufferTarget,
			EncodedAudioPacketSource,
			EncodedPacketSink,
			Input,
			Mp4OutputFormat,
			Output,
		} = await import("mediabunny");
		const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
		const track = await input.getPrimaryAudioTrack();
		if (!track) return none("no_sound");
		const format = new Mp4OutputFormat();
		const { codec } = track;
		const decoderConfig = await track.getDecoderConfig();
		if (!codec || !decoderConfig || !format.getSupportedAudioCodecs().includes(codec))
			return none("unreadable");
		const { averageBitrate } = await track.computePacketStats(500);
		const length = Math.max(
			30,
			Math.min(PIECE_SECONDS, Math.floor((PIECE_BYTES * 8) / Math.max(1, averageBitrate))),
		);

		const open = new Map<number, { start: number; end: number; add: AddPacket }>();
		type Packet = Parameters<InstanceType<typeof EncodedAudioPacketSource>["add"]>[0];
		type AddPacket = (packet: Packet) => Promise<void>;
		const outputs = new Map<number, () => Promise<Blob>>();
		const pieces: Sound["pieces"] = [];
		const begin = async (index: number, start: number) => {
			const target = new BufferTarget();
			const output = new Output({ format: new Mp4OutputFormat(), target });
			const source = new EncodedAudioPacketSource(codec);
			output.addAudioTrack(source);
			await output.start();
			let first = true;
			const piece = {
				start,
				end: start,
				add: async (packet: Packet) => {
					await source.add(
						packet.clone({ timestamp: packet.timestamp - start }),
						first ? { decoderConfig } : undefined,
					);
					first = false;
					piece.end = packet.timestamp + packet.duration;
				},
			};
			open.set(index, piece);
			outputs.set(index, async () => {
				await output.finalize();
				return new Blob([target.buffer!], { type: "audio/mp4" });
			});
			return piece;
		};
		const close = async (index: number) => {
			const piece = open.get(index)!;
			const blob = await outputs.get(index)!();
			open.delete(index);
			outputs.delete(index);
			const from = Math.max(piece.start, index * length);
			const to = Math.min(piece.end, (index + 1) * length);
			// The last piece can hold only the overlap, which the piece before it has too.
			if (to - from > 0.1)
				pieces.push({ start: Math.max(0, piece.start), from: Math.max(0, from), to, blob });
		};
		for await (const packet of new EncodedPacketSink(track).packets()) {
			if (signal.aborted) throw signal.reason;
			const t = Math.max(0, packet.timestamp);
			const firstPiece = Math.max(0, Math.floor((t - OVERLAP) / length));
			const lastPiece = Math.floor((t + OVERLAP) / length);
			for (const index of [...open.keys()]) if (index < firstPiece) await close(index);
			for (let index = firstPiece; index <= lastPiece; index++) {
				const piece = open.get(index) ?? (await begin(index, packet.timestamp));
				await piece.add(packet);
			}
		}
		for (const index of [...open.keys()]) await close(index);
		return pieces.length ? { pieces, problem: null } : none("no_sound");
	} catch (error) {
		if (signal.aborted) throw error;
		console.warn("Couldn't read the video's sound", error);
		return none("unreadable");
	}
}

/**
 * A language's audio as an .m4a file, which is what the player reads. An .m4a goes as it is. The
 * sound of another file, such as an .mp3 or a dubbed .mp4, is taken out and converted if needed.
 */
export async function audioFile(
	file: File,
	signal: AbortSignal,
): Promise<
	{ ok: true; file: File; duration: number } | { ok: false; problem: "no_sound" | "unreadable" }
> {
	try {
		const {
			ALL_FORMATS,
			BlobSource,
			BufferTarget,
			Conversion,
			Input,
			Mp4OutputFormat,
			Output,
		} = await import("mediabunny");
		const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
		const track = await input.getPrimaryAudioTrack();
		if (!track) return { ok: false, problem: "no_sound" };
		const duration = await track.computeDuration();
		if (
			track.codec === "aac" &&
			/\.m4a$/i.test(file.name) &&
			!(await input.getPrimaryVideoTrack())
		)
			return { ok: true, file, duration };
		const target = new BufferTarget();
		const conversion = await Conversion.init({
			input,
			output: new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target }),
			video: { discard: true },
			audio: { codec: "aac", bitrate: 128_000 },
			showWarnings: false,
		});
		if (!conversion.isValid) return { ok: false, problem: "unreadable" };
		const stop = () => void conversion.cancel();
		signal.addEventListener("abort", stop, { once: true });
		await conversion.execute();
		signal.throwIfAborted();
		return {
			ok: true,
			file: new File([target.buffer!], "audio.m4a", { type: "audio/mp4" }),
			duration,
		};
	} catch (error) {
		if (signal.aborted) throw signal.reason;
		console.warn("Couldn't read the audio", error);
		return { ok: false, problem: "unreadable" };
	}
}

/** Draws a picture at most `width` wide, as WebP, or as JPEG in browsers that can't write WebP. */
async function drawn(
	source: CanvasImageSource,
	size: { width: number; height: number },
	width: number,
): Promise<Blob | null> {
	if (!size.width || !size.height) return null;
	const scale = Math.min(1, width / size.width);
	const canvas = document.createElement("canvas");
	canvas.width = Math.round(size.width * scale);
	canvas.height = Math.round(size.height * scale);
	canvas.getContext("2d")!.drawImage(source, 0, 0, canvas.width, canvas.height);
	const as = (type: string) =>
		new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.8));
	const webp = await as("image/webp");
	return webp?.type === "image/webp" ? webp : as("image/jpeg");
}

/** An image file someone chose, or null when the browser can't show it. */
export async function pictureOf(file: File, width: number): Promise<Blob | null> {
	const image = await createImageBitmap(file).catch(() => null);
	return image ? drawn(image, image, width) : null;
}

/** The video's picture at a time, or the one on screen. */
export async function frameOf(
	video: HTMLVideoElement,
	width: number,
	at?: number | null,
): Promise<Blob | null> {
	const limit = AbortSignal.timeout(20_000);
	try {
		if (at !== undefined && at !== null && Math.abs(video.currentTime - at) > 0.05) {
			video.pause();
			const seeked = once(video, "seeked", 15_000, limit);
			video.currentTime = at;
			await seeked;
		}
		if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
			const loaded = once(video, "loadeddata", 15_000, limit);
			// Before it's played, a browser may have read only the length.
			if (video.preload !== "auto") video.preload = "auto";
			await loaded;
		}
	} catch {
		return null;
	}
	return drawn(video, { width: video.videoWidth, height: video.videoHeight }, width);
}

/** One row of small pictures, as the player's scrub preview expects. */
const STORY_WIDTH = 160;
const STORY_HEIGHT = 90;
const STORY_FRAMES = 60;
const POSTER_WIDTH = 1280;

/**
 * poster.webp and storyboard.webp from the video. Without them the lesson works too, so a video
 * this browser can't play, or a browser that can't write WebP, just gets none.
 */
export async function makePictures(
	file: File,
	signal: AbortSignal,
): Promise<{ path: string; file: File }[]> {
	const limit = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
	const url = URL.createObjectURL(file);
	const video = document.createElement("video");
	const webp = async (canvas: HTMLCanvasElement, name: string) => {
		const blob = await new Promise<Blob | null>((resolve) =>
			canvas.toBlob(resolve, "image/webp", 0.75),
		);
		return blob?.type === "image/webp"
			? [{ path: name, file: new File([blob], name, { type: blob.type }) }]
			: [];
	};
	const canvasOf = (width: number, height: number) => {
		const canvas = document.createElement("canvas");
		canvas.width = width;
		canvas.height = height;
		return { canvas, draw: canvas.getContext("2d")! };
	};
	try {
		video.muted = true;
		video.playsInline = true;
		video.preload = "auto";
		const loaded = once(video, "loadeddata", 15_000, limit);
		video.src = url;
		await loaded;
		const { videoWidth, videoHeight, duration } = video;
		if (!videoWidth || !videoHeight || !Number.isFinite(duration)) return [];
		const show = async (time: number) => {
			const seeked = once(video, "seeked", 5_000, limit);
			video.currentTime = time;
			await seeked;
		};

		// A little into the video: many start with a black or empty picture.
		await show(Math.min(5, duration * 0.1));
		const scale = Math.min(1, POSTER_WIDTH / videoWidth);
		const poster = canvasOf(Math.round(videoWidth * scale), Math.round(videoHeight * scale));
		poster.draw.drawImage(video, 0, 0, poster.canvas.width, poster.canvas.height);

		const frames = Math.max(1, Math.min(STORY_FRAMES, Math.round(duration / 3)));
		const story = canvasOf(frames * STORY_WIDTH, STORY_HEIGHT);
		story.draw.fillRect(0, 0, story.canvas.width, STORY_HEIGHT);
		const fit = Math.min(STORY_WIDTH / videoWidth, STORY_HEIGHT / videoHeight);
		const [w, h] = [videoWidth * fit, videoHeight * fit];
		for (let i = 0; i < frames; i++) {
			await show(((i + 0.5) / frames) * duration);
			story.draw.drawImage(
				video,
				i * STORY_WIDTH + (STORY_WIDTH - w) / 2,
				(STORY_HEIGHT - h) / 2,
				w,
				h,
			);
		}
		return [
			...(await webp(poster.canvas, "poster.webp")),
			...(await webp(story.canvas, "storyboard.webp")),
		];
	} catch (error) {
		if (signal.aborted) throw error;
		return [];
	} finally {
		video.removeAttribute("src");
		video.load();
		URL.revokeObjectURL(url);
	}
}

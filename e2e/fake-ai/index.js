import { WorkerEntrypoint } from "cloudflare:workers";

/** Stands in for Workers AI in the browser tests: every recording says the same two sentences. */
export class FakeAI extends WorkerEntrypoint {
	run() {
		const say = (start, text) => {
			const words = text.split(" ").map((w, i) => ({
				word: ` ${w}`,
				start: start + i * 0.4,
				end: start + i * 0.4 + 0.3,
			}));
			return { start, end: words[words.length - 1].end, text: ` ${text}`, words };
		};
		return { segments: [say(1, "Welcome to Your GBT academy."), say(6, "This is the end.")] };
	}
}

export default { fetch: () => new Response("Only for tests") };

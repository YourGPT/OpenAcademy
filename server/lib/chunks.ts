/**
 * D1 binds at most 100 values per query, so a long `IN (…)` list fails. Lists of IDs that can
 * grow with the academy (lessons, chapters, learners, courses) go through `inChunks`: slices of
 * 90 leave room for the query's other values.
 */
export const ID_CHUNK = 90;

/** Runs `run` on slices of `ids` (duplicates dropped) and joins the rows. */
export async function inChunks<T, R>(
	ids: readonly T[],
	run: (chunk: T[]) => Promise<R[]>,
	size = ID_CHUNK,
): Promise<R[]> {
	const unique = [...new Set(ids)];
	const out: R[] = [];
	for (let i = 0; i < unique.length; i += size)
		out.push(...(await run(unique.slice(i, i + size))));
	return out;
}

/**
 * Counts how often a request has to wait for D1. Queries sent together are one wait; a query sent
 * after another came back is one more. In production each wait is a round trip to the database's
 * region (often 100 ms or more), so this is what makes a page slow, and it doesn't show locally.
 * `connections` is the most that were open at once: past six, D1 makes the rest wait too.
 */
export function countWaits(d1: D1Database) {
	let returned = 0;
	let open = 0;
	const stats = { waits: 0, connections: 0 };
	const real = new WeakMap<object, D1PreparedStatement>();

	async function track<T>(run: () => Promise<T>): Promise<T> {
		const wait = returned + 1;
		stats.waits = Math.max(stats.waits, wait);
		stats.connections = Math.max(stats.connections, ++open);
		try {
			return await run();
		} finally {
			open--;
			returned = Math.max(returned, wait);
		}
	}

	function wrap(stmt: D1PreparedStatement): D1PreparedStatement {
		const wrapped = {
			bind: (...values: unknown[]) => wrap(stmt.bind(...values)),
			first: (column?: string) =>
				track(() => (column === undefined ? stmt.first() : stmt.first(column))),
			run: () => track(() => stmt.run()),
			all: () => track(() => stmt.all()),
			raw: (options?: { columnNames?: false }) => track(() => stmt.raw(options)),
		} as unknown as D1PreparedStatement;
		real.set(wrapped, stmt);
		return wrapped;
	}

	const db = {
		prepare: (sql: string) => wrap(d1.prepare(sql)),
		// One round trip, however many statements it holds.
		batch: (stmts: D1PreparedStatement[]) =>
			track(() => d1.batch(stmts.map((s) => real.get(s) ?? s))),
		exec: (sql: string) => track(() => d1.exec(sql)),
	} as unknown as D1Database;
	return { db, stats };
}

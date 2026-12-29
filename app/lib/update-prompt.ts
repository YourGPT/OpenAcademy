/**
 * The text the Owner copies from Settings › System into an AI coding tool, which then updates the
 * academy through its own repo. That keeps the same Worker and database. Pure, and has no secrets.
 */
export interface UpdatePromptInput {
	current: string;
	latest: string;
	/** The academy's own "owner/name" on GitHub, or null when it isn't known. */
	repo: string | null;
	/** `name` in wrangler.jsonc. */
	worker: string;
	address: string;
	/** The live values of the variables in wrangler.jsonc. Never secrets. */
	variables: Record<string, string>;
}

export function updatePrompt(i: UpdatePromptInput): string {
	const repo = i.repo
		? `${i.repo} on GitHub. It may be private.`
		: `ask me for it. In Cloudflare, it's under Workers & Pages › ${i.worker} › Settings › Builds. If nothing is connected there, it's the folder I deployed from.`;

	return `Update my YourGPT Academy from version ${i.current} to the latest release, which was ${i.latest} when I copied this.

MY ACADEMY
- Address: ${i.address}
- Code: ${repo}
- Cloudflare Worker: ${i.worker}

ITS VARIABLES RIGHT NOW (none are secret)
${Object.entries(i.variables)
	.map(([name, value]) => `- ${name}: ${value}`)
	.join("\n")}

RULES
- Update the Worker and database I already have. A deploy with other names or IDs in wrangler.jsonc makes a second, empty academy, so never deploy YourGPT/OpenAcademy as it is.
- Don't create, rename or delete a Worker, database, bucket or queue. If the release needs a new one, ask me first.
- Never ask me to paste a password, key or token here. If you need access, have me sign in with "gh auth login" or "npx wrangler login".
- Nothing goes live before I say OK.

STEPS
1. Clone my repo, or use the copy I already have, with the newest code of its default branch. This may be a new computer: if Git, Node.js 22.19 or newer, or GitHub's "gh" is missing, help me install it. If you can't open the repo, help me sign in. If it no longer exists, see the end.
2. Check that it's the right one. In wrangler.jsonc, "name" must be "${i.worker}", and the database must have a "database_id". If the name is different, stop and tell me. If only the ID is missing, take it from the live Worker, as at the end. In package.json, "version" should be ${i.current}. If it's newer, an update was merged but isn't live: find out why instead of updating again.
3. Run "node scripts/update-academy.mjs". It puts the update on a new local branch, academy-update/VERSION, and prints what changed. My own changes stay. Switch to that branch.
4. If there's an UPDATE-CONFLICTS.md, follow it. Keep what my change and the release both do, and ask me when you're not sure. Then delete that file and commit.
5. The update must not change or remove a variable I have. In wrangler.jsonc, make "vars" match the list above: where they differ, the list is right. If "vars" has others with a value, ask me if I changed them in the Cloudflare dashboard. "keep_vars" must be true, which keeps the variables that are only in the Cloudflare dashboard. Tell me which new ones the release adds.
6. Run "npm ci", "npm test" and "npm run build". Fix what the update broke.
7. Push the branch and open a pull request in my own repo${i.repo ? `, with "gh pr create --repo ${i.repo}"` : ""}. Tell me in plain words what's new, what changes in the database and what I have to do by hand. Then wait for my OK.
8. After my OK, note the time in UTC and tell me: the database can go back to it ("Going back" in README.md). Then merge the pull request.
9. Cloudflare now builds it, updates the database and deploys to the same Worker. If no build starts because the repo isn't connected, get the merged code and run "npx wrangler deployments list". If it doesn't find the Worker, you're in the wrong Cloudflare account: stop. If it does, run "npm run deploy".
10. If the build fails, the old version stays live: show me the error. If it works, check that ${i.address} opens, and ask me to look at the version in Settings › System.

ONLY IF MY REPO NO LONGER EXISTS
1. Tell me that code changes I made only there are lost, and ask if I have another copy. Wait for my answer.
2. Clone YourGPT/OpenAcademy at the tag v${i.current}, and push it to a new private repo of mine.
3. Read what the live Worker uses. "npx wrangler deployments status --name ${i.worker} --json" shows its version ID, "npx wrangler versions view VERSION_ID --name ${i.worker} --json" its bindings, and "npx wrangler d1 list --json" the database's name.
4. Put those in wrangler.jsonc: the Worker's name, the database's name and ID, the KV ID, the bucket's name, and the queues' names everywhere they appear. Show me the result. If you can't find one, stop: don't guess, and don't let the deploy create it.
5. Go on from step 2. The new repo isn't connected to Cloudflare, so step 9 uses "npm run deploy".
`;
}

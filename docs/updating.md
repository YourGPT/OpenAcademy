# Updating

Start with the steps under [Updating](../README.md#updating) in the README. This page covers the rest.

## What the update does

What the update does with your copy:

- **`wrangler.jsonc`**: your IDs, names and values stay, and new settings are added. A default that the code depends on, such as `compatibility_date`, is updated only if you never changed it.
- **Your own code changes** stay. Where you and the release changed the same lines, the pull request is marked as having conflicts, and the file shows both versions. Builds and deploys stop until you fix them and delete `UPDATE-CONFLICTS.md`, so your live academy isn't affected.
- **Files in `.github/workflows`** are never changed, because GitHub doesn't let an Action do that. The pull request lists the ones to copy yourself.

**Dashboard variables:** each deploy replaces the variables set in the Cloudflare dashboard with the ones under `vars` in `wrangler.jsonc`. If you changed one there, such as `SITE_URL` or `R2_ACCOUNT_ID`, put the same value in `wrangler.jsonc` before you merge. Secrets aren't affected.

If your repo isn't on GitHub, run `node scripts/update-academy.mjs` in a clone of it. It makes a local branch with the same update, for you to push and merge.

### Going back

Migrations run before the new version goes live, and going back to older code doesn't undo them. Before you merge an update that changes the database, save a restore point. `YOUR_DATABASE` is the `database_name` in your `wrangler.jsonc`:

```bash
npx wrangler d1 time-travel info YOUR_DATABASE
```

It prints a bookmark. If something goes wrong after the update:

1. In the Cloudflare dashboard, open your Worker's **Deployments** and roll back to the version before. Revert the pull request on GitHub too, or the next build deploys it again. Often this is enough.
2. If the older version doesn't work with the changed database, restore the database as well:

    ```bash
    npx wrangler d1 time-travel restore YOUR_DATABASE --bookmark=BOOKMARK
    ```

**Restoring replaces the whole database.** Everything saved after that point is lost: new learners, progress, exam results, certificates and settings. Files in R2 aren't restored. The command prints another bookmark that undoes the restore. [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) goes back 30 days on Workers Paid.

### Publishing a release

For maintainers. The update compares two release tags, so each release needs a tag that matches `version` in `package.json`, such as `v1.4.0`. Change `version` only in the commit you release, and tag it right away: a copy made in between calls itself up to date until the release after it. The update works out which commit of `main` such a copy came from, and stops if the copy looks older than its version. When you change the update workflow, change `scripts/update-academy.yml` and the link under "Updating" too. A test checks both.

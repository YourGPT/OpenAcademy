# Updating

The short version is under [Updating](../README.md#updating) in the README. Use the link there to add the workflow: it only works from the README in your own repo.

## Before your first update

1. Look for `.github/workflows/update-academy.yml` in your repo. Copies made by the Deploy button don't have it, because Cloudflare can't add workflow files. If it's missing, open the README **in your own repo**, follow the link under Updating to add it, and choose **Commit changes**. Or make a file with that name yourself, and paste in [`scripts/update-academy.yml`](../scripts/update-academy.yml).
2. In your repo on GitHub, open **Settings › Actions › General**. Under **Workflow permissions**, turn on **Allow GitHub Actions to create and approve pull requests**, and save. In an organization, an owner may have to allow it there first. If your copy is a fork, also open the **Actions** tab and turn workflows on.

## Each update

1. In your repo, open **Actions › Update academy** and choose **Run workflow**. It opens a pull request with everything that changed between your version and the latest release, or says you're up to date.
2. Read the pull request. It lists new settings, database changes and anything to do by hand. The tests run after you choose **Approve workflows to run**.
3. Merge it. Cloudflare builds and deploys it, and `npm run deploy` applies new database migrations first.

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

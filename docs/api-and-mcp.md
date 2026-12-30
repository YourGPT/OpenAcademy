# API and MCP

Manage the academy from your own scripts, or from an AI app such as Claude. Owners and Admins make keys in **Settings › API keys & MCP**.

- **A key** is read-only, or read and write, and expires after 30, 90 or 365 days, or never. It's shown once; the database keeps only its SHA-256 hash.
- **It acts as the person who made it**, with the role and courses they have at that moment. It's revoked when they leave the team, and can be revoked on the page at any time.
- **It can't** change API keys, team members, ownership or deploy settings, export the database, or read webhook addresses and other secrets.
- **Limits:** 120 requests a minute per key, 20 calls an hour to invite learners, and 200 to upload files.
- Changes made with a key are listed on the page and in Team activity, with the key's name.

A read-only key still sees learners' names and emails. Keep keys out of code and chats.

### HTTP API

```bash
curl https://academy.example.com/api/v1/courses -H "Authorization: Bearer YOUR_API_KEY"
```

`/api/v1` covers courses, lessons, translations, exams, certificates, learners, invites, analytics, audiences (read only), share links, pages, components, the asset library, the appearance, general settings, and email switches and templates. `/api/v1/openapi.json` describes every endpoint and needs no key.

- Answers are `{ "ok": true, "data": … }`. Lists take `page` and `perPage` (100 at most) and add `pagination`.
- Errors are `{ "ok": false, "error": "not_found", "message": "…" }` with a matching HTTP status. `invalid_input` adds `issues`, one per field. A 429 has a `Retry-After` header.
- `PATCH` changes only the fields you send.

`POST /assets` adds an image, PDF or font to the asset library, as SVG code (`svg`), Base64 (`data`, up to 4 MB) or a public https address to copy from (`url`). Put the `url` it answers with in an image field or a link, or in a course's `coverUrl` (`PATCH /courses/{courseId}`), which also takes a public https address. The course keeps its own copy.

Videos are uploaded in the admin, not through the API. So are logos and code for `<head>`: that code runs with each visitor's session, so a key can't read or change it.

**Pages and emails:**

- Creating or editing a page changes only its draft. `POST /pages/{pageId}/publish` makes it public, now or at `publishAt`. It refuses a page with unfinished sections unless you send `publishAnyway`.
- `GET /section-types` lists what pages are built from. In `sections` (and an email's `blocks`), send `{ "id": "…" }` alone to keep one as it is, or with the fields that change. Ones you leave out are removed.
- Anything that can't be used, such as an unknown field or a link that isn't allowed, is an `invalid_input` error, and nothing is saved.
- A change to a component shows at once on every published page that uses it, and a change to an email template is in the next email sent. A change to the appearance (colors, font, header, footer, menus, custom CSS, template) is on the live site at once. None of them has a draft. `GET /appearance` returns the theme as a file; keep it to go back with `POST /appearance/import`.
- Code components need an Owner or Admin. Only the Owner can let them run scripts, in Settings › System, never with a key.

### MCP

The same operations are tools of an MCP server at `/api/mcp` (Streamable HTTP, with the key as a bearer token). With a read-only key, an AI app sees only the tools that read. Tools that delete, revoke, publish, change settings or take effect at once are marked destructive, so apps can ask you first.

```bash
claude mcp add --transport http academy https://academy.example.com/api/mcp --header "Authorization: Bearer YOUR_API_KEY"
```

In the Claude app, add a custom connector with that address, and put `Authorization` with `Bearer YOUR_API_KEY` under request headers. Claude connects from the internet, so this needs a deployed academy.

The server speaks MCP 2026-07-28, 2025-11-25 and 2025-06-18. To add an operation, add an entry to `server/api/v1/operations.ts` (or `pages.ts`, `components.ts` or `emails.ts` beside it): it becomes an endpoint, a tool and part of `openapi.json`.

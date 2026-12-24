import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { open, reload } from "./helpers";

// Settings › API keys & MCP, with the admin session 4-growth.spec.ts saved.

test("makes a key, uses it over HTTP and MCP, then revokes it", async ({ browser, playwright }) => {
	const state = JSON.parse(
		readFileSync(new URL("../.wrangler/e2e/admin-state.json", import.meta.url), "utf8"),
	);
	const page = await (await browser.newContext({ storageState: state })).newPage();
	await open(page, "/admin/settings/api");
	await page.getByRole("button", { name: "New key" }).click();
	await page.getByLabel("Name").fill("Playwright script");
	await page.getByRole("radio", { name: "Read and write" }).click();
	await page.getByRole("button", { name: "Create key" }).click();

	// The key is shown once.
	const dialog = page.getByRole("dialog", { name: "Copy your key now" });
	const token = (await dialog.locator("pre").first().innerText()).trim();
	expect(token).toMatch(/^yga_[\w-]{43}$/);
	await expect(dialog.locator("pre").nth(1)).toContainText(`Bearer ${token}`);
	await dialog.getByRole("button", { name: "I've copied it" }).click();
	const row = page.getByRole("row").filter({ hasText: "Playwright script" });
	await expect(row).toContainText(token.slice(0, 10));
	await expect(row).toContainText("Read and write");
	await reload(page);
	expect(await page.content()).not.toContain(token);

	// A script with no cookies.
	const script = await playwright.request.newContext({
		baseURL: test.info().project.use.baseURL,
		extraHTTPHeaders: { authorization: `Bearer ${token}` },
	});
	const title = `Made with a key ${Date.now()}`;
	const made = await script.post("/api/v1/courses", { data: { title } });
	expect(made.ok()).toBe(true);
	const { data } = (await made.json()) as { data: { id: string } };
	const called = await script.post("/api/mcp", {
		data: {
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: "get_course", arguments: { courseId: data.id } },
		},
	});
	expect(await called.text()).toContain(title);

	// An AI app builds a page: a component, a draft that visitors can't see, then publishing.
	const tool = async (name: string, args: unknown) => {
		const res = await script.post("/api/mcp", {
			data: {
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: { name, arguments: args },
			},
		});
		const { result } = await res.json();
		expect(result.isError, result.content[0].text).toBe(false);
		return JSON.parse(result.content[0].text).data;
	};
	const component = await tool("create_component", {
		name: `Notice ${Date.now()}`,
		kind: "code",
		html: "<p>{{ note }}</p>",
		fields: [{ key: "note", label: "Note", type: "text", perLanguage: true }],
	});
	const draft = await tool("create_page", {
		name: `Made by AI ${Date.now()}`,
		sections: [
			{ type: "text", text: { en: { heading: "Written through MCP" } } },
			{
				type: "component",
				componentId: component.id,
				text: { en: { note: "Filled in through MCP" } },
			},
		],
	});
	const visitor = await (await browser.newContext()).newPage();
	expect((await visitor.goto(draft.path))?.status()).toBe(404);
	await tool("publish_page", { pageId: draft.id });
	await open(visitor, draft.path);
	await expect(visitor.getByRole("heading", { name: "Written through MCP" })).toBeVisible();
	await expect(visitor.frameLocator("iframe").getByText("Filled in through MCP")).toBeVisible();
	await visitor.context().close();
	await open(page, `/admin/pages/${draft.id}`);
	await expect(page.getByText("Published", { exact: true }).first()).toBeVisible();
	await open(page, "/admin/settings/api");
	await tool("delete_page", { pageId: draft.id });
	await tool("delete_component", { componentId: component.id });

	await reload(page);
	await expect(
		page.getByText("created a course with the API key “Playwright script”"),
	).toBeVisible();
	await expect(row).not.toContainText("Never");

	// The steps for each client.
	await expect(page.getByText(/claude mcp add .*YOUR_API_KEY/)).toBeVisible();
	await page.getByRole("radio", { name: "HTTP API" }).click();
	await expect(page.getByRole("link", { name: "openapi.json" })).toBeVisible();

	expect((await script.delete(`/api/v1/courses/${data.id}`)).ok()).toBe(true);
	await row.getByRole("button", { name: "Revoke Playwright script" }).click();
	await page.getByRole("dialog").getByRole("button", { name: "Revoke key" }).click();
	await expect(row).toContainText("Revoked");
	expect((await script.get("/api/v1/courses")).status()).toBe(401);
	await script.dispose();
	await page.context().close();
});

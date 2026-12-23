import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, Workspace } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, DESKTOP, openPage, owner, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { plugins } from "./plugins.ts";

it("migrates from the Coding menu in Chromium", { skip: BROWSER_SKIP, timeout: 50000 }, async (t) => {
	const page = await openPage({ plugins: await plugins(t), as: owner, viewport: DESKTOP }, context);
	const { server, browser } = page;
	try {
		const { pi } = await thingsStore(server.host, context);
		const client = await server.client(page.as, context);
		const folder = `${server.home}/work/example`;
		await mkdir(folder, { recursive: true });
		await writeFile(`${folder}/file`, "hello");
		const { workspace } = await client.root(
			async (ctx) =>
				(await ctx.get(Workspace, { workspace: pi })).makeWorkspace!(
					{ kind: Project.name, name: "Example", input: { folder } },
					ctx,
				),
			context,
		);
		await client.root(async (ctx) => {
			const project = await ctx.get(Workspace, { workspace });
			await project.makeWorkspace!({ kind: SessionWorkspace.name, name: "Review pull request", input: {} }, ctx);
		}, context);
		await page.open(`/w/${pi}/${workspace}`);
		const row = `[data-coding-row="${workspace}"]`;
		await browser.wait(`document.querySelector('${row}')`);
		await browser.evaluate(
			`document.querySelector('${row}').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:85,clientY:130,button:2}))`,
		);
		const click = async (label: string) => {
			const button = `Array.from(document.querySelectorAll('button,[role=menuitem]')).find(e=>e.innerText.trim()===${JSON.stringify(label)})`;
			await browser.wait(button);
			await browser.evaluate(`${button}.click()`);
		};
		await click("Migrate project…");
		await click("Preview migration");
		await browser.wait(`document.body.innerText.includes('I trust this destination')`);
		if (process.env.MIGRATION_SCREENSHOT) await browser.screenshot(process.env.MIGRATION_SCREENSHOT);
		await browser.evaluate(`document.querySelector('[role=checkbox],input[type=checkbox]').click()`);
		await click("Move");
		await browser.wait(`document.body.innerText.includes('Migration complete')`);
		assert.equal(await readFile(`${server.home}/example/file`, "utf8"), "hello");
		assert.deepEqual(server.errors, []);
	} finally {
		await page.close(context);
	}
});

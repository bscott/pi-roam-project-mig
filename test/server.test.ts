import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, Workspace } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { Machines } from "@earendil-works/pi-roam/v1/environments";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { Migrator, type Request } from "../contract.ts";
import { plugins } from "./plugins.ts";

it("moves a real project and session between two test machine connectors", async (t) => {
	const server = await testServer({ plugins: await plugins(t) }, context);
	try {
		const { pi } = await thingsStore(server.host, context);
		const client = await server.client(await owner(server, context), context);
		await client.root(async (ctx) => {
			const root = await ctx.get(Workspace, { workspace: pi });
			const machines = await (await ctx.get(Machines, { workspace: pi })).machines.watch(ctx);
			const peer = machines.value.rows.find((m) => m.name === "Test peer");
			assert.ok(peer);
			const folder = `${server.home}/first`;
			await mkdir(folder);
			await writeFile(`${folder}/file`, "hello");
			const { workspace } = await root.makeWorkspace!({ kind: Project.name, name: "Test", input: { folder } }, ctx);
			const here = await ctx.get(Workspace, { workspace });
			await here.makeWorkspace!({ kind: SessionWorkspace.name, name: "My session", input: {} }, ctx);
			await here.makeWorkspace!({ kind: SessionWorkspace.name, name: "Scratch", input: { location: null } }, ctx);
			const viewer = await server.client(
				await person(server, { name: "Viewer", in: [workspace], role: "viewer" }, context),
				context,
			);
			await assert.rejects(
				viewer.root(async (c) => {
					await c.get(Migrator, { workspace });
				}, context),
			);
			const remote = await ctx.get(Migrator, { workspace });
			const request: Request = {
				machine: peer.machine,
				folder: "~/second",
				mode: "move",
				name: "",
				ignored: false,
				sessions: true,
			};
			const preview = await remote.preview(request, ctx);
			assert.deepEqual(preview.sessions, ["My session"]);
			assert.equal(preview.files, 1);
			assert.equal(preview.skipped, 1);
			await writeFile(`${folder}/file`, "changed");
			await assert.rejects(remote.apply({ request, token: preview.token }, ctx));
			await assert.rejects(readFile(`${server.home}/second/file`));
			await writeFile(`${folder}/file`, "hello");
			await remote.apply({ request, token: preview.token }, ctx);
			assert.equal(await readFile(`${server.home}/second/file`, "utf8"), "hello");
			const original = machines.value.rows.find((m) => m.machine === preview.source);
			assert.ok(original);
			const back: Request = { ...request, machine: original.machine, folder, mode: "rebind" };
			const again = await remote.preview(back, ctx);
			assert.equal(again.from, `${server.home}/second`);
			assert.deepEqual(again.sessions, ["My session"]);
			await remote.apply({ request: back, token: again.token }, ctx);
			const copy: Request = { ...request, folder: "~/third", mode: "copy", name: "Another" };
			const plan = await remote.preview(copy, ctx);
			assert.equal(plan.from, folder);
			assert.ok((await remote.apply({ request: copy, token: plan.token }, ctx)).created);
			await machines.stop();
		}, context);
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});

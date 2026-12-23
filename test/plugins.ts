import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { TestContext } from "node:test";
// The test server does not allow overlapping roots. Its built-ins are inside node_modules.
export async function plugins(t: TestContext) {
	const root = await mkdtemp(`${tmpdir()}/project-mig-`);
	t.after(() => rm(root, { recursive: true, force: true }));
	const plugin = `${root}/migration`;
	const peer = `${root}/peer`;
	await cp(process.cwd(), plugin, {
		recursive: true,
		filter: (f) => !["node_modules", ".git", "test"].includes(f.split("/").at(-1)!),
	});
	await cp("test/machine/manifest.json", `${peer}/plugin.json`);
	await cp("test/machine/server.ts", `${peer}/server.ts`);
	return [plugin, peer];
}

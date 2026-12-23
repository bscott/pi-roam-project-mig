import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	access,
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	readlink,
	realpath,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { it, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as ctx, type FolderPath } from "@earendil-works/pi-roam/v1";
import { NodeExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import { switchLocations } from "../switch.ts";
import { destination, type Host, scan, transfer } from "../transfer.ts";

async function setup(t: TestContext) {
	const home = (await realpath(await mkdtemp(`${tmpdir()}/pi-mig-`))) as FolderPath;
	t.after(() => rm(home, { recursive: true, force: true }));
	const from = `${home}/from`,
		to = `${home}/to ' $ (1)`;
	await mkdir(from);
	const host: Host = { env: new NodeExecutionEnv({ cwd: "/" }), platform: "posix", home };
	return { host, from, to };
}

it("preserves Git history, staged and unstaged changes, untracked binary data, modes and safe links", async (t) => {
	const { host, from, to } = await setup(t);
	const git = (cwd: string, ...args: string[]) =>
		execFileSync(
			"git",
			[
				"-c",
				"user.name=Test",
				"-c",
				"user.email=test@example.com",
				"-c",
				"commit.gpgsign=false",
				"-c",
				"core.hooksPath=/dev/null",
				...args,
			],
			{ cwd, encoding: "utf8" },
		);
	git(from, "init", "-q");
	await writeFile(`${from}/.gitignore`, "ignored/\n");
	await writeFile(`${from}/script`, "one");
	git(from, "add", ".");
	git(from, "commit", "-qm", "first");
	await writeFile(`${from}/script`, "two");
	git(from, "add", "script");
	await writeFile(`${from}/script`, "three");
	await chmod(`${from}/script`, 0o755);
	const blob = Buffer.alloc(2 ** 21 + 3, 0xa1);
	await writeFile(`${from}/notes\n文`, blob);
	await symlink("script", `${from}/link`);
	for (const name of ["ignored", "node_modules"]) {
		await mkdir(`${from}/${name}`);
		await writeFile(`${from}/${name}/file`, "no");
	}
	await writeFile(`${from}/.env.local`, "not for transfer");
	const snapshot = await scan(host, from, false, ctx);
	assert.ok(snapshot.git);
	assert.equal(snapshot.excluded, 3);
	const all = await scan(host, from, true, ctx);
	assert.equal(all.excluded, 2);
	assert.equal(await destination(host, "~/to ' $ (1)", snapshot.bytes * 2, false, ctx), to);
	await transfer(host, host, from, to, false, snapshot.digest, ctx);
	for (const name of ["ignored", "node_modules", ".env.local"]) await assert.rejects(access(`${to}/${name}`));
	assert.equal(git(to, "rev-parse", "HEAD"), git(from, "rev-parse", "HEAD"));
	assert.equal(git(to, "show", ":script"), "two");
	assert.equal(await readFile(`${to}/script`, "utf8"), "three");
	assert.deepEqual(await readFile(`${to}/notes\n文`), blob);
	assert.equal((await stat(`${to}/script`)).mode & 0o777, 0o755);
	assert.equal(await readlink(`${to}/link`), "script");
});

it("refuses existing folders and dangling links, traversal, stale scans and unsafe symlinks", async (t) => {
	const { host, from, to } = await setup(t);
	await assert.rejects(destination(host, from, 0, false, ctx), /exists/);
	await assert.rejects(destination(host, "~/../elsewhere", 0, false, ctx));
	await symlink("missing", to);
	await assert.rejects(destination(host, to, 0, false, ctx), /exists/);
	await rm(to);
	const empty = await scan(host, from, false, ctx);
	await writeFile(`${from}/late`, "late");
	await assert.rejects(transfer(host, host, from, to, false, empty.digest, ctx), /changed/);
	await assert.rejects(access(to));
	await symlink("../outside", `${from}/link`);
	await assert.rejects(scan(host, from, false, ctx), /symlink/);
});

it("checks the bytes read back on the destination before switching", async (t) => {
	const { host, from, to } = await setup(t);
	await writeFile(`${from}/file`, "before");
	const snapshot = await scan(host, from, false, ctx);
	const append = host.env.appendFile.bind(host.env);
	host.env.appendFile = (path, data, context) => {
		if (typeof data !== "string") data[data.length - 1] ^= 1;
		return append(path, data, context);
	};
	await assert.rejects(transfer(host, host, from, to, false, snapshot.digest, ctx), /verification/);
	assert.equal(await readFile(`${from}/file`, "utf8"), "before");
	await assert.rejects(destination(host, to, 0, true, ctx), /Incomplete transfer/);
});

it("restores previous locations in reverse order and reports incomplete recovery", async () => {
	const log: string[] = [];
	const changes = ["first", "second", "third"].map((name) => ({
		name,
		apply: async () => {
			log.push(name);
			if (name === "third") throw new Error("offline");
		},
		restore: async () => {
			log.push(`undo ${name}`);
			if (name === "second") throw new Error("lost");
		},
	}));
	await assert.rejects(switchLocations(changes), /Could not restore: second/);
	assert.deepEqual(log, ["first", "second", "third", "undo second", "undo first"]);
});

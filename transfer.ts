import { createHash, randomUUID } from "node:crypto";
import { posix } from "node:path";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/pi-roam/v1";
import type { MachineHost } from "@earendil-works/pi-roam/v1/server/environments";
import { helper } from "./helper.ts";

export type Host = Pick<MachineHost, "env" | "platform" | "home">;
export type Snapshot = { files: number; bytes: number; excluded: number; git: boolean; digest: string };

async function run<T>(host: Host, op: string, folder: string, spool: string, option: string, ctx: Context): Promise<T> {
	if (host.platform !== "posix") throw new Error("Transfer requires Linux or macOS.");
	let output = "",
		error = "";
	const result = await host.env.exec(
		["python3", "-I", "-c", helper, op, folder, spool, option],
		{
			cwd: host.home,
			timeout: 1800,
			onOutput: (s, _ctx, info) => {
				if (info.stream === "stderr") error = (error + s).slice(-800);
				else output = (output + s).slice(-4096);
			},
		},
		ctx,
	);
	if (!result.ok) throw new Error(`Cannot run ${op} (requires Python 3): ${result.error.message}`);
	if (result.value.exitCode !== 0) throw new Error(`${op}: ${error.trim() || "Python helper failed"}`);
	return JSON.parse(output);
}

export function scan(host: Host, folder: string, ignored: boolean, ctx: Context) {
	if (folder === host.home) throw new Error("Cannot transfer a machine home directory.");
	return run<Snapshot>(host, "scan", folder, "", ignored ? "all" : "normal", ctx);
}

export async function destination(host: Host, asked: string, bytes: number, existing: boolean, ctx: Context) {
	const folder = asked.startsWith("~/") ? host.home + asked.slice(1) : asked;
	if (
		!folder.startsWith("/") ||
		folder.includes("\0") ||
		folder.split("/").some((part) => part === ".." || part === ".") ||
		!posix.basename(folder)
	)
		throw new Error("Use an absolute path or ~/folder without . or .. components.");
	const { path } = await run<{ path: string }>(host, existing ? "existing" : "check", folder, "", String(bytes), ctx);
	if (!path.startsWith("/") || path === "/" || path === host.home) throw new Error("Choose a project folder.");
	return path;
}

// Each endpoint sees only its own Pi connection. There is no browser upload, shell
// interpolation, SSH trust between peers, or whole-project buffer on the server.
export async function transfer(
	source: Host,
	target: Host,
	from: string,
	to: string,
	ignored: boolean,
	digest: string,
	ctx: Context,
) {
	const archive = `/tmp/.pi-mig-${randomUUID()}`;
	const incoming = posix.join(posix.dirname(to), `.pi-mig-${randomUUID()}`);
	const option = ignored ? "all" : "normal";
	let reserved = false;
	try {
		const packed = await run<Snapshot & { length: number }>(source, "pack", from, archive, option, ctx);
		if (packed.digest !== digest) throw new Error("Source changed during packing. Preview again.");
		await destination(target, to, packed.length * 2, false, ctx);
		await run(target, "reserve", to, incoming, "", ctx);
		reserved = true;
		const handle = await source.env.openBinaryReader(archive, { noFollow: true }, ctx);
		if (!handle.ok) throw new Error(handle.error.message);
		try {
			const hash = createHash("sha256");
			for (let at = 0; at < packed.length; ) {
				ctx.abortSignal?.throwIfAborted();
				const chunk = await handle.value.read(at, Math.min(1024 * 1024, packed.length - at), ctx);
				if (!chunk.ok) throw new Error(chunk.error.message);
				if (!chunk.value.length) throw new Error("Unexpected end of transfer");
				hash.update(chunk.value);
				const appended = await target.env.appendFile(incoming, chunk.value, ctx);
				if (!appended.ok) throw new Error(appended.error.message);
				at += chunk.value.length;
			}
			if (hash.digest("hex") !== digest) throw new Error("Transfer checksum mismatch");
		} finally {
			await handle.value.close(BACKGROUND_CONTEXT);
		}
		await run(target, "unpack", to, incoming, digest, ctx);
		if ((await run<Snapshot>(source, "verify", from, "", option, ctx)).digest !== digest)
			throw new Error("Source changed during transfer. Destination retained; no locations changed.");
		await run(target, "complete", to, "", "", ctx);
	} finally {
		await Promise.allSettled([
			run(source, "clean", from, archive, "", BACKGROUND_CONTEXT),
			...(reserved ? [run(target, "clean", to, incoming, "", BACKGROUND_CONTEXT)] : []),
		]);
	}
}

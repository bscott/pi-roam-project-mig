import { createHash } from "node:crypto";
import {
	allow,
	type Ctx,
	constant,
	defineFacet,
	deny,
	idOf,
	invalid,
	mayMake,
	type PiRoamPrincipal,
	sessionOf,
	ThingsList,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { type MachineId, Machines } from "@earendil-works/pi-roam/v1/environments";
import type { LocationInput } from "@earendil-works/pi-roam/v1/harness";
import { callerOfPrincipal, givesTo, Things } from "@earendil-works/pi-roam/v1/server";
import {
	checkMachine,
	MachineConnections,
	type MachineKeep,
	machineAnswer,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { AgentKind, SessionDefaultsKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { Migrator, type Preview, type Request } from "./contract.ts";
import { messages } from "./messages.ts";
import { type Change, switchLocations } from "./switch.ts";
import { destination, scan, transfer } from "./transfer.ts";

type Call = Ctx<PiRoamPrincipal>;
function hash(value: unknown) {
	return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function own(workspace: WorkspaceId, kind: typeof AgentKind | typeof SessionDefaultsKind, ctx: Call) {
	const things = await ctx.get(ThingsList, { workspace, kind: kind.name, from: "" });
	const list = await things.list.watch(ctx);
	const row = list.value.rows.find((item) => item.from === null && !item.hidden && item.fixed);
	await list.stop();
	if (!row) throw new Error("Cannot read the fixed project defaults or session agent.");
	return row;
}

async function state(workspace: WorkspaceId, request: Request, ctx: Call) {
	if (ctx.principal?.kind !== "person") throw new Error("Only a signed-in person can migrate a project.");
	const caller = callerOfPrincipal(ctx.principal);
	const project = await ctx.get(Workspace, { workspace });
	const info = project.info.value;
	if (!info.present || info.kind !== Project.name || !info.parent || !project.granted.has("rename"))
		throw new Error("Select a Coding project you can edit.");
	const thing = idOf(SessionDefaultsKind, await own(workspace, SessionDefaultsKind, ctx));
	if (!thing) throw new Error("Missing project defaults");
	const defaults = withTicks(await ctx.get(SessionDefaultsKind.contract, { workspace, thing }), "edit");
	if (!defaults) throw new Error("Permission to edit project defaults required.");
	const current = defaults.defaults.value;
	if (current.location?.kind !== "folder") throw new Error("Project must have a fixed start folder.");
	const source = current.location.location;
	if (source.machine === request.machine) throw new Error("Choose a different machine.");
	const things = await ctx.get(Things, {});
	const use = async (at: WorkspaceId, id: MachineId) =>
		checkMachine(id, caller, await machineAnswer(things, at, id, caller, ctx));
	if (request.mode !== "rebind") await use(workspace, source.machine);
	await use(workspace, request.machine);
	const machines = await ctx.get(Machines, { workspace });
	const held = await machines.machines.watch(ctx);
	const work = held.value.rows.some((m) => m.machine === request.machine && m.agentsWork);
	await held.stop();
	if (!work) throw new Error("New agents cannot work on this machine.");
	const ids: string[] = [];
	const names: string[] = [];
	const edits: ((location: LocationInput) => Change)[] = [];
	let skipped = 0;
	const children = await project.children.watch(ctx);
	const rows = children.value.rows;
	await children.stop();
	for (const row of rows) {
		if (row.kind !== SessionWorkspace.name || row.presence.kind !== "present") continue;
		const session = sessionOf(row.workspace);
		if (row.presence.attention === "working") throw new Error(`Wait for ${row.name} to stop working.`);
		if (request.mode === "copy" || !request.sessions) {
			skipped++;
			continue;
		}
		const id = idOf(AgentKind, await own(session, AgentKind, ctx));
		if (!id) throw new Error("Missing session agent.");
		const ref = await ctx.get(AgentKind.contract, { workspace: session, thing: id });
		const agent = withTicks(ref, "configure");
		const at = ref.location.value;
		if (!agent || at?.machine !== source.machine || at.folder !== source.folder) {
			skipped++;
			continue;
		}
		const main = ref.main.value;
		const choices = await ref.settings.watch(ctx);
		const explicit = choices.value.rows.find((entry) => entry.conversation === main)?.location;
		await choices.stop();
		if (explicit && (explicit.machine !== source.machine || explicit.folder !== source.folder)) {
			skipped++;
			continue;
		}
		const runs = await ref.conversations.watch(ctx);
		const busy = runs.value.rows.some((c) => c.run.kind === "busy");
		await runs.stop();
		if (busy) throw new Error(`Wait for ${row.name} to finish.`);
		await use(session, request.machine);
		const agents = { kind: "agent", session } as const;
		checkMachine(request.machine, agents, await machineAnswer(things, session, request.machine, agents, ctx));
		const which = explicit && main ? { conversation: main } : {};
		ids.push(JSON.stringify([session, id, main, which]));
		names.push(row.name);
		edits.push((location) => ({
			name: row.name,
			apply: () => agent.moveLocation({ ...which, location }, ctx),
			restore: () => agent.moveLocation({ ...which, location: source }, ctx),
		}));
	}
	const stamp = hash([workspace, thing, source, info.parent, info.private, ids, names, skipped]);
	if (request.mode === "copy") {
		if (!request.name.trim()) throw new Error("Give the copy a name.");
		const parent = await ctx.get(Workspace, { workspace: info.parent });
		if (!parent.makeWorkspace || !parent.makes || !mayMake(parent.makes.value, Project))
			throw new Error("Cannot create a sibling project here.");
		await use(info.parent, request.machine);
		return {
			source,
			stamp,
			names,
			skipped,
			commit: async (location: LocationInput) => {
				const made = await parent.makeWorkspace!(
					{
						kind: Project.name,
						name: request.name.trim(),
						input: { ...location, model: current.model, private: info.private },
					},
					ctx,
				);
				return { created: made.workspace };
			},
		};
	}
	return {
		source,
		stamp,
		names,
		skipped,
		commit: async (location: LocationInput) => {
			const changes = edits.map((edit) => edit(location));
			changes.push({
				name: "Project defaults",
				apply: () => defaults.setFields({ location: { kind: "folder", location } }, ctx),
				restore: () => defaults.setFields({ location: current.location }, ctx),
			});
			await switchLocations(changes);
			return {};
		},
	};
}

async function plan(workspace: WorkspaceId, request: Request, keep: MachineKeep, ctx: Call) {
	const before = await state(workspace, request, ctx);
	const things = await ctx.get(Things, {});
	const host = async (machine: MachineId) => {
		const value = await reachMachine(things, keep, workspace, machine, ctx);
		if (!value) throw new Error("Machine unavailable.");
		return value;
	};
	const {
		source: { machine: source, folder: from },
	} = before;
	const target = await host(request.machine);
	const origin = request.mode === "rebind" ? undefined : await host(source);
	const { digest, ...stats } = origin
		? await scan(origin, from, request.ignored, ctx)
		: { files: 0, bytes: 0, git: false, excluded: 0, digest: "" };
	const to = await destination(target, request.folder, stats.bytes * 2, !origin, ctx);
	const token = hash([request, before.stamp, digest, to]);
	const preview: Preview = { source, from, to, token, ...stats, sessions: before.names, skipped: before.skipped };
	return {
		preview,
		apply: async (confirmed: string) => {
			if (token !== confirmed) throw new Error("Files, locations or sessions changed. Preview again.");
			if (origin) await transfer(origin, target, from, to, request.ignored, digest, ctx);
			const after = await state(workspace, request, ctx);
			if (after.stamp !== before.stamp)
				throw new Error("Project changed. No locations updated; any copy is retained.");
			return after.commit({ machine: request.machine, folder: to });
		},
	};
}

async function explain<T>(work: () => Promise<T>) {
	try {
		return await work();
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw invalid("args", reason, { message: messages.message("failure", reason) });
	}
}

export default defineFacet((host) => {
	const busy = new Set<WorkspaceId>();
	host.serve(
		Migrator,
		({ workspace }, _principal, _admitted, self) => {
			const keep = self.registry(MachineConnections);
			return {
				preview: (request, ctx) => explain(async () => (await plan(workspace, request, keep.value, ctx)).preview),
				apply: ({ request, token }, ctx) =>
					explain(async () => {
						if (busy.has(workspace)) throw new Error("Migration already in progress.");
						busy.add(workspace);
						try {
							return await (await plan(workspace, request, keep.value, ctx)).apply(token);
						} finally {
							busy.delete(workspace);
						}
					}),
			};
		},
		{
			admit: ({ workspace }, principal, self) => {
				if (principal.kind !== "person") return constant(deny("Only people may migrate projects."));
				const yes = allow({}),
					no = deny("Project editor access required.");
				return self.derive([givesTo(self, workspace, callerOfPrincipal(principal))], ([given]) =>
					Object.hasOwn(given, workspace) && given[workspace]?.ticks.includes("rename") ? yes : no,
				);
			},
		},
	);
});

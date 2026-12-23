import {
	arr,
	bool,
	int,
	method,
	obj,
	oneOf,
	opt,
	Server,
	type Static,
	str,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { migration } from "./plugin.ts";

export const Request = obj({
	mode: oneOf("move", "copy", "rebind"),
	machine: MachineId,
	folder: str({ min: 1, max: 4096 }),
	sessions: bool(),
	ignored: bool(),
	name: str({ max: 200 }),
});
export type Request = Static<typeof Request>;
export const Preview = obj({
	token: str(),
	source: MachineId,
	from: str(),
	to: str(),
	files: int(),
	bytes: int(),
	excluded: int(),
	git: bool(),
	sessions: arr(str()),
	skipped: int(),
});
export type Preview = Static<typeof Preview>;
export const Migrator = migration.remote("migration", {
	version: 1,
	params: { workspace: WorkspaceId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		preview: method(Request, Preview),
		apply: method(obj({ request: Request, token: str({ max: 64 }) }), obj({ created: opt(WorkspaceId) })),
	},
});

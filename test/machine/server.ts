import { contribute, defineFacet, obj, plugin } from "@earendil-works/pi-roam/v1";
import { Machine, plainFetch } from "@earendil-works/pi-roam/v1/environments";
import { NodeExecutionEnv, ServerRuntime, thingServer } from "@earendil-works/pi-roam/v1/server";
import { MachineHosts, machineStatus } from "@earendil-works/pi-roam/v1/server/environments";

const peer = plugin("test.peer");
const Device = peer.thing("device", {
	implements: Machine,
	version: 1,
	seed: { name: "Test peer", input: {} },
	input: obj({}),
	ticks: {},
});
export default defineFacet((host) => {
	thingServer(host, Device, { implement: ({ thing, self }) => ({ status: machineStatus(self, thing) }) });
	contribute(host, peer.id("connector"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.contribute(MachineHosts, {
			kind: Device.name,
			connect: async () => ({
				host: {
					env: new NodeExecutionEnv({ cwd: "/" }),
					home: runtime.value.home,
					hidden: [],
					platform: "posix",
					uploads: runtime.value.home,
					fetch: plainFetch,
				},
				close: () => {},
			}),
		});
	});
});

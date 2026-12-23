// Pi's writes are individual commits. Compensate in reverse order; do not claim
// atomicity if access disappears or the original machine is no longer available.
export type Change = { name: string; apply: () => Promise<unknown>; restore: () => Promise<unknown> };
export async function switchLocations(changes: Change[]) {
	const done: Change[] = [];
	try {
		for (const change of changes) {
			await change.apply();
			done.push(change);
		}
	} catch (error) {
		const failed: string[] = [];
		for (const change of done.reverse()) {
			try {
				await change.restore();
			} catch {
				failed.push(change.name);
			}
		}
		throw new Error(
			`Location switch failed: ${String(error)}. Check project and session locations.${failed.length ? ` Could not restore: ${failed.join(", ")}.` : ""}`,
		);
	}
}

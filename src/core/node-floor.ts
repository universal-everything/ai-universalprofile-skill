// Node.js floor (2.0.0, D7): the skill needs Node.js 22.14 or newer. The CLI and the MCP server check it first
// and stop with a plain message (MCP: a JSON-RPC error at initialize) instead of failing somewhere later.
export const NODE_FLOOR: readonly [number, number, number] = [22, 14, 0];
export const NODE_FLOOR_MESSAGE = "needs Node.js 22.14 or newer";

/** Whether a Node.js version string ("22.13.1", "v24.0.0") meets the floor. Unparseable versions do not. */
export function meetsNodeFloor(version: string = process.versions.node): boolean {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!m) return false;
  const v = [Number(m[1]), Number(m[2]), Number(m[3])];
  for (let i = 0; i < 3; i++) if (v[i] !== NODE_FLOOR[i]) return v[i] > NODE_FLOOR[i];
  return true;
}

/** The message for this runtime, or undefined when it meets the floor. */
export function nodeFloorProblem(version: string = process.versions.node): string | undefined {
  return meetsNodeFloor(version) ? undefined : `the Universal Profile skill ${NODE_FLOOR_MESSAGE} (this is Node.js ${version}); install a current Node.js LTS`;
}

// Application entry shared by the CLI, the MCP server and the doctor shim.
// Importing ./verbs/index.ts registers every verb.
import "./verbs/index.ts";
export { runCli } from "./cli/main.ts";
// The MCP server and the optional host pop-up (WP3) are their own chunk (lib/mcp.mjs), loaded when a host starts it.
export const runMcpServer = (): Promise<void> => import("./mcp/server.ts").then((m) => m.runMcpServer());
export { allVerbs, inputSchema, mcpToolName, GLOBAL_PARAMS } from "./core/verbs.ts";

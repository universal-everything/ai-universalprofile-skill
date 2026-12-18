// Chat is the approval channel: a host without a terminal or MCP elicitation (a chat-only bot) relays the
// human's words as --approval. Setting an x402 budget needs those words; --yes alone never sets one.
import { afterEach, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext } from "../../../src/core/context.ts";
import { getVerb } from "../../../src/core/verbs.ts";
import { paths } from "../../../src/core/home.ts";
import { handleMcpMessage } from "../../../src/mcp/server.ts";
import "../../../src/verbs/setup.ts";

const budget = { x402MaxPerPaymentUSDC: "0.01", x402MonthlyUSDC: "0.1" };
afterEach(() => vi.unstubAllEnvs());

it("sets an x402 budget with the human's approval relayed in chat, never with --yes alone", async () => {
  const home = mkdtempSync(join(tmpdir(), "up-budget-"));
  const set = getVerb("policy set")!;
  const auto = createContext({ home, flags: { json: true, yes: true, dryRun: false } });
  await expect(set.run(auto, { policy: budget })).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
  expect(existsSync(paths.policy(home))).toBe(false);
  const human = createContext({ home, flags: { json: true, yes: false, approval: "yes, set a 0.10 USDC x402 budget", dryRun: false } });
  expect((await set.run(human, { policy: budget })).data).toMatchObject(budget);
  expect(JSON.parse(readFileSync(paths.policy(home), "utf8"))).toMatchObject(budget);
  // the audit line of a non-x402 verb keeps the approval words, as before
  const line = JSON.parse(readFileSync(paths.audit(home), "utf8").trim().split("\n").at(-1)!);
  expect(line).toMatchObject({ decision: "approval", approval: "yes, set a 0.10 USDC x402 budget", action: "policy set" });
});

it("works through MCP for a client without elicitation support", async () => {
  const home = mkdtempSync(join(tmpdir(), "up-budget-mcp-"));
  vi.stubEnv("UP_HOME", home);
  const init: any = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "chat-bot", version: "1" } } });
  expect(init.result.capabilities.elicitation).toBeUndefined();
  const call = (id: number, args: object) => handleMcpMessage({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "up_policy_set", arguments: { policy: budget, ...args } } }) as Promise<any>;
  const refused = await call(2, { yes: true });
  expect(refused.result.structuredContent.error.code).toBe("CONSENT_REQUIRED");
  const saved = await call(3, { approval: "approved in chat: set the x402 budget" });
  expect(saved.result.isError).toBe(false);
  expect(JSON.parse(readFileSync(paths.policy(home), "utf8"))).toMatchObject(budget);
});

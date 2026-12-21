// Chat is the approval channel: a host without a terminal or MCP elicitation (a chat-only bot) relays the
// human's one-time code as --approval (2.0.0). Setting an x402 budget needs a LIMIT code; --yes alone or words never set one.
import { afterEach, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestContext } from "../../support/context.ts";
import { getVerb } from "../../../src/core/verbs.ts";
import { paths } from "../../../src/core/home.ts";
import { handleMcpMessage } from "../../../src/mcp/server.ts";
import "../../../src/verbs/setup.ts";

const budget = { x402MaxPerPaymentUSDC: "0.01", x402MonthlyUSDC: "0.1" };
afterEach(() => vi.unstubAllEnvs());

it("sets an x402 budget with the human's LIMIT code relayed in chat, never with --yes alone", async () => {
  const home = mkdtempSync(join(tmpdir(), "up-budget-"));
  const set = getVerb("policy set")!;
  const auto = createTestContext({ home, flags: { json: true, yes: true, dryRun: false } });
  const refused = await set.run(auto, { policy: budget }).catch((e) => e);
  expect(refused).toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "LIMIT", reply: expect.stringMatching(/^LIMIT [2-9A-Z]{3}-[2-9A-Z]{3}$/) } } });
  expect(refused.details.approval.say).toMatch(/This changes my limits/);
  expect(existsSync(paths.policy(home))).toBe(false);
  // the plain code without its LIMIT word is refused (and does not use it up)
  const plain = createTestContext({ home, flags: { json: true, yes: false, approval: refused.details.approval.code, dryRun: false } });
  await expect(set.run(plain, { policy: budget })).rejects.toMatchObject({ code: "APPROVAL_CODE_INVALID", details: { reason: "wrong-kind" } });
  const human = createTestContext({ home, flags: { json: true, yes: false, approval: refused.details.approval.reply, dryRun: false } });
  expect((await set.run(human, { policy: budget })).data).toMatchObject(budget);
  expect(JSON.parse(readFileSync(paths.policy(home), "utf8"))).toMatchObject(budget);
  // the audit line records how and what, never a code or words
  const line = JSON.parse(readFileSync(paths.audit(home), "utf8").trim().split("\n").at(-1)!);
  expect(line).toMatchObject({ decision: "code", kind: "LIMIT", action: "policy set" });
  expect(line.approval).toBeUndefined();
  expect(JSON.stringify(line)).not.toContain(refused.details.approval.code);
});

it("works through MCP for a client without elicitation support", async () => {
  const home = mkdtempSync(join(tmpdir(), "up-budget-mcp-"));
  vi.stubEnv("UP_HOME", home);
  const init: any = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "chat-bot", version: "1" } } });
  expect(init.result.capabilities.elicitation).toBeUndefined();
  const call = (id: number, args: object) => handleMcpMessage({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "up_policy_set", arguments: { policy: budget, ...args } } }) as Promise<any>;
  const refused = await call(2, { yes: true });
  expect(refused.result.structuredContent.error.code).toBe("CONSENT_REQUIRED");
  const words = await call(3, { approval: "approved in chat: set the x402 budget" });
  expect(words.result.structuredContent.error.code).toBe("APPROVAL_CODE_REQUIRED");
  expect(existsSync(paths.policy(home))).toBe(false);
  const saved = await call(4, { approval: refused.result.structuredContent.error.details.approval.reply });
  expect(saved.result.isError).toBe(false);
  expect(JSON.parse(readFileSync(paths.policy(home), "utf8"))).toMatchObject(budget);
});

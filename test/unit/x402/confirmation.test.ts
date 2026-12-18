import { expect, it, vi } from "vitest";
import { confirmations } from "../../../src/mcp/confirmation.ts";

it("requires a fresh affirmative answer from a supporting MCP client", async () => {
  const send = vi.fn();
  const host = confirmations(send);
  expect(await host.ask(1, "test")).toBe(false);
  host.initialize("2025-11-25", { url: {} });
  expect(await host.ask(1, "test")).toBe(false);
  expect(send).not.toHaveBeenCalled();
  host.initialize("2025-11-25", { form: {} });
  const a = host.ask(1, "test");
  const { id } = send.mock.calls[0][0];
  const yes = { jsonrpc: "2.0", id, result: { action: "accept", content: { approve: true } } };
  host.response({ ...yes, method: "tools/call" });
  host.response({ ...yes, result: { action: "accept", content: { approve: "true" } } });
  expect(await a).toBe(false);
  const b = host.ask(2, "another");
  host.response(yes);
  host.cancel(2);
  expect(await b).toBe(false);
  host.initialize("2025-06-18", {});
  const c = host.ask(3, "one");
  host.response({ ...yes, id: send.mock.calls[2][0].id });
  expect(await c).toBe(true);
});

it("fails closed if the host goes silent", async () => {
  const host = confirmations(() => {}, 5);
  host.initialize("2025-11-25", {});
  expect(await host.ask(1, "test")).toBe(false);
});

it("cannot grant itself a budget using approval text alone", async () => {
  const { mkdtempSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createContext } = await import("../../../src/core/context.ts");
  const { getVerb } = await import("../../../src/core/verbs.ts");
  await import("../../../src/verbs/setup.ts");
  const home = mkdtempSync(join(tmpdir(), "up-budget-"));
  const c = createContext({ home, flags: { json: true, yes: true, approval: "approve", dryRun: false } });
  const doc = { policy: { x402MaxPerPaymentUSDC: "0.01", x402MonthlyUSDC: "0.1" } };
  const set = getVerb("policy set")!;
  await expect(set.run(c, doc)).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
  expect(existsSync(join(home, "policy.json"))).toBe(false);
  c.confirm = async text => text.includes('"x402MonthlyUSDC": "0.1"');
  expect((await set.run(c, doc)).data).toMatchObject(doc.policy);
});

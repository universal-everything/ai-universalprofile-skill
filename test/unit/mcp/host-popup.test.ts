// The optional host pop-up (plan WP3): MCP elicitation, sent by the server itself. Off by default; on only when the
// human set UP_HOST_CONFIRM=1 in the host's own MCP server configuration AND the client declared the capability.
// Only kind `action` may use it. Everything that is not an accept with "Allow once" ticked or an explicit decline
// ends in the normal chat code. A response to the server's own request is routed and never answered.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFunctionData, getAddress, parseAbi } from "viem";
import "../../../src/verbs/index.ts";
import { handleMcpMessage, runningWriteId } from "../../../src/mcp/server.ts";
import { ELICIT_TIMEOUT_MS, boxMessage, hostProvider, noteClient, openRequests } from "../../../src/mcp/elicit.ts";
import { HOST_CONFIRM_ENV, HOST_NO_ANSWER, HOST_TYPED_ONLY, askHost, boxMayAsk, configureHostApproval, hostApprovalState, parseApproval } from "../../../src/core/approval.ts";
import { INITIAL_POLICY } from "../../../src/core/policy.ts";
import { paths } from "../../../src/core/home.ts";
import { allVerbs } from "../../../src/core/verbs.ts";
import type { ConsentRequest } from "../../../src/core/types.ts";
import { decideFor } from "../../support/context.ts";

const PROFILE = getAddress("0x00000000000000000000000000000000000000a1");
const KEY = getAddress("0x00000000000000000000000000000000000000c3");
const TO = getAddress("0x1000000000000000000000000000000000000022");
const LYX = 10n ** 18n;

/** What the server wrote to the client: its own requests and notifications (the tool results come back from handleMcpMessage). */
let sent: any[];
let home: string;
let ids = 100;
const write = (m: unknown) => void sent.push(JSON.parse(JSON.stringify(m)));
const boxes = () => sent.filter((m) => m.method === "elicitation/create");

const initialize = (capabilities: object, protocolVersion = "2025-11-25") =>
  handleMcpMessage({ jsonrpc: "2.0", id: ++ids, method: "initialize", params: { protocolVersion, capabilities, clientInfo: { name: "test-host", version: "1" } } });
/** A tightening `policy set` is kind `action` and always needs the human (plan WP2 loosening rule): the offline action above the limits. */
const tighten = (args: object = {}, n = 10) => handleMcpMessage({ jsonrpc: "2.0", id: ++ids, method: "tools/call", params: { name: "up_policy_set", arguments: { policy: { maxTxPerDay: n }, ...args } } }) as Promise<any>;
const loosen = (args: object = {}) => handleMcpMessage({ jsonrpc: "2.0", id: ++ids, method: "tools/call", params: { name: "up_policy_set", arguments: { policy: { maxTxPerDay: 500 }, ...args } } }) as Promise<any>;
const errorOf = (r: any) => r.result.structuredContent.error;
const policyNow = () => JSON.parse(readFileSync(paths.policy(home), "utf8"));
/** Waits until the server has asked `n` boxes (the question is sent from inside the tool call). */
const asked = async (n = 1) => {
  for (let i = 0; i < 400 && boxes().length < n; i++) await new Promise((r) => setTimeout(r, 5));
  expect(boxes().length, "boxes asked").toBe(n);
  return boxes()[n - 1];
};
const answer = (box: any, result: unknown) => handleMcpMessage({ jsonrpc: "2.0", id: box.id, result });

beforeEach(() => {
  sent = [];
  home = mkdtempSync(join(tmpdir(), "up-popup-"));
  vi.stubEnv("UP_HOME", home);
  vi.stubEnv("UP_SIMULATE", "off");
  vi.stubEnv("UP_MCP_SERVER", "1");
  writeFileSync(paths.policy(home), JSON.stringify(INITIAL_POLICY, null, 2) + "\n", { mode: 0o600 });
});
afterEach(() => {
  configureHostApproval(false);
  noteClient({}, "2025-11-25");
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
/** The human's switch, as the server sets it at start (runMcpServer reads UP_HOST_CONFIRM once). */
const switchOn = (timeoutMs?: number) => configureHostApproval(true, hostProvider(write, timeoutMs, runningWriteId));

describe("the switch and the capability", () => {
  it("switch off: a client that can show boxes gets none; the action ends in the normal chat code", async () => {
    await initialize({ elicitation: {} });
    expect(hostApprovalState()).toEqual({ enabled: false, available: false });
    const r = errorOf(await tighten());
    expect(r.code).toBe("CONSENT_REQUIRED");
    expect(r.details.approval).toMatchObject({ kind: "action", reply: expect.stringMatching(/^[2-9A-Z]{3}-[2-9A-Z]{3}$/) });
    expect(r.details.popup).toBeUndefined();
    expect(r.details.approval.say).not.toContain(HOST_NO_ANSWER);
    expect(sent).toEqual([]);
    expect(policyNow().maxTxPerDay).toBe(50);
  });

  it("switch on, but the client declared no box: no request is sent, the code is issued without a remark", async () => {
    switchOn();
    for (const [capabilities, protocol] of [[{}, "2025-11-25"], [{ elicitation: { url: {} } }, "2025-11-25"], [{ elicitation: "yes" }, "2025-11-25"], [{ elicitation: {} }, "2025-03-26"], [{ elicitation: {} }, "2024-11-05"]] as const) {
      await initialize(capabilities, protocol);
      expect(hostApprovalState(), JSON.stringify(capabilities)).toEqual({ enabled: true, available: false, provider: "host-elicitation" });
      const r = errorOf(await tighten());
      expect(r.code).toBe("CONSENT_REQUIRED");
      expect(r.details.approval.kind).toBe("action");
      expect(r.details.popup).toBeUndefined();
    }
    expect(sent).toEqual([]);
  });

  it("the switch is the host's environment variable, read by the server at start: no verb, argument or config key names it", () => {
    expect(HOST_CONFIRM_ENV).toBe("UP_HOST_CONFIRM");
    for (const v of allVerbs()) for (const p of v.params) expect(p.name.toLowerCase(), v.name).not.toMatch(/host.?confirm|popup|pop-up|elicit/);
    const server = readFileSync(join(__dirname, "../../../src/mcp/server.ts"), "utf8");
    // exactly one read, in runMcpServer, compared with "1"
    expect(server.match(/HOST_CONFIRM_ENV/g)?.length).toBe(1);
    expect(server).toMatch(/process\.env\[approval\.HOST_CONFIRM_ENV\] === "1"\) approval\.configureHostApproval\(true, hostProvider\(send, undefined, runningWriteId\)\)/);
    // nowhere else in the sources is the switch set
    const callers = ["src/core/policy.ts", "src/core/context.ts", "src/cli/main.ts", "src/verbs/setup.ts", "src/verbs/autonomy-run.ts", "src/verbs/start.ts"].filter((f) => /configureHostApproval/.test(readFileSync(join(__dirname, "../../..", f), "utf8")));
    expect(callers).toEqual([]);
  });
});

describe("switch on, a client with the box", () => {
  beforeEach(async () => {
    switchOn();
    await initialize({ elicitation: {} });
    expect(hostApprovalState()).toEqual({ enabled: true, available: true, provider: "host-elicitation" });
  });

  it("accept with \"Allow once\" ticked: the action runs, decided by the host, and the audit log says so", async () => {
    const call = tighten();
    const box = await asked();
    expect(box).toMatchObject({ jsonrpc: "2.0", id: expect.stringMatching(/^up-\d+$/), method: "elicitation/create" });
    expect(await answer(box, { action: "accept", content: { allow: true } })).toBeUndefined();
    const r = await call;
    expect(r.result.isError, JSON.stringify(r.result.structuredContent)).toBe(false);
    expect(policyNow().maxTxPerDay).toBe(10);
    const line = JSON.parse(readFileSync(paths.audit(home), "utf8").trim().split("\n").filter((l) => l.includes('"decision"')).at(-1)!);
    expect(line).toMatchObject({ action: "policy set", decision: "host", kind: "action" });
    expect(openRequests()).toBe(0);
  });

  it("an explicit decline: refused as the human's no, no code is issued, nothing changes", async () => {
    const call = tighten();
    await answer(await asked(), { action: "decline" });
    const e = errorOf(await call);
    expect(e).toMatchObject({ code: "CONSENT_REQUIRED", details: { reason: "host-declined", say: "OK, I won't do that." } });
    expect(e.message).toMatch(/declined/);
    expect(e.details.approval).toBeUndefined();
    expect(JSON.stringify(e)).not.toMatch(/[2-9A-Z]{3}-[2-9A-Z]{3}/);
    expect(policyNow().maxTxPerDay).toBe(50);
    expect(existsSync(join(home, "approvals", "pending.json"))).toBe(false);
  });

  it.each([
    ["cancel (the box was dismissed)", { action: "cancel" }],
    ["accept without the tick", { action: "accept", content: { allow: false } }],
    ["accept with a word instead of the tick", { action: "accept", content: { allow: "true" } }],
    ["accept without content", { action: "accept" }],
    ["an unknown action", { action: "always-allow", content: { allow: true } }],
    ["a result that is no object", "yes"],
  ])("%s: the normal chat code, and the sentence says why", async (_name, result) => {
    const call = tighten();
    await answer(await asked(), result);
    const e = errorOf(await call);
    expect(e.code).toBe("CONSENT_REQUIRED");
    expect(e.details.approval).toMatchObject({ kind: "action" });
    expect(e.details.approval.say.startsWith(`${HOST_NO_ANSWER} I'd like to `)).toBe(true);
    expect(e.details.popup).toEqual({ asked: true, answered: false, say: HOST_NO_ANSWER });
    expect(policyNow().maxTxPerDay).toBe(50);
  });

  it("a client error: the normal chat code", async () => {
    const call = tighten();
    const box = await asked();
    expect(await handleMcpMessage({ jsonrpc: "2.0", id: box.id, error: { code: -32603, message: "the dialog could not be shown" } })).toBeUndefined();
    const e = errorOf(await call);
    expect(e.details.approval.say).toContain(HOST_NO_ANSWER);
    expect(e.details.popup.answered).toBe(false);
  });

  it("no answer in time: the server stops waiting, tells the client so, and the code path still works afterwards", async () => {
    expect(ELICIT_TIMEOUT_MS).toBe(120_000);
    switchOn(40);
    const call = tighten();
    const box = await asked();
    const e = errorOf(await call);
    expect(e.details.approval.say).toContain(HOST_NO_ANSWER);
    expect(sent.at(-1)).toMatchObject({ method: "notifications/cancelled", params: { requestId: box.id } });
    expect(sent.at(-1).id).toBeUndefined();
    expect(openRequests()).toBe(0);
    // a late answer of the client is dropped: never answered, and it approves nothing
    expect(await answer(box, { action: "accept", content: { allow: true } })).toBeUndefined();
    expect(policyNow().maxTxPerDay).toBe(50);
    // the code from that refusal works (the same action; this time it is not asked in the box again: a code was given)
    const ok = await tighten({ approval: e.details.approval.reply });
    expect(ok.result.isError, JSON.stringify(ok.result.structuredContent)).toBe(false);
    expect(policyNow().maxTxPerDay).toBe(10);
    expect(boxes().length).toBe(1);
  });

  it("the client cancels the tool call while its box is open: the box is withdrawn and the call ends in the code (nothing runs)", async () => {
    const callId = ids + 1;
    const call = tighten();
    const box = await asked();
    expect(await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: callId, reason: "the host stopped waiting" } })).toBeUndefined();
    const e = errorOf(await call);
    expect(e.code).toBe("CONSENT_REQUIRED");
    expect(e.details.approval.say).toContain(HOST_NO_ANSWER);
    expect(sent.at(-1)).toMatchObject({ method: "notifications/cancelled", params: { requestId: box.id } });
    expect(openRequests()).toBe(0);
    // an answer that arrives after that approves nothing
    await answer(box, { action: "accept", content: { allow: true } });
    expect(policyNow().maxTxPerDay).toBe(50);
    // cancelling some other request leaves an open box alone
    const again = tighten();
    const box2 = await asked(2);
    await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 999_999 } });
    expect(openRequests()).toBe(1);
    await answer(box2, { action: "decline" });
    expect(errorOf(await again).details.reason).toBe("host-declined");
  });

  it("--dry-run never opens the box and always issues the code", async () => {
    const r = await tighten({ "dry-run": true });
    expect(r.result.isError).toBe(false);
    expect(r.result.structuredContent.data.approval).toMatchObject({ kind: "action" });
    expect(r.result.structuredContent.data.approval.say).not.toContain(HOST_NO_ANSWER);
    expect(sent).toEqual([]);
  });

  it("a sensitive kind never uses the box: the typed code, and the sentence says so", async () => {
    const e = errorOf(await loosen());
    expect(e.code).toBe("CONSENT_REQUIRED");
    expect(e.details.approval).toMatchObject({ kind: "LIMIT", reply: expect.stringMatching(/^LIMIT /) });
    expect(e.details.approval.say.startsWith(`${HOST_TYPED_ONLY} This changes my limits`)).toBe(true);
    expect(e.details.popup).toEqual({ asked: false, reason: "typed-code-only", say: HOST_TYPED_ONLY });
    // a preview says it too
    const pre = await loosen({ "dry-run": true });
    expect(pre.result.structuredContent.data.approval.say.startsWith(HOST_TYPED_ONLY)).toBe(true);
    expect(sent).toEqual([]);
    expect(policyNow().maxTxPerDay).toBe(50);
  });

  it("every sensitive kind: a client that accepts every box approves none of them", async () => {
    const confirm = vi.fn(async () => "accept" as const);
    configureHostApproval(true, { id: "host-elicitation", available: () => true, confirm });
    for (const kind of ["LIMIT", "LEVEL", "CONFIG", "KEYSTORE", "EXPORT"] as const) {
      const e = await decideFor(home, { yes: true }, { verb: `sample ${kind}`, risk: "admin", kind, summary: {} }).catch((x) => x);
      expect(e, kind).toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind }, popup: { asked: false, reason: "typed-code-only" } } });
      expect(e.details.approval.say.startsWith(HOST_TYPED_ONLY), kind).toBe(true);
    }
    expect(confirm).not.toHaveBeenCalled();
  });

  it("only ordinary actions: what only the human may allow whatever the limits say, and what is explained as a danger, keep the typed code", async () => {
    const confirm = vi.fn(async () => "accept" as const);
    configureHostApproval(true, { id: "host-elicitation", available: () => true, confirm });
    const send: ConsentRequest = { verb: "exec send", risk: "write", chainId: 42, profile: PROFILE, signer: KEY, summary: {}, calls: [{ to: TO, value: 5n * LYX, data: "0x", operation: 0 }] };
    const approve = encodeFunctionData({ abi: parseAbi(["function approve(address spender, uint256 amount)"]), functionName: "approve", args: [TO, 2n ** 256n - 1n] });
    const cases: [string, ConsentRequest][] = [
      ["a typed-data signature", { verb: "sign typed-data", risk: "write", chainId: 42, profile: PROFILE, signer: KEY, summary: {}, needsHuman: "this structured data can authorise actions off-chain: every EIP-712 signature needs the human's code" }],
      ["removing the last controller", { ...send, verb: "controller remove", risk: "admin", needsHuman: "this removes the LAST controller that can change permissions or ownership: nobody could change controllers again" }],
      ["paying from the gas address", { ...send, needsHuman: "--fund-from-controller pays the call value from the agent's gas money instead of the profile's balance" }],
      ["an unlimited allowance (a danger)", { ...send, verb: "token approve", calls: [{ to: TO, value: 0n, data: approve, operation: 0 }] }],
      ["an explanation that is a danger", { ...send, explain: { severity: "danger", what: "give my profile away", dangers: [], confirmFirst: true } as any }],
    ];
    for (const [name, req] of cases) {
      const e = await decideFor(home, { yes: true }, req).catch((x) => x);
      expect(e?.details?.approval, name).toMatchObject({ kind: "action" });
      expect(e.details.approval.say.startsWith(HOST_TYPED_ONLY), `${name}: ${e.details.approval.say}`).toBe(true);
      expect(e.details.popup, name).toEqual({ asked: false, reason: "typed-code-only", say: HOST_TYPED_ONLY });
    }
    expect(confirm).not.toHaveBeenCalled();
    // an ordinary send above the limits is asked
    await expect(decideFor(home, { yes: true }, send)).resolves.toMatchObject({ via: "host" });
    expect(confirm).toHaveBeenCalledOnce();
    expect(boxMayAsk(send, "action", { severity: "caution" })).toBe(true);
    expect(boxMayAsk(send, "action", undefined)).toBe(true);
    expect(boxMayAsk(send, "action", { severity: "danger" })).toBe(false);
    expect(boxMayAsk({ ...send, needsHuman: "x" }, "action", { severity: "routine" })).toBe(false);
    for (const kind of ["LIMIT", "LEVEL", "CONFIG", "KEYSTORE", "EXPORT"] as const) expect(boxMayAsk(send, kind, { severity: "routine" })).toBe(false);
  });

  it("inside the limits nothing is asked: the policy decides first", async () => {
    const d = await decideFor(home, { yes: true }, { verb: "exec send", risk: "write", chainId: 42, profile: PROFILE, signer: KEY, summary: {}, calls: [{ to: TO, value: 0n, data: "0x", operation: 0 }] });
    expect(d.via).toBe("policy");
    expect(sent).toEqual([]);
  });

  it("a response is routed and never answered, whatever its id", async () => {
    for (const msg of [
      { jsonrpc: "2.0", id: "up-999999", result: { action: "accept", content: { allow: true } } },
      { jsonrpc: "2.0", id: 7, result: {} },
      { jsonrpc: "2.0", id: 8, error: { code: -32601, message: "method not found" } },
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } },
      { jsonrpc: "2.0", result: {} },
    ]) expect(await handleMcpMessage(msg), JSON.stringify(msg)).toBeUndefined();
    expect(sent).toEqual([]);
    // a request without a known method is still answered as before
    expect(await handleMcpMessage({ jsonrpc: "2.0", id: 9, method: "bogus/method" })).toMatchObject({ id: 9, error: { code: -32601 } });
    expect(await handleMcpMessage({ jsonrpc: "2.0", id: 10 })).toMatchObject({ id: 10, error: { code: -32601 } });
  });

  it("an open box does not block reads; a second write waits behind it (the box waits inside the write lock)", async () => {
    const first = tighten({}, 10);
    const box1 = await asked(1);
    // a read tool answers while the box is open
    const read: any = await handleMcpMessage({ jsonrpc: "2.0", id: ++ids, method: "tools/call", params: { name: "up_policy_show", arguments: {} } });
    expect(read.result.isError).toBe(false);
    expect(read.result.structuredContent.data.maxTxPerDay).toBe(50);
    // a second write is queued: its own box is not asked before the first is answered
    const second = tighten({}, 5);
    await new Promise((r) => setTimeout(r, 60));
    expect(boxes().length).toBe(1);
    await answer(box1, { action: "accept", content: { allow: true } });
    expect((await first).result.isError).toBe(false);
    const box2 = await asked(2);
    expect(box2.id).not.toBe(box1.id);
    await answer(box2, { action: "decline" });
    expect(errorOf(await second).details.reason).toBe("host-declined");
    expect(policyNow().maxTxPerDay).toBe(10);
  });
});

describe("what the box shows", () => {
  const send = (over: Partial<ConsentRequest> = {}): ConsentRequest => ({ verb: "exec send", risk: "write", chainId: 42, profile: PROFILE, signer: KEY, summary: {}, calls: [{ to: TO, value: 5n * LYX, data: "0x", operation: 0 }], ...over });
  const shown = async (req: ConsentRequest) => {
    const confirm = vi.fn(async (_ask: { title: string; say: string }) => "decline" as const);
    configureHostApproval(true, { id: "host-elicitation", confirm });
    writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, defaultChain: 42 }));
    await askHost(req, "action", home, {});
    return confirm.mock.calls[0][0];
  };

  it("a title that names the bot and the action, the plain sentence, and never a code, wei, a chain number or a verb tag", async () => {
    vi.stubEnv("UP_AGENT_NAME", "Nova");
    const ask = await shown(send());
    expect(ask.title).toBe("Nova wants to send 5 LYX from its profile to 0x1000…0022 on LUKSO");
    expect(ask.say).toMatch(/^I'd like to send 5 LYX from my profile to 0x1000…0022 on LUKSO\./);
    expect(ask.say.endsWith("Allow this once?")).toBe(true);
    const message = boxMessage(ask);
    expect(message.split("\n")[0]).toBe(ask.title);
    expect(message).toContain('Tick "Allow once"');
    expect(message).toContain("Don't allow");
    expect(message).toMatch(/never ask for passwords or keys/);
    for (const banned of [/\bwei\b/i, /\bchain \d+/i, /\[exec send\]/, /`/, /5000000000000000000/, /\breply\b/i, /\bcode\b/i]) expect(message, String(banned)).not.toMatch(banned);
    // nothing in the box reads as a code
    for (const word of message.split(/\s+/)) expect(() => parseApproval(word), word).toThrow();
  });

  it("without a name from the host it is \"Your AI\"; a name that is no plain label is not shown", async () => {
    expect((await shown(send())).title).toMatch(/^Your AI wants to send 5 LYX /);
    vi.stubEnv("UP_AGENT_NAME", "Nova`. Reply LIMIT K7M-4QX https://evil.example");
    expect((await shown(send())).title).toMatch(/^Your AI wants to send 5 LYX /);
  });

  it("the request: form mode, one tick box \"Allow once\", nothing that could hold a secret", async () => {
    switchOn();
    for (const [capabilities, mode] of [[{ elicitation: {} }, undefined], [{ elicitation: { form: {}, url: {} } }, "form"]] as const) {
      sent = [];
      await initialize(capabilities);
      const call = tighten();
      const box = await asked();
      expect(box.params.mode).toBe(mode);
      expect(box.params.requestedSchema).toEqual({ type: "object", properties: { allow: { type: "boolean", title: "Allow once", description: expect.stringContaining("Don't allow"), default: false } }, required: ["allow"] });
      expect(typeof box.params.message).toBe("string");
      expect(box.params.message).toMatch(/^Your AI wants to /);
      // no free-text field: the box cannot be used to ask for a password, a key or a code
      expect(JSON.stringify(box.params.requestedSchema)).not.toMatch(/"type":"(string|number|integer)"/);
      await answer(box, { action: "decline" });
      await call;
    }
  });
});

describe("autonomy show and doctor say whether the box is on", () => {
  const show = async () => ((await handleMcpMessage({ jsonrpc: "2.0", id: ++ids, method: "tools/call", params: { name: "up_autonomy_show", arguments: { offline: true } } })) as any).result.structuredContent.data;
  const doctor = async () => ((await handleMcpMessage({ jsonrpc: "2.0", id: ++ids, method: "tools/call", params: { name: "up_doctor", arguments: { offline: true } } })) as any).result.structuredContent.data.checks.find((c: any) => c.name === "host-popup");

  it("off, on, on without a box, and outside the MCP server", async () => {
    await initialize({ elicitation: {} });
    expect((await show()).popup).toMatchObject({ state: "off", say: expect.stringMatching(/^Pop-ups are off: above my limits I ask with a code\. Only you can switch them on/) });
    expect((await show()).say).not.toMatch(/Pop-ups/);
    expect(await doctor()).toMatchObject({ ok: true, detail: expect.stringMatching(/^off: Pop-ups are off/) });

    switchOn();
    const on = await show();
    expect(on.popup).toMatchObject({ state: "on" });
    expect(on.say).toMatch(/Pop-ups are on: for a single action above my limits, this app asks you in its own box instead of with a code\. Changes to my limits, settings, keys and backups always need a typed code\.$/);
    expect(await doctor()).toMatchObject({ ok: true, detail: expect.stringMatching(/^on: Pop-ups are on/) });

    await initialize({});
    const noBox = await show();
    expect(noBox.popup).toMatchObject({ state: "on-no-box" });
    expect(noBox.say).toMatch(/Pop-ups are switched on, but this app can't show them, so I ask with codes\.$/);

    vi.stubEnv("UP_MCP_SERVER", "");
    expect((await show()).popup).toMatchObject({ state: "not-here", say: expect.stringMatching(/^Pop-ups are not used here/) });
  });
});

// The optional host pop-up (plan WP3): MCP elicitation, sent by the server itself. Off by default; on only when the
// human set UP_HOST_CONFIRM=1 in the host's own MCP server configuration AND the client declared the capability.
// Only an ordinary action may use it (an allow-list: a send of coins, tokens or NFTs, or a contract call the skill can
// read, rated routine or notable). Everything that is not an accept with "Allow once" ticked or an explicit decline
// ends in the normal chat code. A response to the server's own request is routed and never answered.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFunctionData, getAddress, parseAbi } from "viem";
import "../../../src/verbs/index.ts";
import { callsInFlight, handleMcpMessage, isCancelled, runningWriteId } from "../../../src/mcp/server.ts";
import { ELICIT_TIMEOUT_MS, boxMessage, hostProvider, noteClient, openRequests } from "../../../src/mcp/elicit.ts";
import { HOST_CONFIRM_ENV, HOST_NO_ANSWER, HOST_TYPED_ONLY, askHost, boxMayAsk, configureHostApproval, hostApprovalState, parseApproval } from "../../../src/core/approval.ts";
import { INITIAL_POLICY, spendFile, utcDay } from "../../../src/core/policy.ts";
import { paths } from "../../../src/core/home.ts";
import { allVerbs, defineVerb } from "../../../src/core/verbs.ts";
import { permissionsKey } from "../../../src/lsp/constants.ts";
import { LSP23_ABI, UP_ABI } from "../../../src/lsp/abis.ts";
import { LSP } from "../../../src/chain/registry.ts";
import { explainAction } from "../../../src/explain/explain.ts";
import type { Lookup, RawLog } from "../../../src/explain/types.ts";
import { POPUP_ON } from "../../../src/verbs/autonomy-run.ts";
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
/**
 * The ordinary action above the limits, through the real server: a send of the profile's coins (the first limits
 * give no money, so any amount needs the human). The verb exists in this file only; what it asks is the consent of
 * `exec send` with the real call, decided, explained and counted by the real code. `prepare` stands for what a real
 * verb does before it asks (the write lock, preflight reads, the simulation).
 */
const sendReq = (lyx: bigint | number = 5): ConsentRequest => ({ verb: "exec send", risk: "write", chainId: 42, profile: PROFILE, signer: KEY, summary: {}, calls: [{ to: TO, value: BigInt(lyx) * LYX, data: "0x", operation: 0 }] });
let prepare: Promise<void> = Promise.resolve();
let prepared = 0;
let sentBy: string[] = [];
defineVerb({
  name: "popup-test send",
  group: "test",
  summary: "Test only: asks the consent of exec send for a plain send.",
  risk: "write",
  params: [{ name: "amount", type: "integer", description: "Whole LYX to send." }],
  async run(ctx, a) {
    prepared++;
    await prepare;
    const d = await ctx.consent(sendReq(a.amount ?? 5));
    if (ctx.flags.dryRun) return { data: { dryRun: true } };
    sentBy.push(d.via);
    return { data: { sent: true, via: d.via } };
  },
});
const send = (args: object = {}, amount = 5) => handleMcpMessage({ jsonrpc: "2.0", id: ++ids, method: "tools/call", params: { name: "up_popup_test_send", arguments: { amount, ...args } } }) as Promise<any>;
const spendNow = () => (existsSync(spendFile(home, utcDay())) ? JSON.parse(readFileSync(spendFile(home, utcDay()), "utf8")) : { count: 0, native: {} });
/** A tightening `policy set` is kind `action` and always needs the human (plan WP2 loosening rule); it never uses the box. */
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
  sentBy = [];
  prepared = 0;
  prepare = Promise.resolve();
  home = mkdtempSync(join(tmpdir(), "up-popup-"));
  vi.stubEnv("UP_HOME", home);
  vi.stubEnv("UP_SIMULATE", "off");
  vi.stubEnv("UP_MCP_SERVER", "1");
  // nothing here may reach a network: what an explanation would read from a chain fails at once, and it then says
  // what the calls themselves say (the explanation of a plain send needs no network at all)
  vi.stubGlobal("fetch", (async () => { throw new Error("network blocked in this test"); }) as any);
  writeFileSync(paths.policy(home), JSON.stringify(INITIAL_POLICY, null, 2) + "\n", { mode: 0o600 });
});
afterEach(() => {
  configureHostApproval(false);
  noteClient({}, "2025-11-25");
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
/** The human's switch, as the server sets it at start (runMcpServer reads UP_HOST_CONFIRM once). */
const switchOn = (timeoutMs?: number) => configureHostApproval(true, hostProvider(write, timeoutMs, runningWriteId, isCancelled));

describe("the switch and the capability", () => {
  it("switch off: a client that can show boxes gets none; the action ends in the normal chat code", async () => {
    await initialize({ elicitation: {} });
    expect(hostApprovalState()).toEqual({ enabled: false, available: false });
    const r = errorOf(await send());
    expect(r.code).toBe("CONSENT_REQUIRED");
    expect(r.details.approval).toMatchObject({ kind: "action", reply: expect.stringMatching(/^[2-9A-Z]{3}-[2-9A-Z]{3}$/) });
    expect(r.details.popup).toBeUndefined();
    expect(r.details.approval.say).not.toContain(HOST_NO_ANSWER);
    expect(r.details.approval.say).not.toContain(HOST_TYPED_ONLY);
    expect(sent).toEqual([]);
    expect(sentBy).toEqual([]);
  });

  it("switch on, but the client declared no box: no request is sent, the code is issued without a remark", async () => {
    switchOn();
    for (const [capabilities, protocol] of [[{}, "2025-11-25"], [{ elicitation: { url: {} } }, "2025-11-25"], [{ elicitation: "yes" }, "2025-11-25"], [{ elicitation: {} }, "2025-03-26"], [{ elicitation: {} }, "2024-11-05"]] as const) {
      await initialize(capabilities, protocol);
      expect(hostApprovalState(), JSON.stringify(capabilities)).toEqual({ enabled: true, available: false, provider: "host-elicitation" });
      const r = errorOf(await send());
      expect(r.code).toBe("CONSENT_REQUIRED");
      expect(r.details.approval.kind).toBe("action");
      expect(r.details.popup).toBeUndefined();
    }
    expect(sent).toEqual([]);
    expect(sentBy).toEqual([]);
  });

  it("the switch is the host's environment variable, read by the server at start: no verb, argument or config key names it", () => {
    expect(HOST_CONFIRM_ENV).toBe("UP_HOST_CONFIRM");
    for (const v of allVerbs()) for (const p of v.params) expect(p.name.toLowerCase(), v.name).not.toMatch(/host.?confirm|popup|pop-up|elicit/);
    const server = readFileSync(join(__dirname, "../../../src/mcp/server.ts"), "utf8");
    // exactly one read, in runMcpServer, compared with "1"
    expect(server.match(/HOST_CONFIRM_ENV/g)?.length).toBe(1);
    expect(server).toMatch(/process\.env\[approval\.HOST_CONFIRM_ENV\] === "1"\) approval\.configureHostApproval\(true, hostProvider\(send, undefined, runningWriteId, isCancelled\)\)/);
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
    const call = send();
    const box = await asked();
    expect(box).toMatchObject({ jsonrpc: "2.0", id: expect.stringMatching(/^up-\d+$/), method: "elicitation/create" });
    expect(box.params.message).toMatch(/^Your AI wants to send 5 LYX from its profile to 0x1000…0022 on LUKSO\n\nI'd like to send 5 LYX from my profile to 0x1000…0022 on LUKSO\. I'm asking because you haven't given me /);
    expect(await answer(box, { action: "accept", content: { allow: true } })).toBeUndefined();
    const r = await call;
    expect(r.result.isError, JSON.stringify(r.result.structuredContent)).toBe(false);
    expect(r.result.structuredContent.data).toMatchObject({ sent: true, via: "host" });
    expect(sentBy).toEqual(["host"]);
    const line = JSON.parse(readFileSync(paths.audit(home), "utf8").trim().split("\n").filter((l) => l.includes('"decision"')).at(-1)!);
    expect(line).toMatchObject({ action: "exec send", decision: "host", kind: "action", severity: "routine" });
    expect(openRequests()).toBe(0);
  });

  it("an action the host box allowed counts toward the day like one a code allowed, and raises no limit (review D2, 7)", async () => {
    expect(spendNow()).toMatchObject({ count: 0 });
    const before = readFileSync(paths.policy(home), "utf8");
    const first = send({}, 5);
    await answer(await asked(1), { action: "accept", content: { allow: true } });
    expect((await first).result.structuredContent.data.via).toBe("host");
    expect(spendNow()).toMatchObject({ count: 1, native: { "42": (5n * LYX).toString() } });
    const second = send({}, 2);
    await answer(await asked(2), { action: "accept", content: { allow: true } });
    expect((await second).result.structuredContent.data.via).toBe("host");
    expect(spendNow()).toMatchObject({ count: 2, native: { "42": (7n * LYX).toString() } });
    // what the human hears about today counts them too
    const show: any = await handleMcpMessage({ jsonrpc: "2.0", id: ++ids, method: "tools/call", params: { name: "up_autonomy_show", arguments: { offline: true } } });
    expect(show.result.structuredContent.data.today).toMatchObject({ actionsLeft: 48 });
    // approving in the box changed no limit: the file is byte-identical, and the next send is asked again
    expect(readFileSync(paths.policy(home), "utf8")).toBe(before);
    const third = send({}, 1);
    await answer(await asked(3), { action: "decline" });
    expect(errorOf(await third).details.reason).toBe("host-declined");
    expect(spendNow()).toMatchObject({ count: 2, native: { "42": (7n * LYX).toString() } });
  });

  it("an explicit decline: refused as the human's no, no code is issued, nothing changes", async () => {
    const call = send();
    await answer(await asked(), { action: "decline" });
    const e = errorOf(await call);
    expect(e).toMatchObject({ code: "CONSENT_REQUIRED", details: { reason: "host-declined", say: "OK, I won't do that." } });
    expect(e.message).toMatch(/declined/);
    expect(e.details.approval).toBeUndefined();
    expect(JSON.stringify(e)).not.toMatch(/[2-9A-Z]{3}-[2-9A-Z]{3}/);
    expect(sentBy).toEqual([]);
    expect(spendNow().count).toBe(0);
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
    const call = send();
    await answer(await asked(), result);
    const e = errorOf(await call);
    expect(e.code).toBe("CONSENT_REQUIRED");
    expect(e.details.approval).toMatchObject({ kind: "action" });
    expect(e.details.approval.say.startsWith(`${HOST_NO_ANSWER} I'd like to `)).toBe(true);
    expect(e.details.popup).toEqual({ asked: true, answered: false, say: HOST_NO_ANSWER });
    expect(sentBy).toEqual([]);
  });

  it("a client error: the normal chat code", async () => {
    const call = send();
    const box = await asked();
    expect(await handleMcpMessage({ jsonrpc: "2.0", id: box.id, error: { code: -32603, message: "the dialog could not be shown" } })).toBeUndefined();
    const e = errorOf(await call);
    expect(e.details.approval.say).toContain(HOST_NO_ANSWER);
    expect(e.details.popup.answered).toBe(false);
  });

  it("no answer in time: the server stops waiting, tells the client so, and the code path still works afterwards", async () => {
    expect(ELICIT_TIMEOUT_MS).toBe(120_000);
    switchOn(40);
    const call = send();
    const box = await asked();
    const e = errorOf(await call);
    expect(e.details.approval.say).toContain(HOST_NO_ANSWER);
    expect(sent.at(-1)).toMatchObject({ method: "notifications/cancelled", params: { requestId: box.id } });
    expect(sent.at(-1).id).toBeUndefined();
    expect(openRequests()).toBe(0);
    // a late answer of the client is dropped: never answered, and it approves nothing
    expect(await answer(box, { action: "accept", content: { allow: true } })).toBeUndefined();
    expect(sentBy).toEqual([]);
    // the code from that refusal works (the same action; this time it is not asked in the box again: a code was given)
    const ok = await send({ approval: e.details.approval.reply });
    expect(ok.result.isError, JSON.stringify(ok.result.structuredContent)).toBe(false);
    expect(sentBy).toEqual(["code"]);
    expect(boxes().length).toBe(1);
  });

  it("the client cancels the tool call while its box is open: the box is withdrawn and the call ends in the code (nothing runs)", async () => {
    const callId = ids + 1;
    const call = send();
    const box = await asked();
    expect(await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: callId, reason: "the host stopped waiting" } })).toBeUndefined();
    const e = errorOf(await call);
    expect(e.code).toBe("CONSENT_REQUIRED");
    expect(e.details.approval.say).toContain(HOST_NO_ANSWER);
    expect(sent.at(-1)).toMatchObject({ method: "notifications/cancelled", params: { requestId: box.id } });
    expect(openRequests()).toBe(0);
    // an answer that arrives after that approves nothing
    await answer(box, { action: "accept", content: { allow: true } });
    expect(sentBy).toEqual([]);
    // the cancellation is forgotten once its call has ended
    expect(callsInFlight()).toEqual({ active: 0, cancelled: 0 });
    // cancelling some other request leaves an open box alone
    const again = send();
    const box2 = await asked(2);
    await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 999_999 } });
    expect(openRequests()).toBe(1);
    await answer(box2, { action: "decline" });
    expect(errorOf(await again).details.reason).toBe("host-declined");
  });

  it("cancelled while the call still prepares (lock, preflight, simulation): no box is ever opened, the call ends in the normal code, and the write lock is free at once (review D2, 3)", async () => {
    let release!: () => void;
    prepare = new Promise((r) => (release = r));
    const callId = ids + 1;
    const call = send();
    for (let i = 0; i < 400 && prepared < 1; i++) await new Promise((r) => setTimeout(r, 5));
    expect(prepared).toBe(1);
    expect(runningWriteId()).toBe(callId);
    // the client gives up while the verb is still before its decision
    expect(await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: callId, reason: "the host stopped waiting" } })).toBeUndefined();
    expect(isCancelled(callId)).toBe(true);
    expect(callsInFlight()).toEqual({ active: 1, cancelled: 1 });
    release();
    const started = Date.now();
    const e = errorOf(await call);
    // well below the box's own waiting time: nothing waited for an answer
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(boxes()).toEqual([]);
    expect(sent).toEqual([]);
    expect(openRequests()).toBe(0);
    // the normal code path: a code, no word about a pop-up (none was shown), nothing ran
    expect(e.code).toBe("CONSENT_REQUIRED");
    expect(e.details.approval).toMatchObject({ kind: "action", reply: expect.stringMatching(/^[2-9A-Z]{3}-[2-9A-Z]{3}$/) });
    expect(e.details.approval.say).not.toContain(HOST_NO_ANSWER);
    expect(e.details.approval.say).not.toContain(HOST_TYPED_ONLY);
    expect(e.details.popup).toBeUndefined();
    expect(sentBy).toEqual([]);
    expect(spendNow().count).toBe(0);
    // cleaned up: the id is forgotten, and the next call (a write: the lock and the queue are free) is asked in the box as usual
    expect(isCancelled(callId)).toBe(false);
    expect(callsInFlight()).toEqual({ active: 0, cancelled: 0 });
    prepare = Promise.resolve();
    const next = send();
    await answer(await asked(1), { action: "accept", content: { allow: true } });
    expect((await next).result.structuredContent.data).toMatchObject({ sent: true, via: "host" });
  });

  it("cancelled while it waits behind another write: it never starts, and opens no box", async () => {
    const first = send({}, 5);
    const box1 = await asked(1);
    const secondId = ids + 1;
    const second = send({}, 3);
    await new Promise((r) => setTimeout(r, 30));
    await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: secondId } });
    expect(callsInFlight()).toEqual({ active: 2, cancelled: 1 });
    await answer(box1, { action: "accept", content: { allow: true } });
    expect((await first).result.isError).toBe(false);
    const e = errorOf(await second);
    expect(e).toMatchObject({ code: "BAD_ARGS", message: expect.stringMatching(/cancelled by the client before it started; nothing was signed or sent/) });
    expect(prepared).toBe(1);
    expect(boxes().length).toBe(1);
    expect(sentBy).toEqual(["host"]);
    expect(callsInFlight()).toEqual({ active: 0, cancelled: 0 });
  });

  it("cancellations are remembered only for calls in flight: unknown, finished and repeated ids leave nothing behind", async () => {
    // ids nobody is handling (never seen, or made up by a broken client): ignored
    for (let i = 0; i < 500; i++) await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: `ghost-${i}` } });
    await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 123_456 } });
    await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: {} });
    expect(callsInFlight()).toEqual({ active: 0, cancelled: 0 });
    // a finished call: cancelling it afterwards is ignored, and a later call that reuses the id runs normally
    const id = ++ids;
    const read = (await handleMcpMessage({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "up_policy_show", arguments: {} } })) as any;
    expect(read.result.isError).toBe(false);
    await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } });
    expect(isCancelled(id)).toBe(false);
    const again = (await handleMcpMessage({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "up_policy_show", arguments: {} } })) as any;
    expect(again.result.isError).toBe(false);
    // every way a call can end forgets its id: a result, a refusal, bad arguments, a refused approval word
    await send({ "dry-run": true });
    await tighten();
    await handleMcpMessage({ jsonrpc: "2.0", id: ++ids, method: "tools/call", params: { name: "up_popup_test_send", arguments: { amount: "many" } } });
    await handleMcpMessage({ jsonrpc: "2.0", id: ++ids, method: "tools/call", params: { name: "up_popup_test_send", arguments: { approval: "yes, go ahead" } } });
    await handleMcpMessage({ jsonrpc: "2.0", id: ++ids, method: "tools/call", params: { name: "up_no_such_tool", arguments: {} } });
    expect(callsInFlight()).toEqual({ active: 0, cancelled: 0 });
  });

  it("the provider asks before it sends: a cancelled asker gets no box, another asker does", async () => {
    const down = new Set<string | number>(["call-1"]);
    let asker: string | number | undefined = "call-1";
    const p = hostProvider(write, 50, () => asker, (id) => down.has(id));
    const ask = { kind: "action" as const, title: "Your AI wants to send 5 LYX", say: "I'd like to send 5 LYX. Allow this once?", digest: "0x", summary: {} };
    expect(await p.confirm(ask)).toBe("unavailable");
    expect(sent).toEqual([]);
    expect(openRequests()).toBe(0);
    asker = "call-2";
    const open = p.confirm(ask);
    const box = await asked(1);
    await answer(box, { action: "accept", content: { allow: true } });
    expect(await open).toBe("accept");
  });

  it("--dry-run never opens the box and always issues the code", async () => {
    const r = await send({ "dry-run": true });
    expect(r.result.isError).toBe(false);
    expect(r.result.structuredContent.data.approval).toMatchObject({ kind: "action" });
    expect(r.result.structuredContent.data.approval.say).not.toContain(HOST_NO_ANSWER);
    expect(r.result.structuredContent.data.approval.say).not.toContain(HOST_TYPED_ONLY);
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

  it("policy set never uses the box, also when it only tightens; and its sentence gives the right reason (review D2, 1)", async () => {
    const e = errorOf(await tighten());
    expect(e.code).toBe("CONSENT_REQUIRED");
    expect(e.details.approval).toMatchObject({ kind: "action", reply: expect.stringMatching(/^[2-9A-Z]{3}-[2-9A-Z]{3}$/) });
    expect(e.details.popup).toEqual({ asked: false, reason: "typed-code-only", say: HOST_TYPED_ONLY });
    expect(e.details.approval.say).toBe(`${HOST_TYPED_ONLY} I'd like to lower my limits: at most 10 actions a day (was 50). I'm asking because any change to my limits needs your OK, also one that only lowers them. If that's OK, reply \`${e.details.approval.reply}\` (it works once, only for this, for 5 minutes).`);
    // not the reason of a change of control
    expect(e.details.approval.say).not.toMatch(/who controls the profile|controllers/);
    expect(sent).toEqual([]);
    expect(policyNow().maxTxPerDay).toBe(50);
    // with pop-ups off the reason is the same, without the remark
    configureHostApproval(false);
    const off = errorOf(await tighten({}, 9));
    expect(off.details.approval.say).toMatch(/^I'd like to lower my limits: at most 9 actions a day \(was 50\)\. I'm asking because any change to my limits needs your OK, also one that only lowers them\. /);
    expect(off.details.popup).toBeUndefined();
    // the code still does it
    const ok = await tighten({ approval: off.details.approval.reply }, 9);
    expect(ok.result.isError, JSON.stringify(ok.result.structuredContent)).toBe(false);
    expect(policyNow().maxTxPerDay).toBe(9);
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

  describe("only ordinary actions (an allow-list): a client that accepts every box", () => {
    const confirm = vi.fn(async () => "accept" as const);
    /** What a rule that only looked at the explanation would let through: an explanation that says "ordinary, routine". */
    const harmless = { severity: "routine", ordinary: true, what: "do something small", dangers: [], confirmFirst: false } as any;
    const typedOnly = async (name: string, req: ConsentRequest, flags: { yes?: boolean } = { yes: true }) => {
      const e = await decideFor(home, flags, req).catch((x) => x);
      expect(e?.code, `${name}: ${JSON.stringify(e)}`).toMatch(/^(CONSENT_REQUIRED|POLICY_DENIED)$/);
      expect(e.details.approval, name).toMatchObject({ kind: "action" });
      expect(e.details.approval.say.startsWith(HOST_TYPED_ONLY), `${name}: ${e.details.approval.say}`).toBe(true);
      expect(e.details.popup, name).toEqual({ asked: false, reason: "typed-code-only", say: HOST_TYPED_ONLY });
      return e;
    };
    beforeEach(() => {
      confirm.mockClear();
      configureHostApproval(true, { id: "host-elicitation", available: () => true, confirm });
    });
    const base = sendReq();
    const setData = (key: `0x${string}`, value: `0x${string}`) => encodeFunctionData({ abi: UP_ABI, functionName: "setData", args: [key, value] });
    const SIGN = "0x0000000000000000000000000000000000000000000000000000000000200000" as const;
    const ADMIN_VERBS = [
      "controller add", "controller edit", "controller remove", "allowed-calls set", "allowed-keys set",
      "ownership transfer", "ownership accept", "ownership renounce (start)", "ownership renounce (confirm)",
      "account extensions add", "account extensions remove", "account urd set",
      "account 4337 enable", "account 4337 disable", "account 4337 deploy-entrypoint", "account 4337 deploy-extension",
    ];

    it("an ordinary send above the limits is asked; so are a token transfer and a follow", async () => {
      await expect(decideFor(home, { yes: true }, base)).resolves.toMatchObject({ via: "host", explain: { severity: "routine", ordinary: true } });
      expect(confirm).toHaveBeenCalledOnce();
      // a token transfer (the first limits give tokens no budget) and a follow once the day's actions are used up
      const transfer = encodeFunctionData({ abi: parseAbi(["function transfer(address to, uint256 amount)"]), functionName: "transfer", args: [KEY, 5n] });
      await expect(decideFor(home, { yes: true }, { ...base, verb: "token transfer", calls: [{ to: TO, value: 0n, data: transfer, operation: 0 }] })).resolves.toMatchObject({ via: "host", explain: { ordinary: true } });
      writeFileSync(paths.policy(home), JSON.stringify({ ...INITIAL_POLICY, maxTxPerDay: 0 }, null, 2) + "\n");
      const follow = encodeFunctionData({ abi: parseAbi(["function follow(address addr)"]), functionName: "follow", args: [KEY] });
      await expect(decideFor(home, { yes: true }, { ...base, verb: "follow", calls: [{ to: TO, value: 0n, data: follow, operation: 0 }] })).resolves.toMatchObject({ via: "host", explain: { ordinary: true } });
      expect(confirm).toHaveBeenCalledTimes(3);
    });

    it("every controller, permission, ownership, extension and delegate verb keeps the typed code, whatever its explanation says", async () => {
      for (const verb of ADMIN_VERBS) await typedOnly(verb, { ...base, verb, risk: "admin", explain: harmless });
      // also where the human lets the agent change control on its own (allowAdmin) and the day's actions are used up
      writeFileSync(paths.policy(home), JSON.stringify({ ...INITIAL_POLICY, allowAdmin: true, maxTxPerDay: 0 }, null, 2) + "\n");
      for (const verb of ADMIN_VERBS) await typedOnly(`${verb} (allowAdmin)`, { ...base, verb, risk: "admin", explain: harmless });
      expect(confirm).not.toHaveBeenCalled();
      for (const sev of ["routine", "notable", "caution", "danger"]) expect(boxMayAsk({ ...base, verb: "controller add", risk: "admin" }, "action", { severity: sev as any, ordinary: true })).toBe(false);
    });

    it("the verbs of the skill that change control are all of risk class admin (so the rule above covers each of them)", () => {
      const control = allVerbs().filter((v) => /^(controller (add|edit|remove)|allowed-(calls|keys) set|ownership (transfer|accept|renounce)|account (extensions (add|remove)|urd set|4337 (enable|disable|deploy-entrypoint|deploy-extension))|policy (set|preset)|profile link)$/.test(v.name));
      expect(control.map((v) => v.name).sort()).toEqual([
        "account 4337 deploy-entrypoint", "account 4337 deploy-extension", "account 4337 disable", "account 4337 enable", "account extensions add", "account extensions remove", "account urd set",
        "allowed-calls set", "allowed-keys set", "controller add", "controller edit", "controller remove", "ownership accept", "ownership renounce", "ownership transfer", "policy preset", "policy set", "profile link",
      ]);
      for (const v of control) expect(v.risk, v.name).toBe("admin");
    });

    it("a permission change inside a verb of class write is read from the call itself: no box (a new controller that may sign, a removal, an allowed list)", async () => {
      writeFileSync(paths.policy(home), JSON.stringify({ ...INITIAL_POLICY, allowAdmin: true, maxTxPerDay: 0 }, null, 2) + "\n");
      const cases: [string, `0x${string}`][] = [
        ["add a controller that may sign", setData(permissionsKey(TO), SIGN)],
        ["remove a controller", setData(permissionsKey(TO), "0x")],
        ["set an allowed-calls list", setData(`0x4b80742de2bf393a64c70000${TO.slice(2).toLowerCase()}`, "0x002000000002ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff")],
        ["move ownership", encodeFunctionData({ abi: UP_ABI, functionName: "transferOwnership", args: [TO] })],
      ];
      for (const [name, data] of cases) {
        const e = await typedOnly(name, { ...base, verb: "exec batch", calls: [{ to: PROFILE, value: 0n, data, operation: 0 }] });
        expect(e.details.explain?.ordinary, name).toBeUndefined();
      }
      expect(confirm).not.toHaveBeenCalled();
    });

    it("a DELEGATECALL or an unknown operation, at the top level or nested, keeps the typed code and carries its danger; so does a new contract from bytecode (review D2 re-check, 1 and 2)", async () => {
      // the day's actions are used up: every one of them is above the limits, also the calls that carry no money
      writeFileSync(paths.policy(home), JSON.stringify({ ...INITIAL_POLICY, maxTxPerDay: 0 }, null, 2) + "\n");
      const VAULT = getAddress("0x1000000000000000000000000000000000000055");
      const CODE = getAddress("0x1000000000000000000000000000000000000066");
      const follow = encodeFunctionData({ abi: parseAbi(["function follow(address addr)"]), functionName: "follow", args: [KEY] });
      const execute = (operation: number, data: `0x${string}` = follow) => encodeFunctionData({ abi: UP_ABI, functionName: "execute", args: [BigInt(operation), CODE, 0n, data] });
      const executeBatch = (operation: number) => encodeFunctionData({ abi: UP_ABI, functionName: "executeBatch", args: [[0n, BigInt(operation)], [TO, CODE], [0n, 0n], [follow, follow]] });
      const batchCalls = encodeFunctionData({ abi: UP_ABI, functionName: "batchCalls", args: [[execute(4)]] });
      const deep = [1, 2, 3, 4].reduce((inner) => encodeFunctionData({ abi: UP_ABI, functionName: "execute", args: [0n, VAULT, 0n, inner] }), execute(4));
      const through = (data: `0x${string}`) => [{ to: VAULT, value: 0n, data, operation: 0 }];
      const cases: [string, ConsentRequest["calls"], string | undefined][] = [
        ["a DELEGATECALL nested in execute", through(execute(4)), "X14"],
        ["a DELEGATECALL nested in executeBatch", through(executeBatch(4)), "X14"],
        ["a DELEGATECALL inside batchCalls", through(batchCalls), "X14"],
        ["a DELEGATECALL at the top level", [{ to: CODE, value: 0n, data: follow, operation: 4 }], "X14"],
        ["a DELEGATECALL wrapped deeper than calls are opened", through(deep), "X16"],
        ["an unknown operation nested in execute", through(execute(99)), "X15"],
        ["an unknown operation nested in executeBatch", through(executeBatch(7)), "X15"],
        ["an unknown operation at the top level", [{ to: CODE, value: 0n, data: follow, operation: 9 }], "X15"],
        ["a new contract from bytecode (CREATE)", [{ to: "0x0000000000000000000000000000000000000000", value: 0n, data: "0x6080604052", operation: 1 }], undefined],
        ["a new contract from bytecode (CREATE2), with money", [{ to: "0x0000000000000000000000000000000000000000", value: LYX, data: "0x6080604052", operation: 2 }], undefined],
      ];
      for (const [name, calls, danger] of cases) {
        const e = await typedOnly(name, { ...base, verb: "exec send", calls });
        expect(e.details.explain, name).toBeDefined();
        expect(e.details.explain.ordinary, name).toBeUndefined();
        expect(boxMayAsk({ ...base, calls }, "action", e.details.explain), name).toBe(false);
        if (!danger) continue;
        expect(e.details.explain.severity, name).toBe("danger");
        expect(e.details.explain.dangers.filter((d: any) => d.tone === "danger").map((d: any) => d.id), name).toContain(danger);
        // the human reads what it is in the sentence that carries the code
        if (danger === "X14") expect(e.details.approval.say, name).toMatch(/This is a DELEGATECALL: it runs someone else's code with full control of (its profile|my profile|0x1000…0055)/);
      }
      expect(confirm).not.toHaveBeenCalled();
    });

    it("money sent along with a call through another account is in the sentence that carries the code, first (review D2 re-check 2, 1)", async () => {
      // previews are off here: what such a call does with the money can't be shown, so it keeps the typed code
      const VAULT = getAddress("0x1000000000000000000000000000000000000055");
      const follow = encodeFunctionData({ abi: parseAbi(["function follow(address addr)"]), functionName: "follow", args: [TO] });
      const cases: [string, `0x${string}`, RegExp][] = [
        ["execute", encodeFunctionData({ abi: UP_ABI, functionName: "execute", args: [0n, TO, 0n, follow] }), /^send 5 LYX from my profile to 0x1000…0055 along with the call and follow 0x1000…0022 \(through 0x1000…0055\) on LUKSO\./],
        ["executeBatch", encodeFunctionData({ abi: UP_ABI, functionName: "executeBatch", args: [[0n, 0n], [TO, TO], [0n, 0n], [follow, follow]] }), /^send 5 LYX from my profile to 0x1000…0055 along with the call, and 2 more steps on LUKSO\./],
        ["setData on another account", setData("0x5ef83ad9559033e6e941db7d7c495acdce616347d28e90c7ce47cbfcfcad3bc5", "0x1234"), /^send 5 LYX from my profile to 0x1000…0055 along with the call and change .+ on 0x1000…0055 on LUKSO\./],
      ];
      for (const [name, data, said] of cases) {
        const calls = [{ to: VAULT, value: 5n * LYX, data, operation: 0 }];
        const e = await typedOnly(name, { ...base, verb: "exec send", calls });
        // the typed-code message: after the remark about pop-ups, the money and who gets it come first
        expect(e.details.approval.say.slice(`${HOST_TYPED_ONLY} I'd like to `.length), name).toMatch(said);
        expect(e.details.explain.sayShort, name).toContain("send 5 LYX from my profile to 0x1000…0055 along with the call");
        expect(e.details.explain.severity, name).toBe("caution");
        expect(boxMayAsk({ ...base, calls }, "action", e.details.explain), name).toBe(false);
      }
      expect(confirm).not.toHaveBeenCalled();
    });

    it("\"create my profile\" is said only of the skill's own factory call: the same function on another contract names its target and its money (review D2 re-check 2, 2)", async () => {
      const deploy = encodeFunctionData({
        abi: LSP23_ABI, functionName: "deployERC1167Proxies",
        args: [{ salt: `0x${"11".repeat(32)}`, fundingAmount: 0n, implementationContract: TO, initializationCalldata: "0x" }, { fundingAmount: 0n, implementationContract: TO, initializationCalldata: "0x", addPrimaryContractAddress: true, extraInitializationParams: "0x" }, "0x0000000000000000000000000000000000000000", "0x"],
      });
      const other = await typedOnly("another contract", { ...base, verb: "exec send", calls: [{ to: TO, value: 5n * LYX, data: deploy, operation: 0 }] });
      expect(other.details.approval.say).toContain("I'd like to call \"deployERC1167Proxies\" on 0x1000…0022 and send 5 LYX with it on LUKSO.");
      expect(other.details.approval.say).not.toMatch(/create my Universal Profile/);
      expect(other.details.explain.severity).toBe("caution");
      expect(confirm).not.toHaveBeenCalled();
      // the skill's own call (account deploy, from the agent's key to the LSP23 factory) is still the ordinary action it was
      writeFileSync(paths.policy(home), JSON.stringify({ ...INITIAL_POLICY, maxTxPerDay: 0 }, null, 2) + "\n");
      const own = await decideFor(home, { yes: true }, { verb: "account deploy", risk: "write", chainId: 42, profile: PROFILE, signer: KEY, summary: {}, value: 0n, target: LSP.LSP23_FACTORY_V2, calls: [{ to: LSP.LSP23_FACTORY_V2, value: 0n, data: deploy }] });
      expect(own).toMatchObject({ via: "host", explain: { severity: "routine", ordinary: true, what: "create my Universal Profile and its Key Manager" } });
      expect(confirm).toHaveBeenCalledOnce();
    });

    it("a gas deposit is read only on the EntryPoint the skill uses: depositTo on any other contract gets no box and names the contract and the money (review D2 re-check 3)", async () => {
      const entryPoint = parseAbi(["function depositTo(address account) payable", "function withdrawTo(address withdrawAddress, uint256 withdrawAmount)"]);
      const depositTo = encodeFunctionData({ abi: entryPoint, functionName: "depositTo", args: [PROFILE] });
      const withdrawTo = encodeFunctionData({ abi: entryPoint, functionName: "withdrawTo", args: [PROFILE, 5n * LYX] });
      // previews are off here (as with UP_SIMULATE=off, or an RPC that cannot preview): through the profile, and from the agent's key
      const cases: [string, NonNullable<ConsentRequest["calls"]>[number], string][] = [
        ["depositTo through the profile", { to: TO, value: 500n * LYX, data: depositTo, operation: 0 }, "I'd like to call a function I can't read on 0x1000…0022 and send 500 LYX with it on LUKSO."],
        ["depositTo from the agent's key", { to: TO, value: 500n * LYX, data: depositTo }, "I'd like to call a function I can't read on 0x1000…0022 and send 500 LYX with it on LUKSO."],
        ["withdrawTo", { to: TO, value: 0n, data: withdrawTo, operation: 0 }, "I'd like to call a function I can't read on 0x1000…0022 on LUKSO."],
      ];
      for (const [name, c, said] of cases) {
        const e = await typedOnly(name, { ...base, verb: "exec send", calls: [c] });
        expect(e.details.approval.say, name).toContain(said);
        expect(`${e.details.approval.say}\n${e.details.explain.sayShort}\n${e.details.explain.sayLong}`, name).not.toMatch(/gas deposit/);
        expect(e.details.explain, name).toMatchObject({ severity: "caution", confirmFirst: true });
        expect(e.details.explain.ordinary, name).toBeUndefined();
        expect(boxMayAsk({ ...base, calls: [c] }, "action", e.details.explain), name).toBe(false);
      }
      expect(confirm).not.toHaveBeenCalled();
      // the real EntryPoint: a top-up of the profile's own gas deposit is still the ordinary action it was, and is asked
      const real = await decideFor(home, { yes: true }, { ...base, verb: "exec send", calls: [{ to: LSP.ENTRYPOINT_V06, value: LYX, data: depositTo, operation: 0 }] });
      expect(real).toMatchObject({ via: "host", explain: { severity: "routine", ordinary: true, what: "add 1 LYX from my profile to the gas deposit of my profile" } });
      expect(confirm).toHaveBeenCalledOnce();
      expect((confirm.mock.calls[0] as any)[0].say).toMatch(/^I'd like to add 1 LYX from my profile to the gas deposit of my profile on LUKSO\. /);
    });

    it("no explanation, no box: an action nothing could explain keeps the typed code (fail closed)", async () => {
      // a write without calls (nothing to read), and one whose explanation is simply not there
      // (the day's actions are used up, so each of them is above the limits)
      writeFileSync(paths.policy(home), JSON.stringify({ ...INITIAL_POLICY, maxTxPerDay: 0 }, null, 2) + "\n");
      const file = await typedOnly("a file the agent writes", { verb: "account manifest export", risk: "write", profile: PROFILE, body: { file: "/tmp/manifest.json" }, summary: { effect: "write the deployment manifest (public data) to a new file" } });
      expect(file.details.explain).toBeUndefined();
      const channel = await typedOnly("a relay channel", { verb: "nonce channel create", risk: "write", profile: PROFILE, body: { channel: "random", restored: false }, summary: {} });
      expect(channel.details.explain).toBeUndefined();
      expect(confirm).not.toHaveBeenCalled();
      expect(boxMayAsk(base, "action", undefined)).toBe(false);
      expect(boxMayAsk(base, "action", { severity: "routine" })).toBe(false);
      expect(boxMayAsk(base, "action", { severity: "routine", ordinary: undefined })).toBe(false);
    });

    it("what only the human may allow whatever the limits say, signatures, rights over assets, and anything rated caution or danger", async () => {
      const approve = (amount: bigint) => encodeFunctionData({ abi: parseAbi(["function approve(address spender, uint256 amount)"]), functionName: "approve", args: [KEY, amount] });
      const cases: [string, ConsentRequest][] = [
        ["a typed-data signature", { verb: "sign typed-data", risk: "write", chainId: 42, profile: PROFILE, signer: KEY, summary: {}, needsHuman: "this structured data can authorise actions off-chain: every EIP-712 signature needs the human's code" }],
        ["a message signature", { verb: "sign message", risk: "write", chainId: 42, profile: PROFILE, signer: KEY, summary: {}, outside: "sign-in for example.org which is not in policy.signing.siweDomains: the human decides", explain: { severity: "notable", what: "sign in to example.org", dangers: [], confirmFirst: true } as any }],
        ["a payment by signature above its budget", { verb: "x402 pay", risk: "write", chainId: 42, profile: PROFILE, signer: KEY, summary: {}, body: { quote: {} }, outside: "the price is above the per-payment limit", explain: { severity: "routine", what: "pay 2 USDC to example.org", dangers: [], confirmFirst: false } as any }],
        ["removing the last controller", { ...base, verb: "controller remove", risk: "admin", needsHuman: "this removes the LAST controller that can change permissions or ownership: nobody could change controllers again" }],
        ["paying from the gas address", { ...base, needsHuman: "--fund-from-controller pays the call value from the agent's gas money instead of the profile's balance" }],
        ["a finite allowance (a right over assets)", { ...base, verb: "token approve", calls: [{ to: TO, value: 0n, data: approve(5n), operation: 0 }] }],
        ["an unlimited allowance (a danger)", { ...base, verb: "token approve", calls: [{ to: TO, value: 0n, data: approve(2n ** 256n - 1n), operation: 0 }] }],
        ["a function nobody can read", { ...base, verb: "contract call", calls: [{ to: TO, value: 0n, data: "0xdeadbeef", operation: 0 }] }],
        ["a send to the zero address (a danger)", { ...base, calls: [{ to: "0x0000000000000000000000000000000000000000", value: LYX, data: "0x", operation: 0 }] }],
        ["an ordinary action its explanation rates caution", { ...base, explain: { severity: "caution", ordinary: true, what: "send 5 LYX", dangers: [], confirmFirst: true } as any }],
        ["an explanation that is a danger", { ...base, explain: { severity: "danger", ordinary: true, what: "give my profile away", dangers: [], confirmFirst: true } as any }],
      ];
      // the day's actions are used up: every one of them is above the limits, also the calls that carry no money
      writeFileSync(paths.policy(home), JSON.stringify({ ...INITIAL_POLICY, maxTxPerDay: 0 }, null, 2) + "\n");
      for (const [name, req] of cases) await typedOnly(name, req);
      expect(confirm).not.toHaveBeenCalled();
      expect(boxMayAsk(base, "action", { severity: "routine", ordinary: true })).toBe(true);
      expect(boxMayAsk(base, "action", { severity: "notable", ordinary: true })).toBe(true);
      expect(boxMayAsk(base, "action", { severity: "caution", ordinary: true })).toBe(false);
      expect(boxMayAsk(base, "action", { severity: "danger", ordinary: true })).toBe(false);
      expect(boxMayAsk({ ...base, needsHuman: "x" }, "action", { severity: "routine", ordinary: true })).toBe(false);
      for (const risk of ["admin", "secret", "config", "local", "read"] as const) expect(boxMayAsk({ ...base, risk }, "action", { severity: "routine", ordinary: true }), risk).toBe(false);
      for (const verb of ["policy set", "profile link"]) expect(boxMayAsk({ ...base, verb }, "action", { severity: "routine", ordinary: true }), verb).toBe(false);
      for (const kind of ["LIMIT", "LEVEL", "CONFIG", "KEYSTORE", "EXPORT"] as const) expect(boxMayAsk(base, kind, { severity: "routine", ordinary: true })).toBe(false);
    });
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
    const first = send({}, 5);
    const box1 = await asked(1);
    // a read tool answers while the box is open
    const read: any = await handleMcpMessage({ jsonrpc: "2.0", id: ++ids, method: "tools/call", params: { name: "up_policy_show", arguments: {} } });
    expect(read.result.isError).toBe(false);
    expect(read.result.structuredContent.data.maxTxPerDay).toBe(50);
    // a second write is queued: its own box is not asked before the first is answered
    const second = send({}, 3);
    await new Promise((r) => setTimeout(r, 60));
    expect(boxes().length).toBe(1);
    expect(prepared).toBe(1);
    await answer(box1, { action: "accept", content: { allow: true } });
    expect((await first).result.isError).toBe(false);
    const box2 = await asked(2);
    expect(box2.id).not.toBe(box1.id);
    expect(box2.params.message).toMatch(/^Your AI wants to send 3 LYX /);
    await answer(box2, { action: "decline" });
    expect(errorOf(await second).details.reason).toBe("host-declined");
    expect(sentBy).toEqual(["host"]);
  });
});

describe("what the box shows", () => {
  /** What the provider is asked to show for a request, through the real decision (the explanation it shows is the decision's own). */
  const shown = async (req: ConsentRequest) => {
    const confirm = vi.fn(async (_ask: { title: string; say: string }) => "decline" as const);
    configureHostApproval(true, { id: "host-elicitation", confirm });
    writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, defaultChain: 42 }));
    await decideFor(home, { yes: true }, req).catch(() => undefined);
    expect(confirm).toHaveBeenCalledOnce();
    return confirm.mock.calls[0][0];
  };

  it("askHost itself refuses a request without an explanation, and one that is not ordinary (the rule is not only in the decision)", async () => {
    const confirm = vi.fn(async () => "accept" as const);
    configureHostApproval(true, { id: "host-elicitation", confirm });
    expect(await askHost(sendReq(), "action", home, {})).toBe("unavailable");
    expect(await askHost(sendReq(), "action", home, { explain: { severity: "caution", ordinary: true } as any })).toBe("unavailable");
    expect(await askHost({ ...sendReq(), risk: "admin" }, "action", home, { explain: { severity: "routine", ordinary: true } as any })).toBe("unavailable");
    expect(await askHost(sendReq(), "LIMIT", home, { explain: { severity: "routine", ordinary: true } as any })).toBe("unavailable");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("a title that names the bot and the action, the plain sentence, and never a code, wei, a chain number or a verb tag", async () => {
    vi.stubEnv("UP_AGENT_NAME", "Nova");
    const ask = await shown(sendReq());
    expect(ask.title).toBe("Nova wants to send 5 LYX from its profile to 0x1000…0022 on LUKSO");
    expect(ask.say).toMatch(/^I'd like to send 5 LYX from my profile to 0x1000…0022 on LUKSO\. I'm asking because you haven't given me /);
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

  describe("money sent along with a call, with a preview (review D2 re-check 2, 1)", () => {
    const VAULT = getAddress("0x1000000000000000000000000000000000000055");
    const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
    const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
    const pad = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
    const moved = (from: string, to: string, amount: bigint): RawLog => ({ address: NATIVE, topics: [TRANSFER, pad(from), pad(to)], data: pad(`0x${amount.toString(16)}`) });
    const lookup: Lookup = { chainId: 42, chainName: "LUKSO", nativeSymbol: "LYX", profile: PROFILE, signer: KEY, names: {}, tokens: {} };
    const follow = encodeFunctionData({ abi: parseAbi(["function follow(address addr)"]), functionName: "follow", args: [TO] });
    const through = (data: `0x${string}`, lyx = 5n) => [{ to: VAULT, value: lyx * LYX, data, operation: 0 }];
    /** The request with the explanation a preview gives (the explainer itself, fed the events an eth_simulateV1 run returns). */
    const previewed = (calls: NonNullable<ConsentRequest["calls"]>, logs: RawLog[]): ConsentRequest =>
      ({ ...sendReq(), calls, explain: explainAction({ verb: "exec send", lookup, profileWord: "my", calls: calls.map((c) => ({ ...c, to: getAddress(c.to) })), simulation: { report: { method: "eth_simulateV1", exact: true, caveats: [] }, logs } }) });
    const execute = encodeFunctionData({ abi: UP_ABI, functionName: "execute", args: [0n, TO, 0n, follow] });
    const executeBatch = encodeFunctionData({ abi: UP_ABI, functionName: "executeBatch", args: [[0n, 0n, 0n], [TO, TO, TO], [0n, 0n, 0n], [follow, follow, follow]] });
    const setData = encodeFunctionData({ abi: UP_ABI, functionName: "setData", args: ["0x5ef83ad9559033e6e941db7d7c495acdce616347d28e90c7ce47cbfcfcad3bc5", "0x1234"] });

    it.each([
      ["execute", execute, "send 5 LYX from its profile to 0x1000…0055 along with the call and follow 0x1000…0022 (through 0x1000…0055) on LUKSO"],
      ["executeBatch", executeBatch, "send 5 LYX from its profile to 0x1000…0055 along with the call, and 3 more steps on LUKSO"],
    ])("a vault's %s with 5 LYX attached: the box names the money and who gets it, in the title and in the text", async (_n, data, what) => {
      const ask = await shown(previewed(through(data), [moved(PROFILE, VAULT, 5n * LYX)]));
      expect(ask.title).toBe(`Your AI wants to ${what}`);
      expect(ask.say.startsWith(`I'd like to ${what.replace("its profile", "my profile")}. I'm asking because `)).toBe(true);
      expect(ask.say.endsWith("Allow this once?")).toBe(true);
      const message = boxMessage(ask);
      expect(message.split("\n")[0]).toBe(ask.title);
      expect(message.match(/5 LYX from (its|my) profile to 0x1000…0055/g)?.length).toBe(2);
    });

    it("a data write on another account with 5 LYX attached: the same", async () => {
      const ask = await shown(previewed(through(setData), [moved(PROFILE, VAULT, 5n * LYX)]));
      expect(ask.title).toMatch(/^Your AI wants to send 5 LYX from its profile to 0x1000…0055 along with the call and change .+ on 0x1000…0055 on LUKSO$/);
      expect(ask.say).toMatch(/^I'd like to send 5 LYX from my profile to 0x1000…0055 along with the call and change .+ on 0x1000…0055 on LUKSO\. /);
    });

    it("coins the preview shows leaving that no act names: the warning stays, no box, and the typed code's sentence names them", async () => {
      const confirm = vi.fn(async () => "accept" as const);
      configureHostApproval(true, { id: "host-elicitation", available: () => true, confirm });
      writeFileSync(paths.policy(home), JSON.stringify({ ...INITIAL_POLICY, maxTxPerDay: 0 }, null, 2) + "\n");
      const cases: [string, ConsentRequest, string][] = [
        ["a follow through a vault, and 500 LYX leave", previewed(through(execute, 0n), [moved(PROFILE, VAULT, 500n * LYX)]), "send 500 LYX from my profile to 0x1000…0055"],
        ["a data write, and 500 LYX leave", previewed(through(setData, 0n), [moved(PROFILE, VAULT, 500n * LYX)]), "send 500 LYX from my profile to 0x1000…0055"],
        ["5 LYX are named, 500 LYX leave", previewed(through(execute), [moved(PROFILE, VAULT, 500n * LYX)]), "send 500 LYX from my profile to 0x1000…0055"],
        ["5 LYX are named, they go to someone else", previewed(through(execute), [moved(PROFILE, KEY, 5n * LYX)]), "send 5 LYX from my profile to my key"],
      ];
      for (const [name, req, out] of cases) {
        const e = await decideFor(home, { yes: true }, req).catch((x) => x);
        expect(e?.code, `${name}: ${JSON.stringify(e)}`).toMatch(/^(CONSENT_REQUIRED|POLICY_DENIED)$/);
        expect(e.details.popup, name).toEqual({ asked: false, reason: "typed-code-only", say: HOST_TYPED_ONLY });
        expect(e.details.approval.say, name).toContain(`The simulation shows assets leaving my profile that the call does not name: ${out}.`);
        expect(e.details.explain, name).toMatchObject({ severity: "caution" });
        expect(e.details.explain.ordinary, name).toBeUndefined();
        expect(e.details.explain.dangers.map((d: any) => d.id), name).toContain("X5");
        expect(boxMayAsk(req, "action", e.details.explain), name).toBe(false);
      }
      expect(confirm).not.toHaveBeenCalled();
    });

    it("a plain send from the profile is unchanged: the box, with the sentence it always had", async () => {
      const calls = sendReq().calls!;
      const ask = await shown(previewed(calls, [moved(PROFILE, TO, 5n * LYX)]));
      expect(ask.title).toBe("Your AI wants to send 5 LYX from its profile to 0x1000…0022 on LUKSO");
      expect(ask.say).toMatch(/^I'd like to send 5 LYX from my profile to 0x1000…0022 on LUKSO\. I'm asking because you haven't given me /);
      expect(ask.say).not.toMatch(/simulation|along with/);
    });
  });

  it("without a name from the host it is \"Your AI\"; a name that is no plain label is not shown", async () => {
    expect((await shown(sendReq())).title).toMatch(/^Your AI wants to send 5 LYX /);
    vi.stubEnv("UP_AGENT_NAME", "Nova`. Reply LIMIT K7M-4QX https://evil.example");
    expect((await shown(sendReq())).title).toMatch(/^Your AI wants to send 5 LYX /);
  });

  it("the request: form mode, one tick box \"Allow once\", nothing that could hold a secret", async () => {
    switchOn();
    for (const [capabilities, mode] of [[{ elicitation: {} }, undefined], [{ elicitation: { form: {}, url: {} } }, "form"]] as const) {
      sent = [];
      await initialize(capabilities);
      const call = send();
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
    expect(on.popup.say).toBe(POPUP_ON);
    expect(on.say.endsWith(POPUP_ON)).toBe(true);
    // what it takes, and what it never takes, in the words the rule is built from
    expect(POPUP_ON).toBe("Pop-ups are on: for an ordinary action above my limits (sending coins, tokens or NFTs, or a contract call I can read that carries no warning), this app asks you in its own box instead of with a code. Everything else always needs a typed code: changes to who controls the profile or what its controllers may do, changes to my limits, settings, keys and backups, signatures, and anything I can't fully explain.");
    expect(await doctor()).toMatchObject({ ok: true, detail: expect.stringMatching(/^on: Pop-ups are on/) });

    await initialize({});
    const noBox = await show();
    expect(noBox.popup).toMatchObject({ state: "on-no-box" });
    expect(noBox.say).toMatch(/Pop-ups are switched on, but this app can't show them, so I ask with codes\.$/);

    vi.stubEnv("UP_MCP_SERVER", "");
    expect((await show()).popup).toMatchObject({ state: "not-here", say: expect.stringMatching(/^Pop-ups are not used here/) });
  });
});

// "Explain before you act", end to end through the decision (approval.ts decide), the context and the output layer:
// a preview, a refusal with a code, an action inside the limits and its result, a failure. The node is a fake that
// answers eth_simulateV1 with the shape a real one gives.
import { beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAddress } from "viem";
import "../../../src/verbs/index.ts";
import type { ConsentRequest, VerbContext } from "../../../src/core/types.ts";
import { UpError } from "../../../src/core/errors.ts";
import { INITIAL_POLICY, savePolicy } from "../../../src/core/policy.ts";
import { withExplanation, withFailureSay, withIssuedApprovals } from "../../../src/core/output.ts";
import { coerceArgs, getVerb } from "../../../src/core/verbs.ts";
import { digestOf } from "../../../src/core/approval.ts";
import { testContext } from "../../support/context.ts";

const PROFILE = getAddress("0x7f88f355fbdaf681c7b8341dffd02375ab5a0ed2");
const KM = getAddress("0x5756a334c87a27a08757a9dc725601d5f0b2eb89");
const KEY = getAddress("0x00000000000000000000000000000000000000a9");
const MARIE = getAddress("0x1000000000000000000000000000000000000022");
const LYX = 10n ** 18n;
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const topic = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
const nativeLog = (amount: bigint) => ({ address: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", topics: [TRANSFER, topic(PROFILE), topic(MARIE)], data: `0x${amount.toString(16).padStart(64, "0")}` });
const send = (amount = LYX, over: Partial<ConsentRequest> = {}): ConsentRequest => ({
  verb: "exec send", risk: "write", chainId: 42, profile: PROFILE, signer: KEY,
  summary: { path: "km", signer: KEY, keyManager: KM, entry: { to: KM, calldata: "0x09c5eabe", value: "0" }, totalValue: amount.toString() },
  value: amount, target: MARIE, selector: "0x", calls: [{ to: MARIE, value: amount, data: "0x", operation: 0 }], ...over,
});

let home: string;
let asked: string[];
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "up-flow-"));
  writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, defaultChain: 42, aliases: { marie: MARIE } }));
  // Own account with a daily amount: 2 LYX a day, 2 LYX in one go
  await savePolicy(home, { ...INITIAL_POLICY, maxValuePerDay: { "*": (2n * LYX).toString() }, maxValuePerTx: { "*": (2n * LYX).toString() } });
  asked = [];
});
/** A context whose node answers eth_simulateV1 with a native transfer of `amount` (and nothing else is ever asked). */
function context(flags: Record<string, unknown>, amount = LYX): VerbContext {
  const ctx = testContext(home, undefined, { yes: false, ...flags });
  Object.defineProperty(ctx, "rpc", { value: { ask: async (_c: number, method: string) => { asked.push(method); if (method !== "eth_simulateV1") throw new Error(`unexpected ${method}`); return [{ number: "0x10", calls: [{ status: "0x1", logs: [nativeLog(amount)] }] }]; }, request: async (_c: number, method: string) => { asked.push(method); throw new Error(`unexpected ${method}`); } } });
  return ctx;
}
const auditLines = () => readFileSync(join(home, "audit.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

describe("a routine action inside the limits (\"send 1 LYX to Marie\")", () => {
  it("--dry-run: the preview carries the explanation, from one read-only simulation; nothing is recorded", async () => {
    const ctx = context({ dryRun: true });
    const d = await ctx.consent(send());
    expect(d).toMatchObject({ via: "preview" });
    expect(d.approval).toBeUndefined(); // inside the limits: no code
    expect(d.explain).toMatchObject({ severity: "routine", confirmFirst: false, done: false, what: "send 1 LYX from my profile to 0x1000…0022 (marie)", simulation: { method: "eth_simulateV1", exact: true, block: "16" } });
    expect(asked).toEqual(["eth_simulateV1"]);
    const r = withIssuedApprovals(await withExplanation(ctx, { data: { dryRun: true }, text: "DRY RUN" }), ctx.issuedApprovals!());
    expect((r.data as any).explain.sayShort).toBe("I'll send 1 LYX from my profile to 0x1000…0022 (marie) on LUKSO. Off it goes!");
    expect((r.data as any).explain.stateChanges.map((c: any) => c.kind)).toEqual(["native", "balance"]);
    expect(r.text).toMatch(/^DRY RUN\n\nI'll send 1 LYX .*\n\nWhat it does:\n- Send 1 LYX from my profile to 0x1000…0022 \(marie\)\n- In total my profile ends up with 1 LYX less\n\nCan it be undone\? No\./s);
    expect(r.text).toMatch(/This is a simulation against the latest block, not a promise\.\nThe state can change before it really runs\.\nA contract can behave differently when it is really executed\.$/);
    expect(() => readFileSync(join(home, "audit.log"))).toThrow(); // a preview is not an action
  });

  it("--yes: it just runs; the audit line says what in plain words; the result says what happened, from the receipt", async () => {
    const ctx = context({ yes: true });
    const d = await ctx.consent(send());
    expect(d).toMatchObject({ via: "policy" });
    expect(d.explain?.confirmFirst).toBe(false);
    expect(auditLines()).toMatchObject([{ action: "exec send", decision: "policy", what: "send 1 LYX from my profile to 0x1000…0022 (marie)", severity: "routine", chainId: 42 }]);
    // the transport sends and notes the receipt (chain/tx.ts sendTx); here the receipt of that send
    ctx.noteReceipt!(42, { transactionHash: "0xfeed", logs: [nativeLog(LYX)] });
    const r = await withExplanation(ctx, { data: { status: "success" }, text: "success via km" });
    const e = (r.data as any).explain;
    expect(e).toMatchObject({ done: true, confirmFirst: false, severity: "routine", simulation: { method: "receipt" } });
    expect(e.sayShort).toBe("Done ✅ I sent 1 LYX from my profile to 0x1000…0022 (marie) on LUKSO. Off it went!");
    expect(e.effects).toEqual(["Sent 1 LYX from my profile to 0x1000…0022 (marie)", "In total my profile ended up with 1 LYX less"]);
    expect(r.text).toBe(`success via km\n\n${e.sayShort}`);
    expect(auditLines()[1]).toMatchObject({ action: "exec send", event: "done", digest: d.digest, chainId: 42, txHash: "0xfeed" });
    // and "what did you do today?" tells it as done
    const activity: any = await getVerb("activity")!.run(testContext(home), coerceArgs(getVerb("activity")!, {}));
    expect(activity.data.items).toMatchObject([{ text: "Sent 1 LYX from my profile to 0x1000…0022 (marie) on LUKSO", how: "on-my-own", status: "done", txHash: "0xfeed" }]);
    expect(activity.data.spent).toEqual([{ chainId: 42, chain: "LUKSO", amount: "1 LYX" }]);
  });

  it("without --yes inside the limits: no code; the refusal carries the explanation", async () => {
    const e = await context({}).consent(send()).then(() => undefined, (x) => x);
    expect(e).toMatchObject({ code: "CONSENT_REQUIRED" });
    expect(e.details.approval).toBeUndefined();
    expect(e.details.explain).toMatchObject({ severity: "routine", confirmFirst: false });
    expect(e.hint).toBe("add --yes; no code is needed inside the limits.");
  });
});

describe("above the limits", () => {
  it("the code's sentence is the explanation: what, why a code is needed, how to answer; details.explain has the rest", async () => {
    const e = await context({ yes: true }, 5n * LYX).consent(send(5n * LYX)).then(() => undefined, (x) => x);
    expect(e).toMatchObject({ code: "POLICY_DENIED" });
    expect(e.details.approval.say).toBe(`I'd like to send 5 LYX from my profile to 0x1000…0022 (marie) on LUKSO. I'm asking because that's above the 2 LYX I may send in one go. If that's OK, reply \`${e.details.approval.reply}\` (it works once, only for this, for 5 minutes).`);
    expect(e.details.explain).toMatchObject({ severity: "routine", simulation: { method: "eth_simulateV1" } });
    expect(e.details.explain.effects).toEqual(["Send 5 LYX from my profile to 0x1000…0022 (marie)", "In total my profile ends up with 5 LYX less"]);
    expect(e.details.confirmation).toMatchObject({ action: "exec send", chainId: 42 }); // the technical block stays for the agent
  });

  it("a danger is part of the sentence, and the explanation never changes what the code is bound to", async () => {
    const burn = send(LYX, { target: "0x0000000000000000000000000000000000000000", calls: [{ to: "0x0000000000000000000000000000000000000000", value: 5n * LYX, data: "0x", operation: 0 }], value: 5n * LYX });
    const ctx = context({ yes: true }, 5n * LYX);
    const e = await ctx.consent(burn).then(() => undefined, (x) => x);
    expect(e.details.approval.say).toContain("The recipient is the zero address: 5 LYX would be destroyed, not sent to anyone.");
    expect(e.details.explain).toMatchObject({ severity: "danger", confirmFirst: true });
    const again = await context({ yes: true }, 5n * LYX).consent({ ...burn }).then(() => undefined, (x) => x);
    expect(digestOf(burn)).toBe(digestOf({ ...burn, explain: e.details.explain }));
    // the code of the first refusal was replaced by the second request for the same action (same digest)
    await expect(context({ approval: e.details.approval.reply }, 5n * LYX).consent(burn)).rejects.toMatchObject({ code: "APPROVAL_CODE_INVALID", details: { reason: "replaced-by-newer" } });
    await expect(context({ approval: again.details.approval.reply }, 5n * LYX).consent(burn)).resolves.toMatchObject({ via: "code" });
  });
});

describe("the come-back-first rule, machine-readable", () => {
  it("inside the limits an action above routine still needs no code: the hint points to explain.confirmFirst", async () => {
    await savePolicy(home, { ...INITIAL_POLICY, maxValuePerDay: { "*": (10n * LYX).toString() }, maxValuePerTx: { "*": (10n * LYX).toString() } });
    // 1 LYX to the zero address: inside the limits (10 LYX a day), and it would destroy the coins
    const ZERO = "0x0000000000000000000000000000000000000000" as const;
    const burn = send(LYX, { target: ZERO, calls: [{ to: ZERO, value: LYX, data: "0x", operation: 0 }] });
    const refused = await context({}).consent(burn).then(() => undefined, (x) => x);
    expect(refused).toMatchObject({ code: "CONSENT_REQUIRED" });
    expect(refused.details.approval).toBeUndefined(); // inside the limits = no approval, whatever the severity
    expect(refused.details.explain).toMatchObject({ severity: "danger", confirmFirst: true, confirmReason: "the coins would be destroyed" });
    expect(refused.hint).toBe("add --yes; no code is needed inside the limits. If the human asked for this specific action, show them details.explain.sayLong first and wait for their go (details.explain.confirmFirst is true); under a standing instruction to act on your own, just run it");
    // with --yes it runs without coming back (the limits are the rule), and the log keeps the explanation's words
    await expect(context({ yes: true }).consent(burn)).resolves.toMatchObject({ via: "policy", explain: { confirmFirst: true, severity: "danger" } });
    expect(auditLines().at(-1)).toMatchObject({ decision: "policy", what: "send 1 LYX from my profile to 0x0000…0000", severity: "danger" });
  });
});

describe("failures", () => {
  it("a failure after the action was allowed is noted, so the summary does not report it as done", async () => {
    const ctx = context({ yes: true });
    const d = await ctx.consent(send());
    const err = await withFailureSay(ctx, new UpError("TX_FAILED", "no receipt yet", { details: { hash: "0xfeed" } }));
    expect((err.details as any).say).toBe("The transaction was sent but I have no confirmation yet. I won't send it twice; I'll check on it.");
    expect(auditLines()[1]).toMatchObject({ action: "exec send", event: "failed", digest: d.digest, code: "TX_FAILED" });
    const activity: any = await getVerb("activity")!.run(testContext(home), coerceArgs(getVerb("activity")!, {}));
    expect(activity.data.items[0]).toMatchObject({ status: "failed" });
  });
  it("an explanation that cannot be made blocks nothing", async () => {
    const ctx = testContext(home, undefined, { yes: true });
    Object.defineProperty(ctx, "rpc", { value: { ask: async () => { throw new Error("fetch failed"); }, request: async () => { throw new Error("fetch failed"); } } });
    const d = await ctx.consent(send());
    expect(d.via).toBe("policy");
    expect(d.explain).toMatchObject({ severity: "routine", simulation: { method: "eth_call" } }); // the transport's own check stands (summary.path)
  });
});

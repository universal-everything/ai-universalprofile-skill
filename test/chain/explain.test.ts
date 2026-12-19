// "Explain before you act" (2.0.0 D1) on the local chain, with a real Universal Profile: the explanation of a
// preview, of a refusal and of a finished send (from the receipt), permission changes judged against the state
// read from the chain (the lock-out guard), and the default-profile rule after a real deployment.
//
// The local node (Hardhat EDR) is asked for eth_simulateV1 first. Where it has no such method, these tests cover
// the fallback (eth_call: "I only checked that it won't fail") on the real chain, and the eth_simulateV1 path is
// covered with recorded answers in test/unit/explain (simulate, changes, flow).
import { beforeAll, describe, expect, it } from "vitest";
import { parseEther, type Address } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { getHarness, type Harness } from "./harness.ts";
import { testContext, testSigner } from "../support/context.ts";
import { deployProfileFor, initCodeFor, RECORDER_RUNTIME, runVerb as run } from "../support/mock-relayer.ts";
import "../../src/lsp/verbs.ts";
import "../../src/verbs/index.ts";
import type { Signer, VerbContext } from "../../src/core/types.ts";
import { INITIAL_POLICY, savePolicy } from "../../src/core/policy.ts";
import { withExplanation } from "../../src/core/output.ts";
import { NO_PREVIEW } from "../../src/explain/simulate.ts";
import type { Explanation } from "../../src/explain/types.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

let h: Harness;
let agent: Signer;
let home: string;
let profile: Address;
let recorder: Address;
let simulateV1: boolean;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const STRANGER = "0x1000000000000000000000000000000000000022" as Address;
/** A fresh context per command, as the CLI makes one. */
const ctxOf = (flags: Record<string, unknown> = {}): VerbContext => testContext(home, agent, { yes: true, ...flags });
const explainOf = (ctx: VerbContext): Explanation => ctx.explained!().decisions[0].explain;

beforeAll(async () => {
  h = await getHarness();
  agent = testSigner(generatePrivateKey());
  await h.fund(agent.address, parseEther("10"));
  home = h.newHome();
  const setup = testContext(home, agent, { approval: "the human approves the setup" });
  const m = await deployProfileFor(setup, agent, h.chainId);
  profile = m.profile;
  await setup.saveConfig({ ...(await setup.config()), defaultProfile: profile });
  await h.fund(profile, parseEther("5"));
  recorder = await h.deployRaw(initCodeFor(RECORDER_RUNTIME));
  // Own account with a daily amount, so a small send is inside the limits
  await savePolicy(home, { ...INITIAL_POLICY, maxValuePerDay: { "*": parseEther("1").toString() }, maxValuePerTx: { "*": parseEther("1").toString() } });
  simulateV1 = await h.request("eth_simulateV1", [{ blockStateCalls: [{ calls: [{ from: agent.address, to: STRANGER }] }], traceTransfers: true }, "latest"]).then((r: any) => Array.isArray(r) && r[0]?.calls?.[0]?.status === "0x1", () => false);
}, 120_000);

describe("the local node and eth_simulateV1", () => {
  it("records whether the local node offers it (the tests below assert the matching path)", () => {
    expect(typeof simulateV1).toBe("boolean");
  });
});

describe("a send inside the limits", () => {
  it("--dry-run: the explanation of what would happen, with the right simulation report, and no code", async () => {
    const ctx = ctxOf({ dryRun: true });
    const r = await run(ctx, "exec send", { to: STRANGER, value: "0.001ether", via: "km" });
    expect(r.data.status).toBe("dry-run");
    expect(ctx.issuedApprovals!()).toEqual([]);
    const e = explainOf(ctx);
    expect(e).toMatchObject({ severity: "routine", confirmFirst: false, done: false, what: `send 0.001 ETH from my profile to ${short(STRANGER)}`, reversible: "no" });
    expect(e.sayShort).toBe(`I'll send 0.001 ETH from my profile to ${short(STRANGER)} on Local test EVM. Off it goes!`);
    if (simulateV1) {
      expect(e.simulation).toMatchObject({ method: "eth_simulateV1", exact: true });
      expect(e.stateChanges.map((c) => c.kind)).toEqual(expect.arrayContaining(["native", "balance"]));
    } else {
      // the fallback: the transport's own eth_call proved it will not fail; that is all, and it says so
      expect(e.simulation).toMatchObject({ method: "eth_call", exact: true });
      expect(e.simulation.caveats[0]).toBe(NO_PREVIEW);
      expect(e.sayLong).toContain("This network's RPC can't preview the effects; I only checked that it won't fail.");
      expect(e.effects).toEqual([`Send 0.001 ETH from my profile to ${short(STRANGER)}`]);
    }
    const shown: any = await withExplanation(ctx, r);
    expect(shown.data.explain).toEqual(e);
  });

  it("--yes: it runs, and the result says what happened, read from the receipt's own events", async () => {
    const ctx = ctxOf();
    const before = BigInt(await h.request("eth_getBalance", [STRANGER, "latest"]));
    const r: any = await withExplanation(ctx, await run(ctx, "exec send", { to: STRANGER, value: "0.001ether", via: "km" }));
    expect(r.data.status).toBe("success");
    expect(BigInt(await h.request("eth_getBalance", [STRANGER, "latest"]))).toBe(before + parseEther("0.001"));
    const e: Explanation = r.data.explain;
    expect(e).toMatchObject({ done: true, confirmFirst: false, severity: "routine", simulation: { method: "receipt" } });
    expect(e.sayShort).toBe(`Done ✅ I sent 0.001 ETH from my profile to ${short(STRANGER)} on Local test EVM. Off it went!`);
    // a receipt has no transfer log for native coin: the move is read from the profile's Executed event
    expect(e.stateChanges.filter((c) => c.kind === "native")).toMatchObject([{ from: profile, to: STRANGER, amount: parseEther("0.001").toString() }]);
    expect(e.effects).toEqual([`Sent 0.001 ETH from my profile to ${short(STRANGER)}`, "In total my profile ended up with 0.001 ETH less"]);
    const audit = readFileSync(join(home, "audit.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(audit.at(-2)).toMatchObject({ action: "exec send", decision: "policy", what: `send 0.001 ETH from my profile to ${short(STRANGER)}` });
    expect(audit.at(-1)).toMatchObject({ action: "exec send", event: "done", txHash: r.data.txHash });
    const activity = await run(ctxOf(), "activity", {});
    expect(activity.data.items.at(-1)).toMatchObject({ text: `Sent 0.001 ETH from my profile to ${short(STRANGER)} on Local test EVM`, how: "on-my-own", status: "done" });
  });

  it("through the LSP0 path the explanation is the same action", async () => {
    const ctx = ctxOf({ dryRun: true });
    await run(ctx, "exec send", { to: STRANGER, value: "0.001ether", via: "lsp0" });
    expect(explainOf(ctx)).toMatchObject({ severity: "routine", what: `send 0.001 ETH from my profile to ${short(STRANGER)}`, simulation: { exact: true } });
  });
});

describe("above the limits", () => {
  it("the refusal's code sentence says what, in coin units, and why; details.explain carries the explanation", async () => {
    const e = await run(ctxOf(), "exec send", { to: STRANGER, value: "2ether", via: "km" }).then(() => undefined, (x) => x);
    expect(e).toMatchObject({ code: "POLICY_DENIED" });
    expect(e.details.approval.say).toBe(`I'd like to send 2 ETH from my profile to ${short(STRANGER)} on Local test EVM. I'm asking because that's above the 1 ETH I may send in one go. If that's OK, reply \`${e.details.approval.reply}\` (it works once, only for this, for 5 minutes).`);
    expect(e.details.explain).toMatchObject({ severity: "routine", what: `send 2 ETH from my profile to ${short(STRANGER)}` });
  });
});

describe("a call the skill cannot read", () => {
  it("is said to be unreadable, and the human hears it first even inside the limits", async () => {
    const ctx = ctxOf({ dryRun: true });
    await run(ctx, "exec send", { to: recorder, data: "0xdeadbeef", via: "km" });
    const e = explainOf(ctx);
    expect(e).toMatchObject({ severity: "caution", confirmFirst: true, confirmReason: "I can't read what this function does", what: `call a function I can't read on ${short(recorder)}` });
    expect(e.dangers.map((d) => d.id)).toEqual(simulateV1 ? ["X1"] : ["X1", "X6"]);
    expect(e.sayLong).not.toContain("deadbeef");
  });
});

describe("permission changes are judged against the state read from the chain", () => {
  it("adding a controller with SUPER_CALL: red, with the app's warning and each permission in words", async () => {
    const ctx = ctxOf({ dryRun: true });
    await run(ctx, "controller add", { address: STRANGER, permissions: "SUPER_CALL,SIGN" });
    const e = explainOf(ctx);
    expect(e).toMatchObject({ severity: "danger", headline: "Add controller", confirmFirst: true });
    expect(e.what).toBe(`add ${short(STRANGER)} as a controller of my profile with Super call and Sign`);
    expect(e.dangers.map((d) => d.id)).toEqual(["W2a", "W5i", "W33"]);
    expect(e.dangers.map((d) => d.id)).not.toContain("W26"); // the state before was read
    expect(e.effects).toContain("    - Super call: Can call any smart contract as my profile, including its tokens and NFTs, without limits.");
    // the code's sentence (a change of control always needs the human) carries the danger
    const approval = ctx.issuedApprovals!()[0];
    expect(approval.say).toMatch(/^I'd like to add 0x1000…0022 as a controller of my profile with Super call and Sign on Local test EVM\. I'm asking because changing who controls the profile, or what its controllers may do, always needs your OK\. Unrestricted access to my assets: /);
  });

  it("removing the last key that can administer the profile (the agent's own): the lock-out guard, from the real controller list", async () => {
    const ctx = ctxOf({ dryRun: true });
    await run(ctx, "controller remove", { address: agent.address });
    const e = explainOf(ctx);
    expect(e).toMatchObject({ severity: "danger", headline: "Remove my own key", reversible: "no", confirmReason: "it could lock everyone out of the profile" });
    expect(e.dangers.slice(0, 3).map((d) => d.id)).toEqual(["W20", "W23", "W21"]);
    const approval = ctx.issuedApprovals!()[0];
    // the skill's own lock reason (the human's code is always needed) and the explanation's warning agree
    expect(approval.say).toMatch(/this removes the last controller that can change permissions or ownership: nobody could change controllers again/);
    expect(approval.say).toContain("This might lock everyone out of my profile, completely and forever");
  });

  it("with a second admin the same removal is amber and says who is left", async () => {
    const admin = testSigner(generatePrivateKey());
    const setup = testContext(home, agent, { approval: "the human approves a second admin" });
    await run(setup, "controller add", { address: admin.address, preset: "human-admin" });
    const ctx = ctxOf({ dryRun: true });
    await run(ctx, "controller remove", { address: admin.address });
    const e = explainOf(ctx);
    expect(e).toMatchObject({ severity: "caution", headline: "Remove controller" });
    expect(e.dangers.map((d) => d.id)).toEqual(["W18", "W20s"]);
    expect(e.dangers[1].text).toBe("Checked just now on the network: 1 controller with admin rights after this change.");
  });
});

describe("the default profile of the agent's own, freshly deployed profile", () => {
  it("needs no CONFIG code after a real deployment from this state folder; another address still does", async () => {
    const other = h.newHome();
    const key = testSigner(generatePrivateKey());
    await h.fund(key.address, parseEther("5"));
    // the key is listed in this folder's config, as init does
    const setup = testContext(other, key, { approval: "the human approves the setup" });
    await setup.saveConfig({ ...(await setup.config()), controller: { address: key.address, backend: "memory", createdAt: new Date().toISOString() } });
    const m = await deployProfileFor(setup, key, h.chainId);
    // no default is set yet (review of D1, M3: a default that is already set is never replaced without the code)
    const { defaultProfile: _none, ...withoutDefault } = await setup.config();
    await setup.saveConfig(withoutDefault as any);
    const plain = () => testContext(other, key, { yes: false });
    const r = await run(plain(), "config set", { key: "default-profile", value: m.profile });
    expect(r.data).toEqual({ saved: "default-profile", ownProfile: true });
    expect(JSON.parse(readFileSync(join(other, "config.json"), "utf8")).defaultProfile).toBe(m.profile);
    // it left its line in the audit log
    expect(readFileSync(join(other, "audit.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).at(-1)).toMatchObject({ action: "config set", decision: "policy", kind: "CONFIG", ownProfile: true, value: m.profile });
    // once the human's choice is the default, the agent's own profile does not replace it without their code
    await run(testContext(other, key, { yes: false, approval: "the human picks another profile" }), "config set", { key: "default-profile", value: STRANGER });
    await expect(run(testContext(other, key, { yes: true }), "config set", { key: "default-profile", value: m.profile })).rejects.toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "CONFIG" } } });
    expect(JSON.parse(readFileSync(join(other, "config.json"), "utf8")).defaultProfile).toBe(STRANGER);
    // the first state folder did not deploy that profile: there it needs the human's code
    await expect(run(testContext(home, agent, { yes: true }), "config set", { key: "default-profile", value: m.profile })).rejects.toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "CONFIG" } } });
    await expect(run(plain(), "config set", { key: "default-profile", value: STRANGER })).rejects.toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "CONFIG" } } });
  });
});

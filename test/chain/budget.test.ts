// Plan 5.2: the on-chain Budget test. The wall is the chain, not the skill: with the local policy wide open (and the
// skill bypassed altogether by a raw transaction from the agent's key), the chain still stops
//  - a spend above the LSP7 allowance the human's profile H gave the agent's profile A,
//  - a native send above what A holds,
//  - a token transfer through H by a key that holds the Social level's on-chain preset (AllowedCalls).
// autonomy show for A reports the balance, the allowance left and the Budget worst case.
import { beforeAll, describe, expect, it } from "vitest";
import { encodeFunctionData, parseEther, toHex, type Address, type Hex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { getHarness, type Harness } from "./harness.ts";
import { testContext, testSigner } from "../support/context.ts";
import { deployProfileFor, runVerb as run } from "../support/mock-relayer.ts";
import { deploy } from "../unit/tokens/support/profile-fixture.ts";
import "../../src/lsp/verbs.ts";
import "../../src/tokens/verbs.ts";
import "../../src/exec/verbs.ts";
import "../../src/verbs/setup.ts";
import type { Signer, VerbContext } from "../../src/core/types.ts";
import { INITIAL_POLICY, savePolicy, type DelegationPolicy } from "../../src/core/policy.ts";
import { bundledAbi } from "../../src/abi/bundled.ts";
import { KM_ABI, UP_ABI } from "../../src/lsp/abis.ts";

const MNEMONIC = "test test test test test test test test test test test junk";
/** A Hardhat default account as a signer: the harness can also send raw transactions from it (no skill code). */
const hardhatSigner = (i: number): Signer => testSigner(toHex(mnemonicToAccount(MNEMONIC, { addressIndex: i }).getHdKey().privateKey!));
const LSP7 = bundledAbi("LSP7DigitalAsset");
const Y = 1000n; // the allowance H gives A
const X = parseEther("2"); // what A holds

let h: Harness;
let human: Signer;
let agent: Signer;
let social: Signer;
let hctx: VerbContext;
let actx: VerbContext;
let H: { profile: Address; keyManager: Address };
let A: { profile: Address; keyManager: Address };
let token: Address;
let shop: Address;

/** Wide open: every chain, target and function, no amount limits (the skill would let anything through). */
const wideOpen = (over: Partial<DelegationPolicy> = {}): DelegationPolicy => ({
  ...INITIAL_POLICY, level: "custom", maxValuePerTx: { "*": (10n ** 30n).toString() }, maxValuePerDay: { "*": (10n ** 30n).toString() }, maxTxPerDay: 1000,
  tokenBudgets: { "*:*": { perDay: "unlimited" } }, allowAdmin: true, ...over,
});
/** A transaction straight from the agent's key to A's Key Manager: no skill code at all. */
const raw = (from: Signer, km: Address, profilePayload: Hex) => h.sendFrom(from.address, km, encodeFunctionData({ abi: KM_ABI, functionName: "execute", args: [profilePayload] }));
const asProfile = (to: Address, data: Hex, value = 0n) => encodeFunctionData({ abi: UP_ABI, functionName: "execute", args: [0n, to, value, data] });
const lsp7Transfer = (from: Address, to: Address, amount: bigint) => encodeFunctionData({ abi: LSP7, functionName: "transfer", args: [from, to, amount, true, "0x"] });
const balanceOf = async (a: Address) => BigInt(await h.request<Hex>("eth_call", [{ to: token, data: encodeFunctionData({ abi: LSP7, functionName: "balanceOf", args: [a] }) }, "latest"]));

beforeAll(async () => {
  h = await getHarness();
  human = hardhatSigner(11);
  agent = hardhatSigner(12);
  social = hardhatSigner(13);
  hctx = testContext(h.newHome(), human, { approval: "the human acts on their own profile" });
  actx = testContext(h.newHome(), agent, { yes: true });
  const mh = await deployProfileFor(hctx, human, h.chainId);
  const ma = await deployProfileFor(testContext(actx.home, agent, { approval: "deploy" }), agent, h.chainId);
  H = { profile: mh.profile, keyManager: mh.keyManager };
  A = { profile: ma.profile, keyManager: ma.keyManager };
  await hctx.saveConfig({ ...(await hctx.config()), defaultProfile: H.profile });
  await actx.saveConfig({ ...(await actx.config()), defaultProfile: A.profile });
  token = await deploy(h, "LSP7Mintable", ["string", "string", "address", "uint256", "bool"], ["Budget Token", "BT", h.accounts[0], 0n, false]);
  await h.sendFrom(h.accounts[0], token, encodeFunctionData({ abi: bundledAbi("LSP7Mintable"), functionName: "mint", args: [H.profile, 10_000n, true, "0x"] }));
  shop = h.accounts[14];
  // H (the human, through their own profile) gives A an allowance of Y
  await run(hctx, "token approve", { asset: token, operator: A.profile, amount: String(Y), raw: true, via: "km" });
  expect(BigInt(await h.request<Hex>("eth_call", [{ to: token, data: encodeFunctionData({ abi: LSP7, functionName: "authorizedAmountFor", args: [A.profile, H.profile] }) }, "latest"]))).toBe(Y);
  await h.fund(A.profile, X);
}, 180_000);

describe("Budget: the chain is the wall (plan 5.2)", () => {
  it("A spends up to the allowance Y from H as operator; Y+1 reverts on chain with the local policy wide open", async () => {
    const home = actx.home;
    await savePolicy(home, wideOpen());
    const spend = (amount: bigint) => run(actx, "exec send", { to: token, data: lsp7Transfer(H.profile, shop, amount), via: "km" });
    const ok = await spend(Y - 1n);
    expect(ok.data.outcome?.status ?? ok.data.status).toBe("success");
    // 1 unit of allowance is left: 2 is above it. The skill allows it (wide open) — the chain refuses it.
    const refused = await spend(2n).catch((e) => e);
    expect(refused.code).toMatch(/SIMULATION_REVERTED|TX_FAILED|REVERT/);
    // and straight from the agent's key, without the skill: the transaction reverts on chain
    await expect(raw(agent, A.keyManager, asProfile(token, lsp7Transfer(H.profile, shop, 2n)))).rejects.toThrow(/reverted/);
    // the last unit of the allowance still works: exactly Y in total
    await spend(1n);
    expect(await balanceOf(shop)).toBe(Y);
    await expect(raw(agent, A.keyManager, asProfile(token, lsp7Transfer(H.profile, shop, 1n)))).rejects.toThrow(/reverted/);
  });

  it("A holds X native: a send of X+1 fails on chain, also without the skill", async () => {
    await savePolicy(actx.home, wideOpen());
    const bal = BigInt(await h.request<Hex>("eth_getBalance", [A.profile, "latest"]));
    const refused = await run(actx, "exec send", { to: shop, value: String(bal + 1n), via: "km" }).catch((e) => e);
    expect(refused).toBeInstanceOf(Error);
    expect(refused.code).not.toBe("POLICY_DENIED"); // the skill let it through (wide open): the chain refused it
    await expect(raw(agent, A.keyManager, asProfile(shop, "0x", bal + 1n))).rejects.toThrow(/reverted/);
    expect(BigInt(await h.request<Hex>("eth_getBalance", [A.profile, "latest"]))).toBe(bal);
  });

  it("a key with the Social level's on-chain preset on H cannot move H's tokens (AllowedCalls), even without local checks", async () => {
    const rec = (await run(hctx, "permissions recommend", { controller: social.address, level: "social" })).data;
    expect(rec.preset).toBe("level social");
    expect(rec.permissions.names).not.toContain("TRANSFERVALUE");
    expect(rec.permissions.names).not.toContain("SUPER_CALL");
    await run(hctx, "controller add", { profile: H.profile, address: social.address, bits: rec.permissions.hex, "allowed-calls": rec.allowedCalls.entries, "allowed-keys": rec.allowedDataKeys.keys, via: "km" });
    await h.fund(social.address, parseEther("1"));
    const before = await balanceOf(H.profile);
    await expect(raw(social, H.keyManager, asProfile(token, lsp7Transfer(H.profile, shop, 1n)))).rejects.toThrow(/reverted/);
    await expect(raw(social, H.keyManager, asProfile(shop, "0x", 1n))).rejects.toThrow(/reverted/);
    expect(await balanceOf(H.profile)).toBe(before);
  });

  it("autonomy show for A: the balance, the allowance left and the Budget worst case", async () => {
    const home = actx.home;
    await savePolicy(home, { ...INITIAL_POLICY, level: "budget", maxValuePerTx: { "*": "1000" }, maxValuePerDay: { "*": "1000" }, tokenBudgets: { [`*:${token.toLowerCase()}`]: { perDay: "100" } }, budget: { sourceProfile: H.profile } });
    const r = await run(actx, "autonomy show", {});
    const bal = BigInt(await h.request<Hex>("eth_getBalance", [A.profile, "latest"]));
    expect(r.data).toMatchObject({ level: "budget", worstCase: "The money in the agent's profile plus any unused allowance." });
    expect(r.data.chain).toMatchObject({ chainId: h.chainId, profile: A.profile, nativeBalance: bal.toString() });
    expect(r.data.chain.tokens).toEqual([{ token, balance: "0", allowanceFrom: H.profile, allowanceLeft: "0" }]);
    expect(r.data.chain.agentKey.permissions).toContain("ADDCONTROLLER");
    expect(r.text).toMatch(/Worst case: The money in the agent's profile plus any unused allowance/);
    // with a fresh allowance the report shows it
    await run(hctx, "token approve", { asset: token, operator: A.profile, amount: "7", raw: true, via: "km" });
    expect((await run(actx, "autonomy show", {})).data.chain.tokens[0].allowanceLeft).toBe("7");
    // a level that does not match the key: Social on a key that controls the profile (agent-owner)
    await savePolicy(home, { ...INITIAL_POLICY, level: "social", targets: [A.profile], selectors: ["0x4dbf27cc"] });
    const flags = (await run(actx, "autonomy show", {})).data.flags.join("\n");
    expect(flags).toMatch(/level Social but the agent's key has token-wide CALL or SUPER_CALL/);
    expect(flags).toMatch(/level Social but the agent's key can change controllers/);
  });

  it("the Budget preset's daily token budget is enforced by the skill; a code lets one transfer through and it counts", async () => {
    const home = actx.home;
    await savePolicy(home, { ...INITIAL_POLICY, level: "budget", tokenBudgets: { [`*:${token.toLowerCase()}`]: { perDay: "5" } }, budget: { sourceProfile: H.profile } });
    await run(actx, "exec send", { to: token, data: lsp7Transfer(H.profile, shop, 4n), via: "km" });
    const e = await run(actx, "exec send", { to: token, data: lsp7Transfer(H.profile, shop, 2n), via: "km" }).catch((x) => x);
    expect(e.code).toBe("POLICY_DENIED");
    expect(e.message).toMatch(/daily budget \(5\)/);
    const approved = testContext(home, agent, { approval: "the human approves this one transfer" });
    await run(approved, "exec send", { to: token, data: lsp7Transfer(H.profile, shop, 2n), via: "km" });
    const today = new Date().toISOString().slice(0, 10);
    const spend = JSON.parse(readFileSync(join(home, "cache", `spend-${today}.json`), "utf8"));
    expect(spend.tokens[`${h.chainId}:${token.toLowerCase()}`]).toBe("6");
  });

  it("a send that fails before anything reached the network gives the day's counts back", async () => {
    const home = actx.home;
    await savePolicy(home, wideOpen());
    const today = new Date().toISOString().slice(0, 10);
    const file = join(home, "cache", `spend-${today}.json`);
    const count = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).count : 0);
    const before = count();
    const offline: Signer = { ...agent, signTransaction: async () => { throw new Error("the key store is locked"); } };
    const e = await run(testContext(home, offline, { yes: true }), "exec send", { to: shop, value: "1", via: "km" }).catch((x) => x);
    expect(String(e.message)).toMatch(/locked/);
    expect(count()).toBe(before);
    await run(actx, "exec send", { to: shop, value: "1", via: "km" });
    expect(count()).toBe(before + 1);
  });
});

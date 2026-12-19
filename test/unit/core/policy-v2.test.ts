// Policy v2 (plan WP2, section 4.1): the 1.x conversion, the fail-closed cases, and the checks behind the
// policy-eval seam (token budgets, nested calls, native value per day per chain, counters, relay window).
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFunctionData, parseAbi, toFunctionSelector, type Address, type Hex } from "viem";
import { DEFAULT_POLICY, INITIAL_POLICY, loadPolicy, perChain, budgetFor, type DelegationPolicy } from "../../../src/core/policy.ts";
import { LOOK_CEILINGS, policyFromFile } from "../../../src/verbs/autonomy-run.ts";
import { evaluatePolicy, expandCalls, recordAction, MAX_NESTING } from "../../../src/core/policy-eval.ts";
import type { ConsentRequest } from "../../../src/core/types.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "up-policy2-"));
const TOKEN = "0x00000000000000000000000000000000000000a7" as Address;
const NFT = "0x00000000000000000000000000000000000000a8" as Address;
const VAULT = "0x00000000000000000000000000000000000000b1" as Address;
const KM = "0x00000000000000000000000000000000000000c1" as Address;
const TO = "0x00000000000000000000000000000000000000d1" as Address;
const PROFILE = "0x00000000000000000000000000000000000000e1" as Address;
const abi = parseAbi([
  "function transfer(address,address,uint256,bool,bytes)",
  "function transfer(address,address,bytes32,bool,bytes)",
  "function transferBatch(address[],address[],bytes32[],bool[],bytes[])",
  "function authorizeOperator(address,uint256,bytes)",
  "function execute(uint256,address,uint256,bytes)",
  "function executeBatch(uint256[],address[],uint256[],bytes[])",
  "function execute(bytes)",
  "function setData(bytes32,bytes)",
]);
const lsp7Transfer = (amount: bigint) => encodeFunctionData({ abi, functionName: "transfer", args: [PROFILE, TO, amount, true, "0x"] });
const execute = (to: Address, data: Hex, value = 0n) => encodeFunctionData({ abi, functionName: "execute", args: [0n, to, value, data] });
const ctxFor = (home: string): any => ({ home, rpc: { request: async () => { throw new Error("no RPC in this test"); } } });
const req = (calls: { to: Address; value?: bigint; data: Hex }[], over: Partial<ConsentRequest> = {}): ConsentRequest => ({
  verb: "exec send", risk: "write", chainId: 42, profile: PROFILE, summary: {}, calls: calls.map((c) => ({ to: c.to, value: c.value ?? 0n, data: c.data, operation: 0 })), ...over,
});
const v2 = (over: Partial<DelegationPolicy>): DelegationPolicy => ({ ...INITIAL_POLICY, level: "custom", ...over });

afterEach(() => vi.useRealTimers());

describe("policy v2: the 1.x conversion (plan 4.1)", () => {
  it("maxValuePerDay = maxValuePerTx × maxTxPerDay per key, \"*\" included; zero cases; a chain without its own key uses the \"*\" product", () => {
    const p = policyFromFile({ ...DEFAULT_POLICY, maxValuePerTx: { "*": "1000", "42": "7" }, maxTxPerDay: 3 });
    expect(p).toMatchObject({ version: 2, level: "custom", maxValuePerTx: { "*": "1000", "42": "7" }, maxValuePerDay: { "*": "3000", "42": "21" }, maxTxPerDay: 3 });
    expect(perChain(p.maxValuePerDay, 42)).toBe(21n);
    expect(perChain(p.maxValuePerDay, 4201)).toBe(3000n);
    expect(policyFromFile({ ...DEFAULT_POLICY, maxValuePerTx: { "*": "1000" }, maxTxPerDay: 0 }).maxValuePerDay).toEqual({ "*": "0" });
    expect(policyFromFile({ ...DEFAULT_POLICY, maxValuePerTx: { "*": "0" }, maxTxPerDay: 50 }).maxValuePerDay).toEqual({ "*": "0" });
    // BigInt, no float rounding
    expect(policyFromFile({ ...DEFAULT_POLICY, maxValuePerTx: { "*": "123456789012345678901234567" }, maxTxPerDay: 50 }).maxValuePerDay["*"]).toBe("6172839450617283945061728350");
  });

  it("chains, targets, selectors, maxValuePerTx, maxTxPerDay, allowAdmin and the x402 limits are copied; signing \"*\", relay 3600 s, no budget", () => {
    const v1 = { version: 1, chains: [42], targets: [TO], selectors: ["0x12345678"], maxValuePerTx: { "*": "5" }, maxTxPerDay: 9, allowAdmin: true, x402MonthlyUSDC: "10", x402MaxPerPaymentUSDC: "1.5", allowTokenMoves: false, tokenTargets: ["*"] };
    const p = policyFromFile(v1);
    expect(p).toEqual({ version: 2, level: "custom", chains: [42], targets: [TO], selectors: ["0x12345678"], maxValuePerTx: { "*": "5" }, maxValuePerDay: { "*": "45" }, maxTxPerDay: 9, tokenBudgets: {}, signing: { siweDomains: ["*"] }, maxRelayValiditySeconds: 3600, allowAdmin: true, x402MonthlyUSDC: "10", x402MaxPerPaymentUSDC: "1.5" });
    expect(p.budget).toBeUndefined();
  });

  it("allowTokenMoves: true → \"unlimited\" budgets for tokenTargets (\"*:*\" for [\"*\"]); false → no budget", () => {
    expect(policyFromFile({ ...DEFAULT_POLICY, allowTokenMoves: true, tokenTargets: ["*"] }).tokenBudgets).toEqual({ "*:*": { perDay: "unlimited" } });
    expect(policyFromFile({ ...DEFAULT_POLICY, allowTokenMoves: true, tokenTargets: [TOKEN, "0x00000000000000000000000000000000000000AB"] }).tokenBudgets).toEqual({ [`*:${TOKEN}`]: { perDay: "unlimited" }, "*:0x00000000000000000000000000000000000000ab": { perDay: "unlimited" } });
    expect(policyFromFile({ ...DEFAULT_POLICY, allowTokenMoves: false, tokenTargets: [TOKEN] }).tokenBudgets).toEqual({});
  });

  it("no file → the converted 1.x default; damaged, unknown version or a malformed v2 → the Look ceilings; a valid v2 as written", async () => {
    const home = tmp();
    expect(await loadPolicy(home)).toEqual(policyFromFile(DEFAULT_POLICY));
    expect((await loadPolicy(home)).level).toBe("custom");
    writeFileSync(join(home, "policy.json"), "{ not json");
    expect(await loadPolicy(home)).toEqual(LOOK_CEILINGS);
    for (const raw of [{ version: 3 }, [], "x", null, { version: 2, level: "boss" }, { version: 2, maxValuePerDay: { "*": "-1" } }, { version: 2, tokenBudgets: { "*:*": { perDay: "1e3" } } }, { ...DEFAULT_POLICY, maxValuePerTx: { "*": "lots" } }]) {
      writeFileSync(join(home, "policy.json"), JSON.stringify(raw));
      expect(await loadPolicy(home), JSON.stringify(raw)).toEqual(LOOK_CEILINGS);
    }
    expect(LOOK_CEILINGS.maxTxPerDay).toBe(0);
    const written = v2({ level: "budget", maxValuePerDay: { "*": "100" }, tokenBudgets: { [`42:${TOKEN}`]: { perDay: "10", perTx: "5" } } });
    writeFileSync(join(home, "policy.json"), JSON.stringify(written));
    expect(await loadPolicy(home)).toEqual(written);
    // missing v2 fields take the Own-account base (money limits 0)
    writeFileSync(join(home, "policy.json"), JSON.stringify({ version: 2, level: "own-account" }));
    expect(await loadPolicy(home)).toEqual(INITIAL_POLICY);
  });

  it("budgetFor: chain and token first, then *:token, chain:*, *:* (case-insensitive)", () => {
    const p = v2({ tokenBudgets: { "*:*": { perDay: "1" }, "42:*": { perDay: "2" }, [`*:${TOKEN.toUpperCase().replace("0X", "0x")}`]: { perDay: "3" }, [`42:${TOKEN}`]: { perDay: "4" } } });
    expect(budgetFor(p, 42, TOKEN)?.perDay).toBe("4");
    expect(budgetFor(p, 1, TOKEN)?.perDay).toBe("3");
    expect(budgetFor(p, 42, NFT)?.perDay).toBe("2");
    expect(budgetFor(p, 1, NFT)?.perDay).toBe("1");
    expect(budgetFor(v2({}), 1, NFT)).toBeUndefined();
  });
});

describe("policy v2: token budgets, nested calls, per-day amounts (policy-eval)", () => {
  it("a 1.x \"unlimited\" token passes any call; a token without a budget needs a code; numeric budgets count per transaction and per day", async () => {
    const home = tmp();
    const ctx = ctxFor(home);
    expect(await evaluatePolicy(ctx, policyFromFile({ ...DEFAULT_POLICY, allowTokenMoves: true, tokenTargets: [TOKEN] }), req([{ to: TOKEN, data: lsp7Transfer(10n ** 30n) }]))).toBeUndefined();
    const batchCalls = encodeFunctionData({ abi: parseAbi(["function batchCalls(bytes[])"]), args: [[lsp7Transfer(10n ** 30n), toFunctionSelector("function mint(address,uint256,bool,bytes)") as Hex]] });
    expect(await evaluatePolicy(ctx, policyFromFile({ ...DEFAULT_POLICY, allowTokenMoves: true, tokenTargets: [TOKEN] }), req([{ to: TOKEN, data: batchCalls }]))).toBeUndefined();
    // a batchCalls whose payloads cannot be decoded fails closed
    expect(await evaluatePolicy(ctx, policyFromFile({ ...DEFAULT_POLICY, allowTokenMoves: true, tokenTargets: [TOKEN] }), req([{ to: TOKEN, data: toFunctionSelector("function batchCalls(bytes[])") as Hex }]))).toMatch(/could not be decoded/);
    expect(await evaluatePolicy(ctx, policyFromFile(DEFAULT_POLICY), req([{ to: TOKEN, data: lsp7Transfer(1n) }]))).toMatch(/no budget/);
    const p = v2({ tokenBudgets: { [`*:${TOKEN}`]: { perTx: "6", perDay: "10" } } });
    expect(await evaluatePolicy(ctx, p, req([{ to: TOKEN, data: lsp7Transfer(7n) }]))).toMatch(/per-transaction budget/);
    const first = req([{ to: TOKEN, data: lsp7Transfer(6n) }]);
    expect(await evaluatePolicy(ctx, p, first)).toBeUndefined();
    const release = await recordAction(ctx, p, first, "policy");
    expect(await evaluatePolicy(ctx, p, req([{ to: TOKEN, data: lsp7Transfer(5n) }]))).toMatch(/daily budget \(10\)/);
    expect(await evaluatePolicy(ctx, p, req([{ to: TOKEN, data: lsp7Transfer(4n) }]))).toBeUndefined();
    // two transfers in one batch count together
    expect(await evaluatePolicy(ctx, p, req([{ to: TOKEN, data: lsp7Transfer(3n) }, { to: TOKEN, data: lsp7Transfer(3n) }]))).toMatch(/daily budget/);
    // a send that failed before broadcast gives its amount back
    await release!();
    expect(await evaluatePolicy(ctx, p, req([{ to: TOKEN, data: lsp7Transfer(6n) }]))).toBeUndefined();
  });

  it("an unlimited approval needs a code unless the token's budget is \"unlimited\"; a full grant counts its amount", async () => {
    const ctx = ctxFor(tmp());
    const grant = (n: bigint) => encodeFunctionData({ abi, functionName: "authorizeOperator", args: [TO, n, "0x"] });
    expect(await evaluatePolicy(ctx, v2({ tokenBudgets: { "*:*": { perDay: "1000000" } } }), req([{ to: TOKEN, data: grant(2n ** 256n - 1n) }]))).toMatch(/unlimited approval/);
    expect(await evaluatePolicy(ctx, v2({ tokenBudgets: { "*:*": { perDay: "1000000" } } }), req([{ to: TOKEN, data: grant(2000000n) }]))).toMatch(/daily budget/);
    expect(await evaluatePolicy(ctx, v2({ tokenBudgets: { "*:*": { perDay: "unlimited" } } }), req([{ to: TOKEN, data: grant(2n ** 256n - 1n) }]))).toBeUndefined();
  });

  it("NFTs count items (an LSP8 batch of three against a budget of two)", async () => {
    const ctx = ctxFor(tmp());
    const ids = [1n, 2n, 3n].map((i) => ("0x" + i.toString(16).padStart(64, "0")) as Hex);
    const batch = encodeFunctionData({ abi, functionName: "transferBatch", args: [ids.map(() => PROFILE), ids.map(() => TO), ids, ids.map(() => true), ids.map(() => "0x" as Hex)] });
    expect(await evaluatePolicy(ctx, v2({ tokenBudgets: { [`*:${NFT}`]: { perDay: "2" } } }), req([{ to: NFT, data: batch }]))).toMatch(/to 3, above its daily budget \(2\)/);
    expect(await evaluatePolicy(ctx, v2({ tokenBudgets: { [`*:${NFT}`]: { perDay: "3" } } }), req([{ to: NFT, data: batch }]))).toBeUndefined();
  });

  it("a token transfer nested in execute (a vault, a Key Manager payload) is caught; too deep or undecodable nesting fails closed", async () => {
    const ctx = ctxFor(tmp());
    const p = v2({});
    const inVault = execute(VAULT, execute(TOKEN, lsp7Transfer(100n)));
    expect(expandCalls(req([{ to: VAULT, data: execute(TOKEN, lsp7Transfer(100n)) }]).calls!).calls.map((c) => c.to.toLowerCase())).toEqual([VAULT, TOKEN]);
    expect(await evaluatePolicy(ctx, p, req([{ to: VAULT, data: execute(TOKEN, lsp7Transfer(100n)) }]))).toMatch(new RegExp(`token ${TOKEN}.*no budget`, "i"));
    expect(await evaluatePolicy(ctx, p, req([{ to: PROFILE, data: inVault }]))).toMatch(/no budget/);
    expect(await evaluatePolicy(ctx, v2({ tokenBudgets: { [`*:${TOKEN}`]: { perDay: "100" } } }), req([{ to: VAULT, data: execute(TOKEN, lsp7Transfer(100n)) }]))).toBeUndefined();
    const batch = encodeFunctionData({ abi, functionName: "executeBatch", args: [[0n, 0n], [TO, TOKEN], [0n, 0n], ["0x", lsp7Transfer(1n)]] });
    expect(await evaluatePolicy(ctx, p, req([{ to: VAULT, data: batch }]))).toMatch(/no budget/);
    const km = encodeFunctionData({ abi, functionName: "execute", args: [execute(TOKEN, lsp7Transfer(1n))] });
    expect(await evaluatePolicy(ctx, p, req([{ to: KM, data: km }]))).toMatch(/no budget/);
    const kmSetData = encodeFunctionData({ abi, functionName: "execute", args: [encodeFunctionData({ abi, functionName: "setData", args: [("0x" + "11".repeat(32)) as Hex, "0x01"] })] });
    expect(await evaluatePolicy(ctx, p, req([{ to: KM, data: kmSetData }]))).toMatch(/Key Manager call/);
    let deep: Hex = execute(TO, "0x");
    for (let i = 0; i < MAX_NESTING; i++) deep = execute(VAULT, deep);
    expect(await evaluatePolicy(ctx, p, req([{ to: VAULT, data: deep }]))).toMatch(/nested more than 3 levels/);
    expect(await evaluatePolicy(ctx, p, req([{ to: VAULT, data: (toFunctionSelector("function execute(uint256,address,uint256,bytes)") + "00") as Hex }]))).toMatch(/could not be decoded/);
    // nested targets and value are checked against the lists and the per-transaction cap
    expect(await evaluatePolicy(ctx, v2({ targets: [VAULT] }), req([{ to: VAULT, data: execute(TO, "0x") }]))).toMatch(new RegExp(`target ${TO} is not in policy.targets`, "i"));
    expect(await evaluatePolicy(ctx, v2({ maxValuePerTx: { "*": "5" }, maxValuePerDay: { "*": "100" } }), req([{ to: VAULT, data: execute(TO, "0x", 6n) }]))).toMatch(/exceeds policy.maxValuePerTx/);
  });

  it("native value per UTC day per chain (\"*\" fallback), counted across UTC midnight, approved actions included", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-19T23:59:00Z"));
    const home = tmp();
    const ctx = ctxFor(home);
    const p = v2({ maxValuePerTx: { "*": "1000" }, maxValuePerDay: { "*": "100", "42": "50" } });
    const send = (chainId: number, value: bigint) => req([{ to: TO, value, data: "0x" }], { chainId });
    const a = send(42, 40n);
    expect(await evaluatePolicy(ctx, p, a)).toBeUndefined();
    await recordAction(ctx, p, a, "policy");
    expect(await evaluatePolicy(ctx, p, send(42, 20n))).toMatch(/above policy.maxValuePerDay \(50 wei\)/);
    expect(await evaluatePolicy(ctx, p, send(1, 90n))).toBeUndefined(); // another chain has its own total
    // an approved action above the limit counts too (Q5)
    const big = send(1, 500n);
    expect(await evaluatePolicy(ctx, p, big)).toMatch(/maxValuePerDay/);
    await recordAction(ctx, p, big, "code");
    expect(JSON.parse(readFileSync(join(home, "cache", "spend-2026-12-19.json"), "utf8"))).toMatchObject({ day: "2026-12-19", count: 2, native: { "42": "40", "1": "500" } });
    expect(await evaluatePolicy(ctx, p, send(1, 1n))).toMatch(/maxValuePerDay/);
    vi.setSystemTime(new Date("2026-12-20T00:00:30Z"));
    expect(await evaluatePolicy(ctx, p, send(42, 50n))).toBeUndefined();
    expect(await evaluatePolicy(ctx, p, send(1, 100n))).toBeUndefined();
  });

  it("the action count is seeded from the 1.x daily-counter.json of the same UTC day, not of another day", async () => {
    const home = tmp();
    mkdirSync(join(home, "cache"), { recursive: true });
    const today = new Date().toISOString().slice(0, 10);
    const p = v2({ maxTxPerDay: 7 });
    writeFileSync(join(home, "cache", "daily-counter.json"), JSON.stringify({ day: today, count: 7 }));
    expect(await evaluatePolicy(ctxFor(home), p, req([{ to: TO, data: "0x" }]))).toMatch(/daily limit of 7/);
    writeFileSync(join(home, "cache", "daily-counter.json"), JSON.stringify({ day: "2020-01-01", count: 7 }));
    expect(await evaluatePolicy(ctxFor(home), p, req([{ to: TO, data: "0x" }]))).toBeUndefined();
    writeFileSync(join(home, "cache", "daily-counter.json"), JSON.stringify({ day: today, count: 3 }));
    await recordAction(ctxFor(home), p, req([{ to: TO, data: "0x" }]), "policy");
    expect(JSON.parse(readFileSync(join(home, "cache", `spend-${today}.json`), "utf8")).count).toBe(4);
    // once the day's file exists the 1.x file is no longer read
    writeFileSync(join(home, "cache", "daily-counter.json"), JSON.stringify({ day: today, count: 6 }));
    await recordAction(ctxFor(home), p, req([{ to: TO, data: "0x" }]), "policy");
    expect(JSON.parse(readFileSync(join(home, "cache", `spend-${today}.json`), "utf8")).count).toBe(5);
    expect(existsSync(join(home, "cache", "daily-counter.json"))).toBe(true); // never written or deleted
  });

  it("relay window above maxRelayValiditySeconds or unlimited needs a code", async () => {
    const ctx = ctxFor(tmp());
    const p = v2({});
    expect(await evaluatePolicy(ctx, p, req([{ to: TO, data: "0x" }], { relayValidity: 3600n }))).toBeUndefined();
    expect(await evaluatePolicy(ctx, p, req([{ to: TO, data: "0x" }], { relayValidity: 3601n }))).toMatch(/longer than policy.maxRelayValiditySeconds \(3600 s\)/);
    expect(await evaluatePolicy(ctx, p, req([{ to: TO, data: "0x" }], { relayValidity: "unlimited" }))).toMatch(/without end/);
    expect(await evaluatePolicy(ctx, v2({ maxRelayValiditySeconds: 7200 }), req([{ to: TO, data: "0x" }], { relayValidity: 3601n }))).toBeUndefined();
  });
});

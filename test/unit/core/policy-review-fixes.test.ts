// Session B review fixes (REVIEW-B.md HIGH-1..4, MEDIUM-1..4, LOW-1/2) as table tests. The on-chain part of MEDIUM-4
// (the key's permission bits and AllowedCalls in autonomy show) has no test of its own here.
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFunctionData, parseAbi, toFunctionSelector, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import "../../../src/verbs/index.ts";
import { coerceArgs, getVerb } from "../../../src/core/verbs.ts";
import { testContext } from "../../support/context.ts";
import { DEFAULT_POLICY, INITIAL_POLICY, savePolicy, type DelegationPolicy } from "../../../src/core/policy.ts";
import { evaluatePolicy, expandCalls, recordAction } from "../../../src/core/policy-eval.ts";
import { delegated } from "../../../src/core/token-guard.ts";
import { LOOK_CEILINGS, isPolicyV2, levelPreset, looseningReasons, policyFromFile, presetPolicy, unknownFields } from "../../../src/verbs/autonomy-run.ts";
import { signMessageRule } from "../../../src/lsp/sign-run.ts";
import { levelLink } from "../../../src/lsp/authorize-run.ts";
import { recommend } from "../../../src/lsp/controllers.ts";
import type { ConsentRequest } from "../../../src/core/types.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "up-review-b-"));
const TOKEN = "0x00000000000000000000000000000000000000a7" as Address;
const OTHER = "0x00000000000000000000000000000000000000a9" as Address;
const VAULT = "0x00000000000000000000000000000000000000b1" as Address;
const TO = "0x00000000000000000000000000000000000000d1" as Address;
const PROFILE = "0x00000000000000000000000000000000000000e1" as Address;
const ME = "0x00000000000000000000000000000000000000c1" as Address;
const abi = parseAbi([
  "function transfer(address,address,uint256,bool,bytes)",
  "function execute(uint256,address,uint256,bytes)",
  "function executeBatch(uint256[],address[],uint256[],bytes[])",
  "function batchCalls(bytes[])",
  "function withdrawTo(address,uint256)",
]);
const lsp7 = (amount: bigint) => encodeFunctionData({ abi, functionName: "transfer", args: [PROFILE, TO, amount, true, "0x"] });
const ctxFor = (home: string): any => ({ home, rpc: { request: async () => { throw new Error("no RPC in this test"); } } });
const req = (calls: { to: Address; value?: bigint; data: Hex }[], over: Partial<ConsentRequest> = {}): ConsentRequest => ({
  verb: "exec send", risk: "write", chainId: 42, profile: PROFILE, summary: {}, calls: calls.map((c) => ({ to: c.to, value: c.value ?? 0n, data: c.data, operation: 0 })), ...over,
});
const v2 = (over: Partial<DelegationPolicy> = {}): DelegationPolicy => ({ ...INITIAL_POLICY, level: "custom", ...over });

describe("HIGH-1: the loosening rule compares effective token budgets for every chain × token pair", () => {
  const T = TOKEN.toLowerCase();
  const cases: [string, DelegationPolicy["tokenBudgets"], DelegationPolicy["tokenBudgets"], RegExp | null][] = [
    ["removing *:token exposes a larger chain:*", { [`*:${T}`]: { perDay: "10" }, "42:*": { perDay: "unlimited" } }, { "42:*": { perDay: "unlimited" } }, /42:0x.*a7.*unlimited/],
    ["adding *:token over a smaller chain:* (with a larger *:*)", { "42:*": { perDay: "10" }, "*:*": { perDay: "1000" } }, { "42:*": { perDay: "10" }, "*:*": { perDay: "1000" }, [`*:${T}`]: { perDay: "500" } }, /42:0x.*a7.*rises from 10 to 500/],
    ["removing chain:token exposes a larger *:token", { [`42:${T}`]: { perDay: "1" }, [`*:${T}`]: { perDay: "9" } }, { [`*:${T}`]: { perDay: "9" } }, /42:0x.*a7.*rises from 1 to 9/],
    ["removing chain:* exposes a larger *:*", { "42:*": { perDay: "1" }, "*:*": { perDay: "9" } }, { "*:*": { perDay: "9" } }, /42:\*.*rises from 1 to 9/],
    ["a per-transaction amount removed through another key", { [`*:${T}`]: { perDay: "unlimited", perTx: "5" }, "*:*": { perDay: "unlimited" } }, { "*:*": { perDay: "unlimited" } }, /per-transaction/],
    ["only tightening: a smaller 42:token under a larger 42:*", { "42:*": { perDay: "100" } }, { "42:*": { perDay: "100" }, [`42:${T}`]: { perDay: "5" } }, null],
    // a new *:token also covers the chains without a budget so far (they needed a code): loosening
    ["a smaller *:token under a larger 42:* still adds a budget on other chains", { "42:*": { perDay: "100" } }, { "42:*": { perDay: "100" }, [`*:${T}`]: { perDay: "5" } }, /a new token budget for \*:0x.*a7/],
    ["only tightening: removing every budget", { "*:*": { perDay: "unlimited" } }, {}, null],
  ];
  for (const [name, before, after, re] of cases) {
    it(name, () => {
      const r = looseningReasons(v2({ tokenBudgets: before }), v2({ tokenBudgets: after })).join("; ");
      if (re) expect(r).toMatch(re);
      else expect(r).toBe("");
    });
  }

  it("policy set asks for LIMIT when removing *:token exposes a larger chain:*", async () => {
    const home = tmp();
    await savePolicy(home, v2({ tokenBudgets: { [`*:${T}`]: { perDay: "10" }, "42:*": { perDay: "unlimited" } } }));
    const run = getVerb("policy set")!;
    const p = run.run(testContext(home, undefined, { yes: true }), coerceArgs(run, { policy: { tokenBudgets: { "42:*": { perDay: "unlimited" } } } }));
    await expect(p).rejects.toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "LIMIT" } } });
  });
});

describe("HIGH-2: the token per-transaction cap is per transaction; any finite limit makes uncountable calls need a code", () => {
  it("a batch of transfers is summed against perTx (perDay unlimited and numeric)", async () => {
    const ctx = ctxFor(tmp());
    for (const perDay of ["unlimited", "1000"]) {
      const p = v2({ tokenBudgets: { [`*:${TOKEN}`]: { perDay, perTx: "5" } } });
      expect(await evaluatePolicy(ctx, p, req([{ to: TOKEN, data: lsp7(5n) }]))).toBeUndefined();
      expect(await evaluatePolicy(ctx, p, req([{ to: TOKEN, data: lsp7(5n) }, { to: TOKEN, data: lsp7(5n) }]))).toMatch(/10 in this transaction is above its per-transaction budget \(5\)/);
      // nested in a vault's executeBatch
      const nested = encodeFunctionData({ abi, functionName: "executeBatch", args: [[0n, 0n], [TOKEN, TOKEN], [0n, 0n], [lsp7(3n), lsp7(3n)]] });
      expect(await evaluatePolicy(ctx, p, req([{ to: VAULT, data: nested }]))).toMatch(/per-transaction budget/);
    }
  });

  it("delegated() (the 1.x \"unlimited\") ignores a token whose budget has perTx; uncountable calls on it need a code", async () => {
    expect(delegated(v2({ tokenBudgets: { [`*:${TOKEN}`]: { perDay: "unlimited" } } }), 42, TOKEN)).toBe(true);
    expect(delegated(v2({ tokenBudgets: { [`*:${TOKEN}`]: { perDay: "unlimited", perTx: "5" } } }), 42, TOKEN)).toBe(false);
    const ctx = ctxFor(tmp());
    const permit = toFunctionSelector("function permit(address,address,uint256,uint256,uint8,bytes32,bytes32)") as Hex;
    const setAll = toFunctionSelector("function setApprovalForAll(address,bool)") as Hex;
    const unknownFn = toFunctionSelector("function transferAndCall(address,uint256,bytes)") as Hex;
    const wrapper = encodeFunctionData({ abi, functionName: "batchCalls", args: [[lsp7(1n)]] });
    for (const b of [{ perDay: "unlimited", perTx: "5" }, { perDay: "100" }]) {
      const p = v2({ tokenBudgets: { [`*:${TOKEN}`]: b } });
      for (const data of [permit, setAll]) expect(await evaluatePolicy(ctx, p, req([{ to: TOKEN, data }]))).toMatch(/cannot be counted/);
      // an unknown function on a token the human named: a code, without asking the RPC whether it is a token
      expect(await evaluatePolicy(ctx, p, req([{ to: TOKEN, data: unknownFn }]))).toMatch(/cannot be counted/);
      // the token's own batchCalls wrapper
      expect(await evaluatePolicy(ctx, p, req([{ to: TOKEN, data: wrapper }]))).toMatch(/cannot be counted/);
    }
    // the 1.x "unlimited" without perTx: any call passes, as in 1.x
    const open = v2({ tokenBudgets: { [`*:${TOKEN}`]: { perDay: "unlimited" } } });
    for (const data of [permit, setAll, unknownFn, wrapper]) expect(await evaluatePolicy(ctx, open, req([{ to: TOKEN, data }]))).toBeUndefined();
  });
});

describe("HIGH-3: native value of the whole transaction (nested calls and the request's own value)", () => {
  const cap = 100n;
  const p = v2({ maxValuePerTx: { "*": cap.toString() }, maxValuePerDay: { "*": "1000" } });

  it("nested executeBatch values are summed against maxValuePerTx; a pass-through through a vault counts once", async () => {
    const ctx = ctxFor(tmp());
    const two = encodeFunctionData({ abi, functionName: "executeBatch", args: [[0n, 0n], [TO, OTHER], [cap, cap], ["0x", "0x"]] });
    expect(await evaluatePolicy(ctx, p, req([{ to: VAULT, data: two }]))).toMatch(/sends 200 wei in total, above policy.maxValuePerTx \(100 wei\)/);
    // the profile sends 100 into the vault, the vault forwards the same 100: one amount, inside the cap
    const forward = encodeFunctionData({ abi, functionName: "execute", args: [0n, TO, cap, "0x"] });
    expect(await evaluatePolicy(ctx, p, req([{ to: VAULT, value: cap, data: forward }], { value: cap }))).toBeUndefined();
    // two top-level sends inside the cap each, above it together
    expect(await evaluatePolicy(ctx, p, req([{ to: TO, value: 60n, data: "0x" }, { to: OTHER, value: 60n, data: "0x" }], { value: 120n }))).toMatch(/120 wei/);
  });

  it("a request whose own value is moved by a zero-value call (EntryPoint withdrawTo) is counted and capped", async () => {
    const home = tmp();
    const ctx = ctxFor(home);
    const ENTRYPOINT = "0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789" as Address;
    // the 1.x conversion of allowTokenMoves ["*"]: the withdrawTo selector passes the token rules, the native rules still apply
    const open = { ...p, tokenBudgets: { "*:*": { perDay: "unlimited" } } };
    const withdraw = (amount: bigint) => req([{ to: ENTRYPOINT, data: encodeFunctionData({ abi, functionName: "withdrawTo", args: [TO, amount] }) }], { verb: "account 4337 withdraw", target: TO, value: amount });
    expect(await evaluatePolicy(ctx, open, withdraw(cap + 1n))).toMatch(/101 wei/);
    const ok = withdraw(cap);
    expect(await evaluatePolicy(ctx, open, ok)).toBeUndefined();
    await recordAction(ctx, open, ok, "code");
    const spend = JSON.parse((await import("node:fs")).readFileSync(join(home, "cache", `spend-${new Date().toISOString().slice(0, 10)}.json`), "utf8"));
    expect(spend.native["42"]).toBe("100");
  });
});

describe("HIGH-4: sign message --as controller without --chain checks the default chain or needs a code", () => {
  const siwe = (chain: number) => ["app.example wants you to sign in with your Ethereum account:", "0x00000000000000000000000000000000000000C1", "", "Sign in.", "", "URI: https://app.example/login", "Version: 1", `Chain ID: ${chain}`, "Nonce: abcdef123456", "Issued At: 2026-12-19T10:00:00Z"].join("\n");
  const account = privateKeyToAccount(("0x" + "11".repeat(32)) as Hex);
  const signer: any = { address: account.address, signMessage: (m: any) => account.signMessage({ message: m }), signTypedData: (t: any) => account.signTypedData(t) };
  const sign = (home: string, message: string) => {
    const v = getVerb("sign message")!;
    return v.run(testContext(home, signer, { yes: true }), coerceArgs(v, { message, as: "controller" }));
  };

  it("signMessageRule: no signing chain needs a code unless both the domains and policy.chains are \"*\"", async () => {
    const home = tmp();
    await savePolicy(home, v2({ signing: { siweDomains: ["app.example"] } }));
    expect(await signMessageRule(home, siwe(42), undefined)).toMatch(/no signing chain/);
    await savePolicy(home, v2({ chains: [42], signing: { siweDomains: ["*"] } }));
    expect(await signMessageRule(home, siwe(1), undefined)).toMatch(/no signing chain/);
    await savePolicy(home, DEFAULT_POLICY); // converted 1.x: chains ["*"], domains ["*"]
    expect(await signMessageRule(home, siwe(1), undefined)).toBeUndefined();
  });

  it("the default chain is the signing chain: a sign-in for another chain or a chain outside policy.chains needs a code", async () => {
    const home = tmp();
    writeFileSync(join(home, "config.json"), JSON.stringify({ defaultChain: 42 }));
    await savePolicy(home, v2({ chains: [42], signing: { siweDomains: ["app.example"] } }));
    await expect(sign(home, siwe(1))).rejects.toMatchObject({ code: expect.stringMatching(/^(CONSENT_REQUIRED|POLICY_DENIED)$/), details: { approval: expect.anything() } });
    const ok: any = await sign(home, siwe(42));
    expect(ok.data).toMatchObject({ chainId: 42, signature: expect.stringMatching(/^0x/) });
    // policy.chains applies to the default chain
    await savePolicy(home, v2({ chains: [4201], signing: { siweDomains: ["*"] } }));
    await expect(sign(home, siwe(42))).rejects.toMatchObject({ code: expect.stringMatching(/^(CONSENT_REQUIRED|POLICY_DENIED)$/), details: { approval: expect.anything() } });
    // without a default chain a sign-in needs a code (no chain to check)
    const bare = tmp();
    await savePolicy(bare, v2({ signing: { siweDomains: ["app.example"] } }));
    await expect(sign(bare, siwe(42))).rejects.toMatchObject({ code: expect.stringMatching(/^(CONSENT_REQUIRED|POLICY_DENIED)$/), details: { approval: expect.anything() } });
    // converted 1.x folder without a default chain: any EIP-4361 message still passes, as in 1.x
    const old = tmp();
    expect(((await sign(old, siwe(1))).data as any).signature).toMatch(/^0x/);
  });
});

describe("MEDIUM-1: policy parsing fails closed", () => {
  it("allowTokenMoves must be a real boolean; malformed map keys are invalid; perDay/perTx must be strings", () => {
    for (const bad of ["false", "true", 1, 0, null]) expect(policyFromFile({ ...DEFAULT_POLICY, allowTokenMoves: bad, tokenTargets: ["*"] })).toBe(LOOK_CEILINGS);
    expect(policyFromFile({ ...DEFAULT_POLICY, allowTokenMoves: true, tokenTargets: "*" })).toBe(LOOK_CEILINGS);
    // 1.x keys and token targets that never matched anything are left out (as in 1.x they did nothing)
    expect(policyFromFile({ ...DEFAULT_POLICY, allowTokenMoves: true, tokenTargets: ["not-an-address", TOKEN], maxValuePerTx: { "*": "1", lukso: "9" } })).toMatchObject({ tokenBudgets: { [`*:${TOKEN.toLowerCase()}`]: { perDay: "unlimited" } }, maxValuePerTx: { "*": "1" } });
    for (const key of ["invalid", "42", "42:", ":0x00000000000000000000000000000000000000a7", "x:*", "42:0x123", "042:*"]) expect(isPolicyV2(v2({ tokenBudgets: { [key]: { perDay: "1" } } })), key).toBe(false);
    for (const key of ["*:*", "42:*", `*:${TOKEN}`, `42:${TOKEN.toUpperCase().replace("0X", "0x")}`]) expect(isPolicyV2(v2({ tokenBudgets: { [key]: { perDay: "1" } } })), key).toBe(true);
    expect(isPolicyV2(v2({ maxValuePerTx: { lukso: "1" } }))).toBe(false);
    expect(isPolicyV2(v2({ maxValuePerDay: { "": "1" } }))).toBe(false);
    expect(isPolicyV2(v2({ tokenBudgets: { "*:*": { perDay: 10 as any } } }))).toBe(false);
    expect(isPolicyV2(v2({ tokenBudgets: { "*:*": { perDay: "10", perTx: 5 as any } } }))).toBe(false);
    expect(policyFromFile({ ...v2(), tokenBudgets: { invalid: { perDay: "10" } } })).toBe(LOOK_CEILINGS);
  });

  it("policy set with a malformed token budget key is BAD_ARGS, not a crash", async () => {
    const home = tmp();
    await savePolicy(home, v2());
    const v = getVerb("policy set")!;
    await expect(v.run(testContext(home, undefined, { yes: true }), coerceArgs(v, { policy: { tokenBudgets: { invalid: { perDay: "10" } } } }))).rejects.toMatchObject({ code: "BAD_ARGS" });
  });
});

describe("MEDIUM-2: policy set finds unknown nested fields; an invalid 1.x document is BAD_ARGS", () => {
  it("unknownFields", () => {
    expect(unknownFields({ maxTxPerDay: 5, signing: { siweDomains: [], allowAll: true }, budget: { sourceProfile: ME, extra: 1 }, tokenBudgets: { "*:*": { perDay: "1", perWeek: "9" } } }, false)).toEqual(["signing.allowAll", "budget.extra", 'tokenBudgets["*:*"].perWeek']);
    expect(unknownFields({ version: 1, allowTokenMoves: false, signing: { siweDomains: ["x"] } }, true)).toEqual(["signing"]);
    expect(unknownFields({ maxTxPerDay: 5, signing: { siweDomains: [] } }, false)).toEqual([]);
  });

  it("a nested unknown field needs LIMIT; an invalid 1.x document throws BAD_ARGS", async () => {
    const home = tmp();
    await savePolicy(home, v2({ maxTxPerDay: 10 }));
    const v = getVerb("policy set")!;
    const set = (policy: unknown) => v.run(testContext(home, undefined, { yes: true }), coerceArgs(v, { policy }));
    await expect(set({ maxTxPerDay: 5, signing: { siweDomains: [], allowAll: true } })).rejects.toMatchObject({ details: { approval: { kind: "LIMIT" } } });
    await expect(set({ maxTxPerDay: 5 })).rejects.toMatchObject({ details: { approval: { kind: "action" } } });
    await expect(set({ version: 1, maxTxPerDay: -1 })).rejects.toMatchObject({ code: "BAD_ARGS", message: /1.x policy document is not valid/ });
    await expect(set({ allowTokenMoves: "false" })).rejects.toMatchObject({ code: "BAD_ARGS" });
  });
});

describe("MEDIUM-3: authorize-link / recommend --level ask-me never asks for token-wide CALL", () => {
  it("levelLink normalises --for and refuses wildcard --allow-targets with CALL or VALUE", () => {
    for (const f of ["TOKENS", " tokens ", "NFTs"]) expect(() => levelLink({ level: "ask-me", for: [f] }), f).toThrow(/no token-wide CALL/);
    for (const t of [{ address: "*", callTypes: ["CALL"] }, { address: "0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF", callTypes: ["VALUE"] }, { address: "any", callTypes: "call", standard: "0xffffffff" }])
      expect(() => levelLink({ level: "ask-me", "allow-targets": [t] }), JSON.stringify(t)).toThrow(/no token-wide CALL/);
    // a wildcard address with STATICCALL only, or one listed contract, is fine
    expect(levelLink({ level: "ask-me", "allow-targets": [{ address: "*", callTypes: ["STATICCALL"] }] }).allowTargets).toHaveLength(1);
    expect(levelLink({ level: "ask-me", "allow-targets": [{ address: TOKEN, callTypes: ["CALL"] }] }).allowTargets).toHaveLength(1);
  });

  it("permissions recommend --level ask-me refuses a wildcard target; look and social are fixed presets", () => {
    expect(() => levelPreset("ask-me", { allowTargets: [{ address: "*" }] })).toThrow(/no wildcard address/);
    expect(() => levelPreset("ask-me", { allowedCalls: [{ callTypes: ["CALL"], address: "*", standard: "*", selector: "*" } as any] })).toThrow(/no wildcard address/);
    expect(() => levelPreset("social", { allowTargets: [{ address: "*" }] })).toThrow(/fixed preset/);
    expect(() => levelPreset("look", { allowedDataKeys: ["0x1234"] })).toThrow(/fixed preset/);
    expect(levelPreset("ask-me", { allowTargets: [{ address: TOKEN }] }).name).toBe("level ask-me");
  });

  it("LOW-2: the worst case is in the recommend text", () => {
    const rec = recommend(ME, undefined, { level: "ask-me", levelPreset: levelPreset("ask-me", {}) });
    expect(rec.text).toMatch(/Worst case: whatever the ticked contracts allow/);
    expect(recommend(ME, undefined, { preset: "agent-operator" }).text).toMatch(/can move every token and NFT/);
  });
});

describe("MEDIUM-4: autonomy show (offline part)", () => {
  it("the Social baseline is the registry and the active profile: another contract added to policy.targets is flagged", async () => {
    const home = tmp();
    writeFileSync(join(home, "config.json"), JSON.stringify({ defaultProfile: PROFILE }));
    const show = async () => {
      const v = getVerb("autonomy show")!;
      return (await v.run(testContext(home, undefined, { yes: false }), coerceArgs(v, { offline: true }))) as any;
    };
    const social = presetPolicy("social", { profiles: [PROFILE] });
    await savePolicy(home, social);
    expect((await show()).data.flags ?? []).toEqual([]);
    await savePolicy(home, { ...social, targets: [...social.targets, OTHER] });
    expect((await show()).data.flags.join(" ")).toMatch(new RegExp(`wider than the Social preset: targets adds ${OTHER}`, "i"));
  });
});

describe("LOW-1: nested DELEGATECALL and batchCalls wrappers", () => {
  it("a nested DELEGATECALL fails closed; a batchCalls payload is checked as calls of the contract to itself", () => {
    const dc = encodeFunctionData({ abi, functionName: "execute", args: [4n, TO, 0n, "0x"] });
    expect(expandCalls([{ to: VAULT, value: 0n, data: dc }]).reason).toMatch(/DELEGATECALL/);
    const dcBatch = encodeFunctionData({ abi, functionName: "executeBatch", args: [[0n, 4n], [TO, TO], [0n, 0n], ["0x", "0x"]] });
    expect(expandCalls([{ to: VAULT, value: 0n, data: dcBatch }]).reason).toMatch(/DELEGATECALL/);
    // a vault's batchCalls carrying an execute that moves a token: the transfer is found
    const inner = encodeFunctionData({ abi, functionName: "execute", args: [0n, TOKEN, 0n, lsp7(7n)] });
    const batch = encodeFunctionData({ abi, functionName: "batchCalls", args: [[inner]] });
    const r = expandCalls([{ to: VAULT, value: 0n, data: batch }]);
    expect(r.reason).toBeUndefined();
    expect(r.calls.map((c) => c.to.toLowerCase())).toEqual([VAULT, VAULT, TOKEN]);
  });

  it("a token transfer inside a vault's batchCalls needs a budget", async () => {
    const inner = encodeFunctionData({ abi, functionName: "execute", args: [0n, TOKEN, 0n, lsp7(7n)] });
    const batch = encodeFunctionData({ abi, functionName: "batchCalls", args: [[inner]] });
    // the RPC answers "not a token" for the vault
    const ctx: any = { home: tmp(), rpc: { request: async () => "0x" } };
    expect(await evaluatePolicy(ctx, v2(), req([{ to: VAULT, data: batch }]))).toMatch(/a7.*no budget/i);
  });
});

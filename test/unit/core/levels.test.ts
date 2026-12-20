// Plan WP2: level presets, the loosening rule of policy set (LIMIT / action), policy preset (LEVEL), the sign-in
// (EIP-4361) rule of sign message, the level presets of permissions recommend / authorize-link (NEW-1), autonomy show.
import { describe, expect, it } from "vitest";
import { encodeFunctionData, parseAbi } from "viem";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "../../../src/verbs/index.ts";
import { coerceArgs, getVerb } from "../../../src/core/verbs.ts";
import { codeFrom, decideFor, testContext } from "../../support/context.ts";
import { INITIAL_POLICY, loadPolicy, savePolicy, DEFAULT_POLICY, type DelegationPolicy } from "../../../src/core/policy.ts";
import { looseningReasons, presetPolicy, WORST_CASE, policyFromFile, describeLimits, levelPreset, parseTokenBudget } from "../../../src/verbs/autonomy-run.ts";
import { parseSiwe, signMessageRule } from "../../../src/lsp/sign-run.ts";
import { levelLink } from "../../../src/lsp/authorize-run.ts";
import { recommend } from "../../../src/lsp/controllers.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "up-levels-"));
const TOKEN = "0x00000000000000000000000000000000000000a7";
const ME = "0x00000000000000000000000000000000000000c1";
// the CLI/MCP arguments are bound like the real plumbing does, except on testContext's "the human approves" path
// (its retry context carries no arguments, so the code it gets is issued for the request without them)
const run = async (home: string, name: string, raw: Record<string, unknown>, flags: Record<string, unknown> = {}): Promise<any> => {
  const words = typeof flags.approval === "string" && !/^\s*([A-Z]+\s+)?[2-9A-Z]{3}-?[2-9A-Z]{3}\s*$/i.test(flags.approval);
  return getVerb(name)!.run(testContext(home, undefined, { yes: false, ...flags, ...(words ? {} : { args: raw }) }), coerceArgs(getVerb(name)!, raw));
};
const v2 = (over: Partial<DelegationPolicy> = {}): DelegationPolicy => ({ ...INITIAL_POLICY, level: "custom", ...over });

describe("level presets (policy preset)", () => {
  it("each preset writes the expected local ceilings", () => {
    expect(presetPolicy("look")).toMatchObject({ level: "look", maxTxPerDay: 0, tokenBudgets: {}, maxValuePerDay: { "*": "0" } });
    expect(presetPolicy("ask-me")).toMatchObject({ level: "ask-me", maxTxPerDay: 0 });
    const social = presetPolicy("social", { profiles: [ME] });
    expect(social).toMatchObject({ level: "social", maxValuePerTx: { "*": "0" }, maxValuePerDay: { "*": "0" }, tokenBudgets: {} });
    expect(social.targets).toContain(ME);
    expect(social.targets).toHaveLength(2); // the follower registry and the profile
    expect(social.selectors.sort()).toEqual(["0x015a4ead", "0x4dbf27cc", "0x7f23690c", "0x8dd1e47e", "0x97902421", "0xcf8711c8"]);
    expect(presetPolicy("own-account")).toEqual(INITIAL_POLICY);
    expect(presetPolicy("own-account", { nativePerDay: "1 lyx" })).toMatchObject({ maxValuePerDay: { "*": "1000000000000000000" }, maxValuePerTx: { "*": "1000000000000000000" } });
    const budget = presetPolicy("budget", { nativePerDay: "5lyx", nativePerTx: "1lyx", tokens: [`${TOKEN}:100:10`, "42:0x00000000000000000000000000000000000000b8:unlimited"], sourceProfile: ME, targets: [TOKEN] });
    expect(budget).toMatchObject({
      level: "budget", maxValuePerDay: { "*": "5000000000000000000" }, maxValuePerTx: { "*": "1000000000000000000" }, targets: ["0x00000000000000000000000000000000000000A7"],
      tokenBudgets: { [`*:${TOKEN}`]: { perDay: "100", perTx: "10" }, "42:0x00000000000000000000000000000000000000b8": { perDay: "unlimited" } }, budget: { sourceProfile: "0x00000000000000000000000000000000000000C1" },
    });
    expect(() => presetPolicy("look", { nativePerDay: "1" })).toThrow(/no amounts/);
    expect(() => presetPolicy("boss" as any)).toThrow(/unknown level/);
    expect(() => parseTokenBudget("0xnope:1")).toThrow(/expected/);
    for (const l of ["look", "social", "ask-me", "budget", "own-account"] as const) expect(WORST_CASE[l]).toMatch(/\.$/);
  });

  it("policy preset needs the human's LEVEL code (never --yes), writes the preset and never lifts the x402 suspension", async () => {
    const home = tmp();
    await expect(run(home, "policy preset", { level: "look" }, { yes: true })).rejects.toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "LEVEL" } } });
    const reply = await codeFrom(run(home, "policy preset", { level: "look" }));
    expect(reply).toMatch(/^LEVEL /);
    await run(home, "policy preset", { level: "look" }, { approval: reply });
    expect(await loadPolicy(home)).toEqual(presetPolicy("look"));
    // a LEVEL code for look does not pass own-account
    const r2 = await codeFrom(run(home, "policy preset", { level: "look" }));
    await expect(run(home, "policy preset", { level: "own-account" }, { approval: r2 })).rejects.toMatchObject({ code: "APPROVAL_CODE_INVALID" });
    const { mkdirSync, existsSync } = await import("node:fs");
    mkdirSync(join(home, "x402"), { recursive: true });
    writeFileSync(join(home, "x402", "suspended.json"), JSON.stringify({ at: "2026-12-19T00:00:00.000Z", reason: "AGENT_SECRET_IN_PAID_CONTENT" }));
    await run(home, "policy preset", { level: "budget", "native-per-day": "1" }, { approval: "the human approves" });
    expect((await loadPolicy(home)).level).toBe("budget");
    expect(existsSync(join(home, "x402", "suspended.json"))).toBe(true);
  });
});

describe("the loosening rule of policy set (plan WP2, F5)", () => {
  it("each loosening case is found on effective values; only tightening finds nothing", () => {
    const base = v2({ chains: [42], targets: [ME], selectors: ["0x12345678"], maxValuePerTx: { "*": "10", "42": "5" }, maxValuePerDay: { "*": "100" }, maxTxPerDay: 10, tokenBudgets: { [`*:${TOKEN}`]: { perDay: "10", perTx: "5" } }, signing: { siweDomains: ["a.example"] }, maxRelayValiditySeconds: 600, x402MaxPerPaymentUSDC: "1", x402MonthlyUSDC: "10" });
    const cases: [Partial<DelegationPolicy>, RegExp][] = [
      [{ chains: [42, 1] }, /chains adds 1/],
      [{ chains: ["*"] }, /chains adds \*/],
      [{ targets: [ME, TOKEN] }, /targets adds/],
      [{ selectors: ["*"] }, /selectors adds/],
      [{ signing: { siweDomains: ["a.example", "b.example"] } }, /siweDomains adds b.example/],
      [{ maxValuePerTx: { "*": "10", "42": "6" } }, /maxValuePerTx on chain 42 rises/],
      [{ maxValuePerTx: { "*": "10" } }, /maxValuePerTx on chain 42 rises from 5 to 10/], // removing a per-chain key that falls back to a larger "*"
      [{ maxValuePerDay: { "*": "101" } }, /maxValuePerDay/],
      [{ maxTxPerDay: 11 }, /maxTxPerDay rises/],
      [{ maxRelayValiditySeconds: 601 }, /maxRelayValiditySeconds rises/],
      [{ x402MaxPerPaymentUSDC: "1.000001" }, /x402MaxPerPaymentUSDC rises/],
      [{ x402MonthlyUSDC: "11" }, /x402MonthlyUSDC rises/],
      [{ tokenBudgets: { [`*:${TOKEN}`]: { perDay: "10", perTx: "5" }, "*:0x00000000000000000000000000000000000000b8": { perDay: "1" } } }, /a new token budget/],
      [{ tokenBudgets: { [`*:${TOKEN}`]: { perDay: "unlimited" } } }, /becomes "unlimited"/],
      [{ tokenBudgets: { [`*:${TOKEN}`]: { perDay: "11", perTx: "5" } } }, /daily token budget .* rises/],
      [{ tokenBudgets: { [`*:${TOKEN}`]: { perDay: "10" } } }, /per-transaction token budget/],
      [{ tokenBudgets: { [`*:${TOKEN}`]: { perDay: "10", perTx: "5" }, "*:*": { perDay: "1" } } }, /a new token budget for \*:\*/],
      [{ allowAdmin: true }, /allowAdmin/],
      [{ budget: { sourceProfile: ME } }, /budget.sourceProfile/],
    ];
    for (const [over, re] of cases) expect(looseningReasons(base, { ...base, ...over }).join("; "), JSON.stringify(over)).toMatch(re);
    expect(looseningReasons(base, base, ["somethingNew"])).toEqual(["unknown field somethingNew (counts as loosening)"]);
    const tighter = { ...base, chains: [42], maxValuePerTx: { "*": "1" }, maxValuePerDay: { "*": "50" }, maxTxPerDay: 3, tokenBudgets: { [`*:${TOKEN}`]: { perDay: "1", perTx: "1" } }, signing: { siweDomains: [] }, maxRelayValiditySeconds: 60, x402MonthlyUSDC: "0" };
    expect(looseningReasons(base, tighter)).toEqual([]);
  });

  it("policy set: loosening needs LIMIT, tightening an action code; --yes never covers either; the level is refused", async () => {
    const home = tmp();
    await savePolicy(home, v2({ maxTxPerDay: 10 }));
    const loosen = run(home, "policy set", { policy: { maxTxPerDay: 20 } }, { yes: true });
    await expect(loosen).rejects.toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "LIMIT" } } });
    const tighten = run(home, "policy set", { policy: { maxTxPerDay: 5 } }, { yes: true });
    await expect(tighten).rejects.toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "action" } } });
    // a LIMIT reply is not accepted for the tightening (kind word) and an action code not for the loosening
    const actionReply = await codeFrom(run(home, "policy set", { policy: { maxTxPerDay: 5 } }));
    expect(actionReply).not.toMatch(/ /);
    await expect(run(home, "policy set", { policy: { maxTxPerDay: 20 } }, { approval: actionReply })).rejects.toMatchObject({ code: expect.stringMatching(/APPROVAL_CODE_(INVALID|REQUIRED)/) });
    await run(home, "policy set", { policy: { maxTxPerDay: 5 } }, { approval: "the human tightens" });
    expect((await loadPolicy(home)).maxTxPerDay).toBe(5);
    await expect(run(home, "policy set", { policy: { level: "budget" } })).rejects.toMatchObject({ code: "BAD_ARGS", message: /autonomy level/ });
    await expect(run(home, "policy set", { policy: { maxTxPerDay: -1 } }, { approval: "x" })).rejects.toMatchObject({ code: "BAD_ARGS" });
  });

  it("an unknown field counts as loosening; while x402 is suspended every policy set is LIMIT (it lifts the suspension)", async () => {
    const home = tmp();
    await savePolicy(home, v2({ maxTxPerDay: 10 }));
    await expect(run(home, "policy set", { policy: { maxTxPerDay: 5, futureField: true } })).rejects.toMatchObject({ details: { approval: { kind: "LIMIT" } } });
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(home, "x402"), { recursive: true });
    writeFileSync(join(home, "x402", "suspended.json"), JSON.stringify({ at: "2026-12-19T00:00:00.000Z", reason: "AGENT_SECRET_IN_PAID_CONTENT" }));
    await expect(run(home, "policy set", { policy: { maxTxPerDay: 5 } })).rejects.toMatchObject({ details: { approval: { kind: "LIMIT" }, confirmation: { liftsX402Suspension: expect.anything() } } });
  });

  it("a file changed between issue and use makes the code invalid; a 1.x document is converted; an action code leaves policy.json byte-identical", async () => {
    const home = tmp();
    await savePolicy(home, v2({ maxTxPerDay: 10 }));
    const reply = await codeFrom(run(home, "policy set", { policy: { maxTxPerDay: 5 } }));
    // the human's file changes meanwhile (another field): the same command now starts from another file
    await savePolicy(home, v2({ maxTxPerDay: 10, allowAdmin: false, maxRelayValiditySeconds: 1200 }));
    await expect(run(home, "policy set", { policy: { maxTxPerDay: 5 } }, { approval: reply })).rejects.toMatchObject({ code: "APPROVAL_CODE_INVALID" });
    // 1.x document: converted, saved as version 2
    await run(home, "policy set", { policy: { allowTokenMoves: true, tokenTargets: [TOKEN] } }, { approval: "the human" });
    expect(await loadPolicy(home)).toMatchObject({ version: 2, tokenBudgets: { [`*:${TOKEN}`]: { perDay: "unlimited" } } });
    const before = readFileSync(join(home, "policy.json"), "utf8");
    await decideFor(home, { approval: "the human approves one send" }, { verb: "exec send", risk: "write", chainId: 42, summary: {}, calls: [{ to: ME as any, value: 10n ** 18n, data: "0x", operation: 0 }] });
    expect(readFileSync(join(home, "policy.json"), "utf8")).toBe(before);
  });
});

describe("sign message: the sign-in (EIP-4361) rule (SKILL-11)", () => {
  const siwe = (o: { domain?: string; uri?: string; chain?: number; statement?: boolean } = {}) =>
    [`${o.domain ?? "app.example"} wants you to sign in with your Ethereum account:`, "0x00000000000000000000000000000000000000C1", "", ...(o.statement === false ? [] : ["Sign in to the app.", ""]), `URI: ${o.uri ?? "https://app.example/login"}`, "Version: 1", `Chain ID: ${o.chain ?? 42}`, "Nonce: abcdef123456", "Issued At: 2026-12-19T10:00:00Z"].join("\n");

  it("parses well-formed messages only", () => {
    expect(parseSiwe(siwe())).toMatchObject({ domain: "app.example", chainId: 42, uri: "https://app.example/login" });
    expect(parseSiwe(siwe({ statement: false }))).toBeDefined();
    // the EIP-4361 form without a statement: two empty lines before URI (viem, SIWE libraries)
    expect(parseSiwe(siwe({ statement: false }).replace("\n\nURI:", "\n\n\nURI:"))).toMatchObject({ domain: "app.example" });
    expect(parseSiwe(siwe().replace("\n\nURI:", "\n\n\nURI:"))).toBeUndefined(); // a statement then two empty lines is malformed
    expect(parseSiwe(siwe() + "\nResources:\n- https://app.example/a")).toBeDefined();
    expect(parseSiwe("hello")).toBeUndefined();
    expect(parseSiwe(siwe().replace("Version: 1", "Version: 2"))).toBeUndefined();
    expect(parseSiwe(siwe().replace("Nonce: abcdef123456", "Nonce: x"))).toBeUndefined();
    expect(parseSiwe(siwe() + "\nextra line")).toBeUndefined();
  });

  it("a listed domain passes; wrong chain, other URI host, malformed or not EIP-4361 need a code; \"*\" accepts any EIP-4361 message", async () => {
    const home = tmp();
    await savePolicy(home, v2({ signing: { siweDomains: ["app.example"] } }));
    expect(await signMessageRule(home, siwe(), 42)).toBeUndefined();
    expect(await signMessageRule(home, siwe({ chain: 1 }), 42)).toMatch(/chain 1/);
    expect(await signMessageRule(home, siwe({ uri: "https://evil.example/login" }), 42)).toMatch(/URI host/);
    expect(await signMessageRule(home, siwe({ domain: "evil.example", uri: "https://evil.example/" }), 42)).toMatch(/not in policy.signing.siweDomains/);
    expect(await signMessageRule(home, siwe().replace("Version: 1\n", ""), 42)).toMatch(/not a sign-in/);
    expect(await signMessageRule(home, "please sign this", 42)).toMatch(/not a sign-in/);
    expect(await signMessageRule(home, { raw: "0x1234" }, 42)).toMatch(/not a sign-in/);
    // converted 1.x file: "*" — any EIP-4361 message passes without the domain, URI and chain checks; others need a code
    await savePolicy(home, DEFAULT_POLICY);
    expect(await signMessageRule(home, siwe({ domain: "evil.example", chain: 1 }), 42)).toBeUndefined();
    expect(await signMessageRule(home, "please sign this", 42)).toMatch(/not a sign-in/);
    // the brand-new default (Own account) lists no domain
    await savePolicy(home, INITIAL_POLICY);
    expect(await signMessageRule(home, siwe(), 42)).toMatch(/not in policy.signing.siweDomains/);
  });
});

describe("level presets on chain (NEW-1)", () => {
  it("permissions recommend: Ask me by default (no token-wide CALL), Look without SIGN, Social on the registry and LSP3, Budget asks for nothing; agent-operator keeps its worst case", () => {
    const rec = (level?: string, extra: Record<string, unknown> = {}) => recommend(ME as any, undefined, { ...(level ? { level, levelPreset: levelPreset(level, extra as any) } : {}), ...extra });
    const ask = rec("ask-me");
    expect(ask.preset).toBe("level ask-me");
    expect(ask.allowedCalls.entries).toEqual([]);
    expect(ask.permissions.names).not.toContain("SIGN");
    const askT = rec("ask-me", { allowTargets: [{ address: TOKEN, callTypes: ["CALL"] }] });
    expect(askT.allowedCalls.entries.map((c) => c.address.toLowerCase())).toEqual([TOKEN]);
    const look = rec("look");
    expect(look.permissions.names).toEqual(["STATICCALL"]);
    const social = rec("social");
    expect(social.permissions.names).toEqual(expect.arrayContaining(["CALL", "SETDATA"]));
    expect(social.permissions.names).not.toContain("TRANSFERVALUE");
    expect(social.allowedCalls.entries).toHaveLength(4);
    expect(social.allowedDataKeys.keys).toHaveLength(1);
    expect(() => levelPreset("budget", {})).toThrow(/needs no permission on the human's profile/);
    expect(rec("own-account").permissions.names).toContain("ADDCONTROLLER");
    expect(recommend(ME as any, undefined, { preset: "agent-operator" }).notes.join(" ")).toMatch(/can move every token and NFT/);
  });

  it("authorize-link --level: look asks STATICCALL only, social the registry and profile key, ask-me refuses token-wide CALL, budget/own-account nothing", () => {
    const look = levelLink({ level: "look" });
    expect(look.capabilities).toEqual([]);
    expect(look.allowTargets!.every((t: any) => t.callTypes[0] === "STATICCALL")).toBe(true);
    expect(levelLink({ level: "social" }).capabilities).toEqual(["social", "profile"]);
    expect(() => levelLink({ level: "social", for: ["tokens"] })).toThrow(/fixed preset/);
    expect(() => levelLink({ level: "ask-me", for: ["tokens"] })).toThrow(/no token-wide CALL/);
    expect(levelLink({ level: "ask-me", for: ["sign"] }).capabilities).toEqual(["sign"]);
    expect(() => levelLink({ level: "budget" })).toThrow(/needs no permission/);
    expect(() => levelLink({ level: "own-account" })).toThrow(/needs no permission/);
    expect(levelLink({ for: ["tokens"] }).capabilities).toEqual(["tokens"]); // without --level: as before
  });
});

describe("autonomy show (offline)", () => {
  it("names the level, its worst case, what needs a code, today's use, the widest settings and every conversion", async () => {
    const home = tmp();
    await savePolicy(home, { ...DEFAULT_POLICY, allowTokenMoves: true, tokenTargets: ["*"], maxValuePerTx: { "*": "10" } });
    const r = await run(home, "autonomy show", { offline: true });
    expect(r.data).toMatchObject({ level: "custom", today: { actionsLeft: 50 } });
    expect(r.data.converted.join("\n")).toMatch(/maxValuePerDay: .*"500"/);
    expect(r.data.flags.join("\n")).toMatch(/"unlimited".*widest/);
    expect(r.data.flags.join("\n")).toMatch(/siweDomains is \["\*"\]/);
    for (const level of ["look", "social", "ask-me", "budget", "own-account"] as const) {
      await savePolicy(home, presetPolicy(level));
      const s = await run(home, "autonomy show", { offline: true });
      expect(s.data.worstCase).toBe(WORST_CASE[level]);
      expect(s.data.flags ?? []).toEqual([]);
      if (level === "look" || level === "ask-me") expect(s.data.needsCode[0]).toMatch(/every write/);
    }
    // ceilings wider than the level's preset are flagged
    await savePolicy(home, { ...presetPolicy("look"), maxTxPerDay: 5 });
    expect((await run(home, "autonomy show", { offline: true })).data.flags.join(" ")).toMatch(/wider than the Look only preset/);
    // a damaged file: the Look ceilings, said plainly
    writeFileSync(join(home, "policy.json"), "{");
    const d = await run(home, "autonomy show", { offline: true });
    expect(d.data.level).toBe("look");
    expect(d.data.converted[0]).toMatch(/could not be read/);
    expect(describeLimits(policyFromFile(undefined)).alone.join(" ")).toMatch(/50 actions a day/);
  });
});

describe("authorize-link --level names the level's worst case (D2 follow-up)", () => {
  it("look, social and ask-me: in data.worstCase and in the text; budget and own-account ask for nothing on the human's profile", async () => {
    const home = tmp();
    writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, defaultChain: 42, chains: [42], controller: { address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", backend: "memory", createdAt: "2026-12-20T00:00:00Z" } }));
    const worst: Record<string, string> = { look: "Nothing can be moved or signed.", social: "Unwanted follows or a changed profile picture.", "ask-me": "Whatever the ticked contracts allow, if the agent goes around the skill." };
    for (const [level, text] of Object.entries(worst)) {
      // Ask me asks only for what the human ticks, so it needs something to tick
      const r = await run(home, "permissions authorize-link", { level, "bot-name": "Nova", "dry-run": true, ...(level === "ask-me" ? { for: "social" } : {}) }, { dryRun: true });
      expect(r.data, level).toMatchObject({ status: "link-ready", granted: false, level, worstCase: text });
      expect(r.text, level).toContain(`Level ${level}. Worst case: ${text}`);
      expect(WORST_CASE[level as "look"], level).toBe(text);
    }
    for (const level of ["budget", "own-account"]) {
      await expect(run(home, "permissions authorize-link", { level, "bot-name": "Nova", "dry-run": true }, { dryRun: true }), level).rejects.toMatchObject({ code: "BAD_ARGS", message: expect.stringMatching(/needs no permission on the human's profile/) });
    }
  });
});

describe("doctor: the policy line (plan 4.1)", () => {
  it("names the level and every conversion of a 1.x file; a damaged file is not ok", async () => {
    const home = tmp();
    await savePolicy(home, { ...DEFAULT_POLICY, allowTokenMoves: true, tokenTargets: ["*"] });
    const policy = (r: any) => r.data.checks.find((c: any) => c.name === "policy");
    const v1 = policy(await run(home, "doctor", { offline: true }));
    expect(v1).toMatchObject({ ok: true });
    expect(v1.detail).toMatch(/level Custom; policy.json is a 1.x file.*maxValuePerDay.*"unlimited".*siweDomains/);
    expect(v1.remedy).toMatch(/narrow it/);
    await savePolicy(home, presetPolicy("look"));
    expect(policy(await run(home, "doctor", { offline: true }))).toEqual({ name: "policy", ok: true, detail: "level Look only" });
    writeFileSync(join(home, "policy.json"), "[1");
    expect(policy(await run(home, "doctor", { offline: true }))).toMatchObject({ ok: false, detail: expect.stringMatching(/could not be read/) });
  });

  it("a 1.x file with values that are not valid is named as such (not as \"converted\"), by doctor, autonomy show and policy show", async () => {
    const home = tmp();
    for (const broken of [{ version: 1, allowTokenMoves: "yes" }, { maxTxPerDay: "many" }, { version: 1, maxValuePerTx: ["1"] }]) {
      writeFileSync(join(home, "policy.json"), JSON.stringify(broken));
      const check = (await run(home, "doctor", { offline: true })).data.checks.find((c: any) => c.name === "policy");
      expect(check, JSON.stringify(broken)).toMatchObject({ ok: false, detail: expect.stringMatching(/^level Look only; policy\.json is not a valid 1\.x policy: the Look only ceilings apply \(every write needs a code\)/) });
      expect(check.detail).not.toMatch(/converted in memory/);
      const show = await run(home, "autonomy show", { offline: true });
      expect(show.data.level).toBe("look");
      expect(show.data.converted).toEqual([expect.stringMatching(/not a valid 1\.x policy/)]);
      expect((await run(home, "policy show", {})).data.converted).toEqual([expect.stringMatching(/not a valid 1\.x policy/)]);
    }
  });
});

describe("token budgets per standard and admin actions (policy-eval)", () => {
  const ERC721 = "0x00000000000000000000000000000000000007a1";
  const abi = parseAbi(["function transfer(address,uint256)", "function approve(address,uint256)", "function transferFrom(address,address,uint256)", "function safeTransferFrom(address,address,uint256,uint256,bytes)", "function safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)", "function transfer(address,address,uint256,bool,bytes)"]);
  const ONE = ("0x" + "0".repeat(63) + "1") as `0x${string}`;
  const ZERO = ("0x" + "0".repeat(64)) as `0x${string}`;
  // ERC-721 answers supportsInterface(0x80ac58cd); everything else answers no
  const ctx = (home: string): any => ({ home, rpc: { request: async (_c: number, m: string, p: any[]) => (m === "eth_call" ? (p[0].to.toLowerCase() === ERC721 && p[0].data.slice(10, 18) === "80ac58cd" ? ONE : ZERO) : "0x6080") } });
  const req = (to: string, data: `0x${string}`, risk: "write" | "admin" = "write") => ({ verb: "exec send", risk, chainId: 42, summary: {}, calls: [{ to: to as any, value: 0n, data, operation: 0 }] });
  const ev = async (p: DelegationPolicy, r: any) => (await import("../../../src/core/policy-eval.ts")).evaluatePolicy(ctx(tmp()), p, r);

  it("ERC-20 transfer, approve and transferFrom count units; ERC-721 transferFrom and approve count one item; ERC-1155 counts quantities", async () => {
    const b = (perDay: string, t = TOKEN) => v2({ tokenBudgets: { [`*:${t}`]: { perDay } } });
    const e = (fn: string, args: unknown[]) => encodeFunctionData({ abi, functionName: fn as any, args: args as any });
    expect(await ev(b("10"), req(TOKEN, e("transfer", [ME, 11n])))).toMatch(/daily budget \(10\)/);
    expect(await ev(b("10"), req(TOKEN, e("transfer", [ME, 10n])))).toBeUndefined();
    expect(await ev(b("10"), req(TOKEN, e("approve", [ME, 11n])))).toMatch(/daily budget/);
    expect(await ev(b("10"), req(TOKEN, e("approve", [ME, 2n ** 256n - 1n])))).toMatch(/unlimited approval/);
    expect(await ev(b("10"), req(TOKEN, e("transferFrom", [ME, ME, 11n])))).toMatch(/daily budget/);
    // ERC-721: the same selectors count one item (token id 99 is not an amount)
    expect(await ev(b("1", ERC721), req(ERC721, e("transferFrom", [ME, ME, 99n])))).toBeUndefined();
    expect(await ev(b("1", ERC721), req(ERC721, e("approve", [ME, 99n])))).toBeUndefined();
    expect(await ev(b("0", ERC721), req(ERC721, e("transferFrom", [ME, ME, 99n])))).toMatch(/daily budget \(0\)/);
    expect(await ev(b("4"), req(TOKEN, e("safeTransferFrom", [ME, ME, 7n, 5n, "0x"])))).toMatch(/daily budget \(4\)/);
    expect(await ev(b("4"), req(TOKEN, e("safeBatchTransferFrom", [ME, ME, [1n, 2n], [2n, 2n], "0x"])))).toBeUndefined();
  });

  it("an admin action carrying a value-moving call is checked too (allowAdmin does not cover token moves)", async () => {
    const lsp7 = encodeFunctionData({ abi, functionName: "transfer", args: [ME, ME, 5n, true, "0x"] });
    expect(await ev(v2({ allowAdmin: true }), req(TOKEN, lsp7, "admin"))).toMatch(/no budget/);
    const home = tmp();
    await savePolicy(home, v2({ allowAdmin: true }));
    await expect(decideFor(home, { yes: true }, req(TOKEN, lsp7, "admin") as any)).rejects.toMatchObject({ code: "POLICY_DENIED" });
    await savePolicy(home, v2({ allowAdmin: true, tokenBudgets: { [`*:${TOKEN}`]: { perDay: "5" } } }));
    expect((await decideFor(home, { yes: true }, req(TOKEN, lsp7, "admin") as any)).via).toBe("policy");
  });

  it("authorize-link --level look and social build the level's permissions through buildAuthorizeRequest", async () => {
    const { buildAuthorizeRequest } = await import("../../../src/lsp/authorize-link.ts");
    const build = (level: string) => buildAuthorizeRequest({ controller: ME, chainId: 42, ...(levelLink({ level }) as any) });
    const look = build("look");
    expect(look.permissions.names).toEqual(["STATICCALL"]);
    expect(look.allowedCalls.entries).toHaveLength(6);
    const social = build("social");
    expect(social.permissions.names.sort()).toEqual(["CALL", "EXECUTE_RELAY_CALL", "SETDATA"]);
    expect(social.allowedDataKeys.keys).toHaveLength(1);
  });
});

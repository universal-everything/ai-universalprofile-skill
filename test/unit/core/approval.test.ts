// 2.0.0 WP1: one-time approval codes bound to the exact action (src/core/approval.ts).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAddress } from "viem";
import { canonical, consumeCode, digestOf, issueCode, parseApproval, pendingFile, resolveKind, setApprovalClock, CODE_TTL_MS } from "../../../src/core/approval.ts";
import { clearSecretsForTests, containsSecret, flushAfterOutput } from "../../../src/core/secret-guard.ts";
import { meetsNodeFloor } from "../../../src/core/node-floor.ts";
import { coerceArgs, REMOVED_PARAMS, REMOVED_VALUES } from "../../../src/core/verbs.ts";
import { redact } from "../../../src/core/json.ts";
import type { ConsentRequest, VerbDef } from "../../../src/core/types.ts";

const TO = getAddress("0x00000000000000000000000000000000000000b2");
const OTHER = getAddress("0x00000000000000000000000000000000000000c3");
const PROFILE = getAddress("0x00000000000000000000000000000000000000a1");
const send = (over: Partial<ConsentRequest> = {}): ConsentRequest => ({ verb: "exec send", risk: "write", chainId: 42, profile: PROFILE, summary: {}, calls: [{ to: TO, value: 12n, data: "0x", operation: 0 }], ...over });

let home: string;
let now = Date.UTC(2026, 11, 18, 12);
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "up-approval-"));
  now = Date.UTC(2026, 11, 18, 12);
  setApprovalClock(() => now);
});
afterEach(() => setApprovalClock());

const parsed = (reply: string) => parseApproval(reply)!;

describe("codes", () => {
  it("free text is never a code; normalisation accepts case, spaces and hyphens", () => {
    for (const t of ["yes, go ahead", "yes, the human confirmed this", "ok", "I approve"]) expect(() => parseApproval(t)).toThrow(expect.objectContaining({ code: "APPROVAL_CODE_REQUIRED" }));
    expect(parseApproval("k7m 4qx")).toEqual({ code: "K7M4QX" });
    expect(parseApproval("LIMIT K7M-4QX")).toEqual({ code: "K7M4QX", word: "LIMIT" });
  });

  it("a code for action A works once for A, never for B, a changed amount, recipient, chain, signer, call list, relay window or fee ceiling", async () => {
    const a = send();
    const variants: ConsentRequest[] = [
      send({ calls: [{ to: OTHER, value: 12n, data: "0x", operation: 0 }] }),
      send({ calls: [{ to: TO, value: 13n, data: "0x", operation: 0 }] }),
      send({ chainId: 1 }),
      send({ signer: OTHER }),
      send({ calls: [{ to: TO, value: 12n, data: "0x", operation: 0 }, { to: OTHER, value: 0n, data: "0x", operation: 0 }] }),
      send({ relayValidity: 7200 }),
      send({ feeCeiling: 10n ** 18n }),
      { ...send(), verb: "token transfer" },
    ];
    for (const b of variants) expect(digestOf(b)).not.toBe(digestOf(a));
    const offer = await issueCode(home, a);
    for (const b of variants) await expect(consumeCode(home, b, parsed(offer.reply))).rejects.toMatchObject({ code: "APPROVAL_CODE_INVALID" });
    const ok = await consumeCode(home, a, parsed(offer.reply));
    expect(ok.digest).toBe(digestOf(a));
    await expect(consumeCode(home, a, parsed(offer.reply))).rejects.toMatchObject({ details: { reason: "used" } });
  });

  it("expires after five minutes; a newer code replaces the older one", async () => {
    const first = await issueCode(home, send());
    const second = await issueCode(home, send());
    await expect(consumeCode(home, send(), parsed(first.reply))).rejects.toMatchObject({ details: { reason: "replaced-by-newer" } });
    now += CODE_TTL_MS + 1;
    await expect(consumeCode(home, send(), parsed(second.reply))).rejects.toMatchObject({ details: { reason: "expired" } });
  });

  it("sensitive kinds need their word; a code of one kind never satisfies another", async () => {
    const req: ConsentRequest = { verb: "policy set", risk: "admin", kind: "LIMIT", summary: {}, body: { resultingPolicySha256: "ab" } };
    const offer = await issueCode(home, req);
    expect(offer.kind).toBe("LIMIT");
    expect(offer.reply).toMatch(/^LIMIT [2-9A-Z]{3}-[2-9A-Z]{3}$/);
    expect(offer.say).toMatch(/This changes my limits/);
    await expect(consumeCode(home, req, parsed(offer.code))).rejects.toMatchObject({ details: { reason: "wrong-kind" } });
    await expect(consumeCode(home, req, parsed(`CONFIG ${offer.code}`))).rejects.toMatchObject({ details: { reason: "wrong-kind" } });
    await expect(consumeCode(home, { ...req, kind: "CONFIG" }, parsed(`CONFIG ${offer.code}`))).rejects.toMatchObject({ code: "APPROVAL_CODE_INVALID" });
    await expect(consumeCode(home, req, parsed(offer.reply))).resolves.toMatchObject({ kind: "LIMIT" });
  });

  it("three wrong codes invalidate a code; ten wrong codes clear all pending codes", async () => {
    const offer = await issueCode(home, send());
    for (let i = 0; i < 3; i++) await expect(consumeCode(home, send(), parsed("222-222"))).rejects.toMatchObject({ details: { reason: "wrong" } });
    await expect(consumeCode(home, send(), parsed(offer.reply))).rejects.toMatchObject({ details: { reason: "cleared-after-wrong-attempts" } });
    const other = await issueCode(home, send({ chainId: 1 }));
    for (let i = 0; i < 10; i++) await consumeCode(home, send({ chainId: 7 }), parsed("333-333")).catch(() => undefined);
    await expect(consumeCode(home, send({ chainId: 1 }), parsed(other.reply))).rejects.toMatchObject({ details: { reason: "cleared-after-wrong-attempts" } });
  });

  it("a damaged pending file approves nothing and is reset", async () => {
    const offer = await issueCode(home, send());
    writeFileSync(pendingFile(home), "{not json");
    await expect(consumeCode(home, send(), parsed(offer.reply))).rejects.toMatchObject({ code: "APPROVAL_CODE_INVALID" });
    expect(JSON.parse(readFileSync(pendingFile(home), "utf8"))).toMatchObject({ version: 1, entries: [] });
  });

  it("the code itself is never stored", async () => {
    const offer = await issueCode(home, send());
    const raw = readFileSync(pendingFile(home), "utf8");
    expect(raw).not.toContain(offer.code.replace("-", ""));
    expect(raw).not.toContain(offer.code);
  });

  it("two consumers of one code: exactly one gets the decision", async () => {
    const offer = await issueCode(home, send());
    const r = await Promise.allSettled([consumeCode(home, send(), parsed(offer.reply)), consumeCode(home, send(), parsed(offer.reply))]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  });
});

describe("generated backup password (EXPORT)", () => {
  afterEach(() => clearSecretsForTests());
  it("is shown once in say, stored encrypted only in the pending entry, returned and registered at use, gone afterwards", async () => {
    const req: ConsentRequest = { verb: "backup export", risk: "secret", summary: {}, body: { mode: "encrypted" }, passwordSource: "generated" };
    expect(resolveKind(req)).toBe("EXPORT");
    const offer = await issueCode(home, req);
    const pw = /backup password will be (\S+) /.exec(offer.say)?.[1];
    expect(pw).toMatch(/^[A-Za-z0-9]{5}(-[A-Za-z0-9]{5}){3}$/);
    // released byte-exact through redact, not yet blocked by the guard; blocked after the response is written
    expect(JSON.stringify(redact({ details: { approval: offer } }))).toContain(pw!);
    expect(containsSecret(pw!)).toBe(false);
    flushAfterOutput();
    expect(containsSecret(pw!)).toBe(true);
    clearSecretsForTests();
    expect(readFileSync(pendingFile(home), "utf8")).not.toContain(pw!);
    const used = await consumeCode(home, req, parsed(offer.reply));
    expect(used.generatedPassword).toBe(pw);
    expect(containsSecret(pw!)).toBe(true); // N1: registered at decrypt, before any output of this process
    expect(JSON.parse(readFileSync(pendingFile(home), "utf8")).entries).toHaveLength(0);
  });

  it("passwordSource is part of the digest", () => {
    const base: ConsentRequest = { verb: "backup export", risk: "secret", summary: {}, body: { mode: "encrypted" } };
    expect(digestOf({ ...base, passwordSource: "generated" })).not.toBe(digestOf({ ...base, passwordSource: "supplied" }));
  });
});

describe("support", () => {
  it("canonical JSON is key-order independent and bigint-safe", () => {
    expect(canonical({ b: 1n, a: [1, { d: undefined, c: "x" }] })).toBe('{"a":[1,{"c":"x"}],"b":"1"}');
  });
  it("Node floor 22.14", () => {
    for (const v of ["22.14.0", "22.20.1", "24.0.0", "v26.12.1"]) expect(meetsNodeFloor(v), v).toBe(true);
    for (const v of ["22.13.9", "20.18.0", "18.0.0", "garbage"]) expect(meetsNodeFloor(v), v).toBe(false);
  });
  it("removed parameters answer BAD_ARGS with the hint naming the replacement", () => {
    const v: VerbDef = { name: "zz removed test", group: "t", summary: "", risk: "local", params: [{ name: "mode", type: "string", description: "" }], run: async () => ({ data: null }) };
    REMOVED_PARAMS["zz removed test"] = { "explicit-consent": "the EXPORT code replaces it" };
    REMOVED_VALUES["zz removed test"] = { mode: { unencrypted: "use --mode encrypted" } };
    expect(() => coerceArgs(v, { "explicit-consent": true })).toThrow(expect.objectContaining({ code: "BAD_ARGS", hint: "the EXPORT code replaces it" }));
    expect(() => coerceArgs(v, { mode: "unencrypted" })).toThrow(expect.objectContaining({ code: "BAD_ARGS", hint: "use --mode encrypted" }));
    expect(coerceArgs(v, { mode: "encrypted" })).toMatchObject({ mode: "encrypted" });
    delete REMOVED_PARAMS["zz removed test"];
    delete REMOVED_VALUES["zz removed test"];
  });
  it("the pending store lives under the state folder", async () => {
    await issueCode(home, send());
    expect(existsSync(join(home, "approvals", "pending.json"))).toBe(true);
    mkdirSync(join(home, "x"), { recursive: true });
  });
});

describe("say names what the code approves", () => {
  it("a send names the recipient, the amount, the profile, the chain and the relay window; a bundler override names the bundler", async () => {
    const offer = await issueCode(home, send({ relayValidity: 600, summary: { totalValueFormatted: "0.000000000000000012 LYX" } }));
    // 2.0.0 D1 (UX review M1): the sentence is for a human: coin units, the network's name, a short address
    expect(offer.say).toMatch(/^I'd like to send less than 0\.000001 LYX from my profile to 0x0000…00b2 on LUKSO/);
    expect(offer.say).toContain("as a signed call that stays valid for 10 minutes");
    expect(offer.say).not.toMatch(/\bwei\b|chain 42|\[exec send\]/);
    expect(offer.say).toContain(offer.reply);
    const big = await issueCode(home, send({ calls: [{ to: TO, value: 5n * 10n ** 18n, data: "0x", operation: 0 }] }));
    expect(big.say).toMatch(/^I'd like to send 5 LYX from my profile to 0x0000…00b2 on LUKSO\./);
    // a call the skill cannot read is said to be unreadable; its selector is not shown
    const call = await issueCode(home, send({ signer: undefined, calls: [{ to: OTHER, value: 0n, data: "0xa9059cbc00", operation: 0 }] }));
    expect(call.say).toMatch(/call a function I can't read on 0x0000…00c3 on LUKSO/i);
    expect(call.say).not.toContain("0xa9059cbc");
    const cfg = await issueCode(home, send({ kind: "CONFIG", summary: { bundlerOverride: { bundler: "https://bundler.example/" } } }));
    expect(cfg.say).toMatch(/^This changes which relayer, network connection or profile I trust and act for\./);
    expect(cfg.say).toContain("through the bundler bundler.example for this one time");
    expect(cfg.reply).toMatch(/^CONFIG /);
  });
});

describe("verb arguments in the digest", () => {
  it("binds the arguments (e.g. backup import --offline), never approval, yes, dry-run, json, quote or passwords", async () => {
    const { digestArgs } = await import("../../../src/core/context.ts");
    const imp = (args: Record<string, unknown>): ConsentRequest => ({ verb: "backup import", risk: "secret", summary: {}, verbArgs: digestArgs(args) });
    expect(digestOf(imp({ path: "/f.json", offline: true }))).not.toBe(digestOf(imp({ path: "/f.json", offline: false })));
    expect(digestOf(imp({ path: "/f.json" }))).toBe(digestOf(imp({ path: "/f.json", approval: "KEYSTORE K7M-4QX", yes: true, "dry-run": true, json: true, quote: "1.a", password: "Secret-1!", "password-env": "PW" })));
    // with arguments the confirmation's display values (gas estimates …) are not bound; without, they are
    expect(digestOf({ ...imp({ path: "/f.json" }), summary: { gas: "1" } })).toBe(digestOf({ ...imp({ path: "/f.json" }), summary: { gas: "2" } }));
    expect(digestOf({ verb: "x", risk: "secret", summary: { gas: "1" } })).not.toBe(digestOf({ verb: "x", risk: "secret", summary: { gas: "2" } }));
  });
});

describe("say carries the decoded call", () => {
  it("a token move is read from the call the code is bound to (never from the verb's own description)", async () => {
    const { encodeFunctionData, parseAbi } = await import("viem");
    const data = encodeFunctionData({ abi: parseAbi(["function transfer(address from, address to, uint256 amount, bool force, bytes data)"]), functionName: "transfer", args: [PROFILE, TO, 5n, true, "0x"] });
    const offer = await issueCode(home, send({ verb: "token transfer", calls: [{ to: OTHER, value: 0n, data, operation: 0 }], signer: undefined, summary: { description: "LSP7 transfer of 999 PT to someone else" } }));
    // decimals are not known offline: base units, said as such, never guessed
    expect(offer.say).toMatch(/^I'd like to send 5 base units of the token at 0x0000…00C3 from my profile to 0x0000…00b2 on LUKSO\./);
    expect(offer.say).not.toContain("999");
  });
});

describe("design-review fixes (D8)", () => {
  it("MEDIUM-4: a store with malformed fields (non-hex hash, bad sealed password) approves nothing and is reset", async () => {
    const offer = await issueCode(home, send());
    const store = JSON.parse(readFileSync(pendingFile(home), "utf8"));
    store.entries[0].codeHash = "z".repeat(64); // same length, not hex: once a RangeError, now a damaged store
    writeFileSync(pendingFile(home), JSON.stringify(store));
    await expect(consumeCode(home, send(), parsed(offer.reply))).rejects.toMatchObject({ code: "APPROVAL_CODE_INVALID" });
    expect(JSON.parse(readFileSync(pendingFile(home), "utf8"))).toMatchObject({ version: 1, entries: [] });

    const req: ConsentRequest = { verb: "backup export", risk: "secret", summary: {}, body: { mode: "encrypted" }, passwordSource: "generated" };
    const exp = await issueCode(home, req);
    clearSecretsForTests();
    const s2 = JSON.parse(readFileSync(pendingFile(home), "utf8"));
    s2.entries[0].generatedPassword.tag = "00".repeat(16); // well-formed, but does not open
    writeFileSync(pendingFile(home), JSON.stringify(s2));
    await expect(consumeCode(home, req, parsed(exp.reply))).rejects.toMatchObject({ code: "APPROVAL_CODE_INVALID" });
    expect(JSON.parse(readFileSync(pendingFile(home), "utf8")).entries).toHaveLength(0);
    for (const bad of [{ wrong: ["x"] }, { past: [{ digest: "ab" }] }]) {
      const o = await issueCode(home, send());
      const s3 = { ...JSON.parse(readFileSync(pendingFile(home), "utf8")), ...bad };
      writeFileSync(pendingFile(home), JSON.stringify(s3));
      await expect(consumeCode(home, send(), parsed(o.reply))).rejects.toMatchObject({ code: "APPROVAL_CODE_INVALID" });
    }
  });

  it("MEDIUM-2: handling of the request goes onto the offer and onto details.handling of the refusal", async () => {
    const handling = { channel: "direct chat only" };
    const req: ConsentRequest = { verb: "backup export", risk: "secret", summary: {}, body: { mode: "encrypted" }, handling };
    expect((await issueCode(home, req)).handling).toEqual(handling);
    const { decideFor } = await import("../../support/context.ts");
    await expect(decideFor(home, {}, req)).rejects.toMatchObject({ code: "CONSENT_REQUIRED", details: { handling, approval: { handling } } });
  });

  it("HIGH-3: the relay window is one canonical value; validUntil 0 is unlimited whatever validFrom; a negative window is refused", async () => {
    const { relayWindow } = await import("../../../src/core/approval.ts");
    const { relayDuration } = await import("../../../src/exec/common.ts");
    const { decodeValidityTimestamps, encodeValidityTimestamps } = await import("../../../src/lsp/lsp25.ts");
    expect(digestOf(send({ relayValidity: 660 }))).toBe(digestOf(send({ relayValidity: 660n })));
    expect(digestOf(send({ relayValidity: 660n }))).not.toBe(digestOf(send({ relayValidity: "unlimited" })));
    expect(relayDuration("1797634000", "0")).toBe("unlimited");
    expect(relayDuration("100", "760")).toBe(660n);
    expect(relayDuration("0", (2n ** 128n - 1n).toString())).toBe(2n ** 128n - 1n); // exact, no Number overflow
    expect(() => relayWindow(relayDuration("1000", "10"))).toThrow(expect.objectContaining({ code: "BAD_ARGS" }));
    expect(() => relayWindow(-5n)).toThrow(expect.objectContaining({ code: "BAD_ARGS" }));
    expect(() => digestOf(send({ relayValidity: -1 }))).toThrow(expect.objectContaining({ code: "BAD_ARGS" }));
    expect(decodeValidityTimestamps(encodeValidityTimestamps(1797634000n, 0n)).unlimited).toBe(true);
    expect((await issueCode(home, send({ relayValidity: 1797634000n }))).say).toContain("as a signed call that stays valid for 20806 days");
    expect((await issueCode(home, send({ relayValidity: "unlimited" }))).say).toContain("as a signed call that never runs out");
  });

  it("HIGH-2: policy and code decisions are recorded through policy-eval (one count each) and carry an idempotent release", async () => {
    const { decideFor } = await import("../../support/context.ts");
    const { writeFileSync: w } = await import("node:fs");
    mkdirSync(join(home, "cache"), { recursive: true });
    w(join(home, "policy.json"), JSON.stringify({ version: 2, level: "custom", chains: ["*"], targets: ["*"], selectors: ["*"], maxValuePerTx: { "*": "100" }, maxValuePerDay: { "*": "100000" }, maxTxPerDay: 5 }));
    const spend = () => JSON.parse(readFileSync(join(home, "cache", `spend-${new Date().toISOString().slice(0, 10)}.json`), "utf8"));
    const counter = () => spend().count;
    const d = await decideFor(home, { yes: true }, send());
    expect(d.via).toBe("policy");
    expect(counter()).toBe(1);
    await d.release!();
    await d.release!();
    expect(counter()).toBe(0);
    const viaCode = await decideFor(home, { approval: "the human approves" }, send({ calls: [{ to: TO, value: 1000n, data: "0x", operation: 0 }] }));
    expect(viaCode.via).toBe("code");
    expect(typeof viaCode.release).toBe("function");
    expect(counter()).toBe(1);
    // the approved above-limit amount counts toward the day's native total (Q5: approving never raises a limit)
    expect(spend().native).toEqual({ "42": "1000" });
    // concurrent decisions lose no count (the counter has its own lock)
    await Promise.all(Array.from({ length: 4 }, () => decideFor(home, { yes: true }, send())));
    expect(counter()).toBe(5);
  });

  it("MEDIUM-1: the fee ceiling is in say", async () => {
    expect((await issueCode(home, send({ feeCeiling: 10n ** 16n }))).say).toContain("with a fee of at most 0.01 LYX from the profile's gas deposit");
  });

  it("MEDIUM-1 gap (re-check): a fee ceiling above the 0.01 native default needs the human's code; at or below it --yes acts alone", async () => {
    const { decideFor } = await import("../../support/context.ts");
    const userop = (feeCeiling: bigint) => send({ verb: "exec userop", calls: [{ to: TO, value: 0n, data: "0x", operation: 0 }], feeCeiling });
    for (const ceiling of [10n ** 16n, 10n ** 15n]) expect((await decideFor(home, { yes: true }, userop(ceiling))).via).toBe("policy");
    const high = userop(10n ** 18n);
    const e = await decideFor(home, { yes: true }, high).then(() => undefined, (x) => x);
    expect(e).toMatchObject({ code: "POLICY_DENIED" });
    expect(e.message).toContain(`fee ceiling ${10n ** 18n} wei is above the default ${10n ** 16n} wei`);
    const offer = e.details.approval;
    expect(offer.say).toContain("with a fee of at most 1 LYX from the profile's gas deposit");
    expect(offer.say).toContain("its fee could reach 1 LYX, above my usual ceiling of 0.01 LYX"); // S3: why a code is needed
    // the preview issues the code too, naming the higher ceiling
    const preview = await decideFor(home, { dryRun: true, yes: false }, high);
    expect(preview.approval?.say).toContain("with a fee of at most 1 LYX from the profile's gas deposit");
    // the code works for exactly that call: not for a still higher ceiling, once for this one, never twice
    await expect(decideFor(home, { approval: preview.approval!.reply }, userop(2n * 10n ** 18n))).rejects.toMatchObject({ code: "APPROVAL_CODE_INVALID" });
    expect((await decideFor(home, { approval: preview.approval!.reply }, high)).via).toBe("code");
    await expect(decideFor(home, { approval: preview.approval!.reply }, high)).rejects.toMatchObject({ code: "APPROVAL_CODE_INVALID" });
  });
});

describe("D8 HIGH-4: withinApproved covers only the steps of the approved plan", () => {
  it("stepsOf: same chain and profile, the plan's calls or payload, and the relay window the plan named", async () => {
    const { stepsOf: steps } = await import("../../../src/core/approval.ts");
    const call = { to: TO, value: 1n, data: "0xb760faf9" as const, operation: 0 };
    const top: ConsentRequest = { verb: "account 4337 enable", risk: "admin", chainId: 42, profile: PROFILE, summary: {}, calls: [call], body: { payload: "0xABCD" } };
    const covers = (req: ConsentRequest) => steps(top, req);
    expect(covers({ verb: "account 4337 deposit", risk: "write", chainId: 42, profile: PROFILE, summary: {}, calls: [call] })).toBe(true);
    expect(covers({ verb: "account 4337 enable", risk: "admin", chainId: 42, profile: PROFILE, summary: {}, calls: [], body: { payload: "0xabcd" } })).toBe(true);
    expect(covers({ verb: "x", risk: "write", chainId: 42, profile: PROFILE, summary: {}, calls: [{ ...call, value: 2n }] })).toBe(false);
    expect(covers({ verb: "x", risk: "write", chainId: 1, profile: PROFILE, summary: {}, calls: [call] })).toBe(false);
    expect(covers({ verb: "x", risk: "write", chainId: 42, profile: OTHER, summary: {}, calls: [call] })).toBe(false);
    expect(covers({ verb: "x", risk: "write", chainId: 42, profile: PROFILE, summary: {}, calls: [call], relayValidity: "unlimited" })).toBe(false);
    expect(covers({ verb: "x", risk: "write", chainId: 42, profile: PROFILE, summary: {} })).toBe(false);
    const relayed = (req: ConsentRequest) => steps({ ...top, relayValidity: 660n }, req);
    expect(relayed({ verb: "x", risk: "write", chainId: 42, profile: PROFILE, summary: {}, calls: [call], relayValidity: 660 })).toBe(true);
    expect(relayed({ verb: "x", risk: "write", chainId: 42, profile: PROFILE, summary: {}, calls: [call], relayValidity: 7200n })).toBe(false);
  });

  it("plannedRelayWindow matches what relay.ts signs for the same options", async () => {
    const { plannedRelayWindow } = await import("../../../src/core/context.ts");
    const { decodeValidityTimestamps, validityWindow } = await import("../../../src/lsp/lsp25.ts");
    for (const seconds of [600, 1200, 1]) {
      const v = decodeValidityTimestamps(validityWindow(1_800_000_000n, seconds));
      expect(plannedRelayWindow(seconds === 600 ? {} : { validitySeconds: seconds })).toBe(v.end - v.start);
    }
    expect(plannedRelayWindow({ validitySeconds: 0 })).toBe("unlimited");
    expect(plannedRelayWindow({ validFrom: 100n, validUntil: 0n })).toBe("unlimited");
    expect(plannedRelayWindow({ validFrom: 100n, validUntil: 760n })).toBe(660n);
  });

  it("the requests the real transports send are steps of a 4337-style plan (consentForRequest, consentForUserOp)", async () => {
    const { stepsOf: steps } = await import("../../../src/core/approval.ts");
    const { plannedRelayWindow } = await import("../../../src/core/context.ts");
    const { consentForRequest } = await import("../../../src/exec/common.ts");
    const { consentForUserOp } = await import("../../../src/erc4337/transport.ts");
    const { describeCalls } = await import("../../../src/erc4337/payload.ts");
    const { decodeValidityTimestamps, validityWindow } = await import("../../../src/lsp/lsp25.ts");
    const captured: ConsentRequest[] = [];
    const ctx = { consent: async (r: ConsentRequest) => (captured.push(r), { via: "preview", kind: "action", digest: "" }) } as any;
    const payload = "0x97902421" + "00".repeat(64); // a setDataBatch-shaped payload (no inner calls)
    const call = { operation: 0, to: TO, value: 5n, data: "0xb760faf9" as const };
    const v = decodeValidityTimestamps(validityWindow(1_800_000_000n, 600));
    const relayed = { signer: OTHER, lsp25: { validFrom: v.start.toString(), validUntil: v.end.toString() } };
    await consentForRequest(ctx, { chainId: 42, profile: PROFILE, payload, verb: "account 4337 enable", risk: "admin" } as any, relayed);
    await consentForRequest(ctx, { chainId: 42, profile: PROFILE, calls: [call], verb: "account 4337 deposit", risk: "write" } as any, relayed);
    await consentForUserOp(ctx, { chainId: 42, profile: PROFILE, calls: [call] } as any, describeCalls([call] as any), { signer: OTHER });
    const top: ConsentRequest = { verb: "account 4337 enable", risk: "admin", chainId: 42, profile: PROFILE, summary: {}, calls: [{ to: TO, value: 5n, data: "0xb760faf9", operation: 0 }], body: { payload }, relayValidity: plannedRelayWindow() };
    expect(captured.map((r) => steps(top, r))).toEqual([true, true, true]);
    // a window other than the plan's is never covered
    const longer = { ...relayed, lsp25: { validFrom: "0", validUntil: "0" } };
    await consentForRequest(ctx, { chainId: 42, profile: PROFILE, payload, verb: "account 4337 enable", risk: "admin" } as any, longer);
    expect(steps(top, captured[3])).toBe(false);
  });
});

describe("D8 MEDIUM-1 and LOW-1", () => {
  it("suggestCeiling: twice the prefund, rounded up to one significant digit", async () => {
    const { suggestCeiling } = await import("../../../src/erc4337/transport.ts");
    expect(suggestCeiling(1_234_567n)).toBe(3_000_000n);
    expect(suggestCeiling(5n)).toBe(10n);
    expect(suggestCeiling(4_000n)).toBe(8_000n);
  });
  it("a step suffix keeps the verb's row in the kind table", () => {
    expect(resolveKind({ verb: "ownership renounce (confirm)", risk: "admin" })).toBe("action");
    expect(resolveKind({ verb: "relayer add (x)", risk: "admin" })).toBe("CONFIG");
  });
});

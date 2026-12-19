// The sentences a human reads when a code is needed (UX review M1, M2, M3, S2, S3, S4, S6, N2, N3) and the answer to
// "what may you do on your own?" (M7). The first block is the doc test M1 asks for: no sentence the skill tells the
// agent to show word for word may contain wei, brackets, a bare function selector, a file name or "chain <id>".
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFunctionData, getAddress, parseAbi } from "viem";
import "../../../src/verbs/index.ts";
import { issueCode, parseApproval, KIND_WORDING } from "../../../src/core/approval.ts";
import type { ConsentRequest } from "../../../src/core/types.ts";
import { INITIAL_POLICY, savePolicy, type DelegationPolicy } from "../../../src/core/policy.ts";
import { coerceArgs, getVerb } from "../../../src/core/verbs.ts";
import { autonomySay, failureSay, levelSentence, limitChangesInWords, limitsInWords, plainReason, whyInWords, type Words } from "../../../src/explain/say.ts";
import { decideFor, testContext } from "../../support/context.ts";

const PROFILE = getAddress("0x00000000000000000000000000000000000000a1");
const KEY = getAddress("0x00000000000000000000000000000000000000c3");
const TO = getAddress("0x1000000000000000000000000000000000000022");
const TOKEN = getAddress("0x1000000000000000000000000000000000000033");
const LYX = 10n ** 18n;
let home: string;
beforeEach(() => {
  // these tests are about the sentences: no preview request leaves the machine (the simulation has its own tests)
  process.env.UP_SIMULATE = "off";
  home = mkdtempSync(join(tmpdir(), "up-say-"));
  writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, defaultChain: 42 }));
});
afterAll(() => {
  delete process.env.UP_SIMULATE;
});
const words: Words = { chain: (id) => ({ "42": "LUKSO", "8453": "Base" })[String(id)] ?? `network ${id}`, symbol: (id) => ({ "42": "LYX", "8453": "ETH", "*": "LYX" })[String(id)] ?? "coins", defaultChain: 42, tokens: { [TOKEN.toLowerCase()]: { symbol: "USDC", decimals: 6, standard: "ERC20" } } };
const send = (over: Partial<ConsentRequest> = {}): ConsentRequest => ({ verb: "exec send", risk: "write", chainId: 42, profile: PROFILE, signer: KEY, summary: {}, calls: [{ to: TO, value: 5n * LYX, data: "0x", operation: 0 }], ...over });
const erc20 = parseAbi(["function approve(address spender, uint256 amount)"]);

/** M1: what must never be in a sentence shown to the human. */
const BANNED = [/\bwei\b/i, /\[/, /0x[0-9a-fA-F]{8}(?![0-9a-fA-F…])/, /policy\.json/, /\bchain \d+/i, /\bchain\(s\)/i];
const clean = (say: string, label: string) => {
  // the reply (the code) and a generated password are the only free-form tokens: taken out before the check
  const text = say.replace(/`[^`]+`/g, "").replace(/The backup password will be \S+/, "");
  for (const re of BANNED) expect(text, `${label}: ${say}`).not.toMatch(re);
  expect(say, label).not.toMatch(/\[[a-z0-9 -]+\]\.?$/); // no "[verb]" tag
  expect(say, label).toMatch(/^(This |I'd like to )/);
};

describe("M1: no approval sentence carries machine words (doc test)", () => {
  const requests: [string, ConsentRequest][] = [
    ["a send", send()],
    ["a relayed send", send({ relayValidity: 660n, summary: { path: "relay" } })],
    ["a gasless operation", send({ verb: "exec userop", feeCeiling: 10n ** 16n })],
    ["an unlimited approval", send({ verb: "token approve", calls: [{ to: TOKEN, value: 0n, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [TO, 2n ** 256n - 1n] }), operation: 0 }] })],
    ["an unknown call", send({ verb: "contract call", calls: [{ to: TOKEN, value: 0n, data: "0xdeadbeef00", operation: 0 }] })],
    ["a batch", send({ verb: "exec batch", calls: [{ to: TO, value: LYX, data: "0x", operation: 0 }, { to: TOKEN, value: 0n, data: "0xdeadbeef", operation: 0 }, { to: TO, value: 1n, data: "0x", operation: 0 }] })],
    ["a raw payload", send({ verb: "controller add", risk: "admin", calls: undefined, body: { payload: "0x7f23690c" + "00".repeat(96) } })],
    ["the lock reason", send({ verb: "controller remove", risk: "admin", needsHuman: "this removes the LAST controller that can change permissions or ownership: nobody could change controllers again, nobody could ever add, edit or recover controllers" })],
    ["fund from controller", send({ needsHuman: "--fund-from-controller pays the call value from the agent's gas money instead of the profile's balance (drop it so the profile pays from its own balance)" })],
    ["x402 above the limit", { verb: "x402 pay", risk: "write", chainId: 8453, profile: PROFILE, signer: KEY, summary: {}, body: { quote: "1.a" }, outside: "the price 0.5 USDC exceeds the per-payment limit x402MaxPerPaymentUSDC (0.1 USDC)", describe: `pay 0.5 USDC from ${PROFILE} to ${TO} for https://news.example.com/a on chain 8453` }],
    ["config: default profile", { verb: "config set", risk: "config", summary: { key: "default-profile", value: TO, replaces: PROFILE }, verbArgs: { key: "default-profile", value: TO } }],
    ["config: alias", { verb: "config set", risk: "config", summary: { key: "alias", value: `marie=${TO}` } }],
    ["config: gateway", { verb: "config set", risk: "config", summary: { key: "ipfs-gateway", value: "gw.example.org" } }],
    ["relayer add", { verb: "relayer add", risk: "config", body: { name: "r", baseUrl: "https://relayer.example.org/api", chainIds: [42, 8453], profile: "lsp15" }, summary: { effect: "send the profile's relay calls through relayer.example.org on chain(s) 42, 8453; a configured relayer is used before the bundled ones", host: "relayer.example.org", chains: [42, 8453], warning: "unknown" } }],
    ["relayer remove", { verb: "relayer remove", risk: "config", summary: { effect: "stop using relayer r (relayer.example.org) on chain(s) 42" }, verbArgs: { name: "r" } }],
    ["rpc set", { verb: "chains rpc set", risk: "config", chainId: 8453, summary: { effect: "use rpc.example.org first for every read and transaction on chain 8453", hosts: ["rpc.example.org"] } }],
    ["rpc clear", { verb: "chains rpc set", risk: "config", chainId: 8453, summary: { effect: "stop using your own RPC URLs on chain 8453", hosts: [] } }],
    ["bundler set", { verb: "bundler set", risk: "config", chainId: 42, summary: { effect: "send the profile's user operations on chain 42 through b.example", bundler: "https://b.example/rpc" } }],
    ["profile join", { verb: "profile join", risk: "config", summary: { effect: `use ${TO} as the default profile instead of ${PROFILE}; save the alias mine for ${TO}`, profile: TO } }],
    ["profile link", { verb: "profile link", risk: "admin", chainId: 8453, profile: PROFILE, summary: {}, target: TO, body: { link: TO.toLowerCase(), previous: null } }],
    ["init", { verb: "init", risk: "secret", body: { backend: "vm-protected-file", host: "vm" }, summary: { effect: "create the agent's key in the vm-protected-file key store", keyStore: "vm-protected-file", protection: "My key is stored on this cloud computer." } }],
    ["key new-candidate", { verb: "key new-candidate", risk: "secret", signer: KEY, body: { backend: "macos-keychain" }, summary: { effect: "create an additional controller key (not used until activated)" } }],
    ["key activate", { verb: "key activate", risk: "secret", chainId: 8453, body: { from: KEY.toLowerCase(), to: TO.toLowerCase(), backend: "macos-keychain", toDefault: false }, summary: {} }],
    ["key rebind", { verb: "key rebind", risk: "secret", signer: KEY, body: { key: KEY.toLowerCase(), backend: "macos-keychain", home: "/x", from: null }, summary: {} }],
    ["backup export", { verb: "backup export", risk: "secret", passwordSource: "generated", summary: { profiles: [PROFILE], keyCount: 2, destination: "/Users/someone/.universal-profile/backups/up-backup-2026.json" }, body: { mode: "encrypted" } }],
    ["key backup", { verb: "key backup", risk: "secret", passwordSource: "supplied", signer: KEY, body: { key: KEY.toLowerCase(), backend: "macos-keychain", file: "/Users/someone/key.json" }, summary: { controller: KEY, path: "/Users/someone/key.json" } }],
    ["backup import", { verb: "backup import", risk: "secret", summary: {}, body: { sha256: "ab".repeat(32), keys: [KEY.toLowerCase()], profiles: [PROFILE.toLowerCase()], keyStore: "macos-keychain", activeKey: null, offline: true } }],
    ["nonce channel", { verb: "nonce channel create", risk: "write", profile: PROFILE, body: { channel: "random", restored: false }, summary: {} }],
    ["policy set (describe from the verb)", { verb: "policy set", risk: "admin", kind: "LIMIT", summary: {}, body: { resultingPolicySha256: "ab".repeat(32) }, describe: "change my limits: spend up to 5 LYX a day (was 0 LYX)" }],
  ];
  it.each(requests)("%s", async (label, req) => {
    const offer = await issueCode(home, req);
    clean(offer.say, label);
    expect(offer.say).toContain(`reply \`${offer.reply}\` (it works once, only for this, for 5 minutes).`);
  });

  it("the sentence is never part of the digest: the same request gives the same digest whatever is said", async () => {
    const { digestOf } = await import("../../../src/core/approval.ts");
    const a = send();
    expect(digestOf({ ...a, describe: "x" })).toBe(digestOf(a));
  });
});

describe("M1/M2: the sentences themselves", () => {
  it("a send: what, how much, from where, to whom, on which network", async () => {
    expect((await issueCode(home, send())).say).toMatch(/^I'd like to send 5 LYX from my profile to 0x1000…0022 on LUKSO\. If that's OK, reply `[2-9A-Z]{3}-[2-9A-Z]{3}` \(it works once, only for this, for 5 minutes\)\.$/);
  });
  it("CONFIG says what is set, with the address; KEYSTORE and EXPORT say what is made (N2: a copy can't be taken back)", async () => {
    const cfg = await issueCode(home, { verb: "config set", risk: "config", summary: { key: "default-profile", value: TO } });
    expect(cfg.say).toBe(`This changes which relayer, network connection or profile I trust and act for. I'd like to make 0x1000…0022 the profile I act for by default. From then on, everything I do without naming a profile happens with this one. If that's OK, reply \`${cfg.reply}\` (it works once, only for this, for 5 minutes).`);
    const relayer = await issueCode(home, { verb: "relayer add", risk: "config", body: { chainIds: [42] }, summary: { host: "relayer.example.org", chains: [42] } });
    expect(relayer.say).toContain("I'd like to use the relayer at relayer.example.org for LUKSO. It will see what I do there and pay the gas; it can't change anything I sign.");
    const rpc = await issueCode(home, { verb: "chains rpc set", risk: "config", chainId: 8453, summary: { hosts: ["rpc.example.org"] } });
    expect(rpc.say).toContain("I'd like to use rpc.example.org to talk to Base.");
    const key = await issueCode(home, { verb: "key new-candidate", risk: "secret", summary: {} });
    expect(key.say).toContain("I'd like to create a spare signing key for me. It does nothing until you approve switching to it.");
    const exp = await issueCode(home, { verb: "backup export", risk: "secret", passwordSource: "supplied", summary: { profiles: [PROFILE], keyCount: 1, destination: "/home/u/.universal-profile/backups/b.json" } });
    expect(exp.say).toMatch(/^This makes a copy of my keys\. Whoever has the file and its password controls my profile\. Once made, this copy can't be taken back\. I'd like to write a backup of my account \(1 profile, 1 key\) to …\/backups\/b\.json\./);
    expect(KIND_WORDING.EXPORT).not.toMatch(/cannot be undone/);
  });
  it("S4: a new code for the same backup makes a new password, and the sentence says that it replaces the earlier one", async () => {
    const req: ConsentRequest = { verb: "backup export", risk: "secret", passwordSource: "generated", summary: { profiles: [PROFILE], keyCount: 1 }, body: { mode: "encrypted" } };
    const first = await issueCode(home, req);
    expect(first.say).toMatch(/The backup password will be \S+ \(write it down now; I will not repeat it with the file\)\. If that's OK/);
    expect(first.say).not.toMatch(/replaces the password/);
    const second = await issueCode(home, req);
    expect(second.say).toMatch(/It replaces the password I showed you before for this backup: cross that one out and use this one\./);
    const other = await issueCode(home, { ...req, body: { mode: "encrypted", dest: "elsewhere" } });
    expect(other.say).not.toMatch(/replaces the password/);
  });
});

describe("S3: the reason a code is needed, in plain words", () => {
  it("each kind of limit", () => {
    expect(whyInWords({ code: "native-per-day", chainId: 42, cap: (5n * LYX).toString(), used: (3n * LYX).toString() }, words)).toBe("that's above your daily limit of 5 LYX (3 LYX already used today)");
    expect(whyInWords({ code: "native-per-day", chainId: 42, cap: "0" }, words)).toBe("you haven't given me a daily amount to spend on my own");
    expect(whyInWords({ code: "native-per-tx", chainId: 42, cap: (2n * LYX).toString() }, words)).toBe("that's above the 2 LYX I may send in one go");
    expect(whyInWords({ code: "token-no-budget", token: TOKEN }, words)).toBe("this token has no budget yet");
    expect(whyInWords({ code: "token-per-day", token: TOKEN, cap: "100000000", used: "40000000" }, words)).toBe("that's above this token's daily budget of 100 USDC (40 USDC already used today)");
    expect(whyInWords({ code: "actions-per-day", cap: "50" }, words)).toBe("I've used today's 50 actions");
    expect(whyInWords({ code: "actions-per-day", cap: "0" }, words)).toBe("I'm set to ask you for every action");
    expect(whyInWords({ code: "unlimited-grant", token: TOKEN }, words)).toBe("an unlimited allowance always needs your OK");
    expect(whyInWords({ code: "relay-window", amount: "7200", cap: "3600" }, words)).toBe("the signed call would stay valid for 2 hours, longer than my limit of 1 hour");
    expect(whyInWords({ code: "chain", chainId: 8453 }, words)).toBe("Base isn't a network I may act on alone");
    expect(whyInWords({ code: "admin" }, words)).toMatch(/always needs your OK$/);
  });
  it("the decision puts the reason of the limit into the sentence (own account, no daily amount; then a daily amount)", async () => {
    const refused = await decideFor(home, { yes: true }, send()).then(() => undefined, (e) => e);
    expect(refused).toMatchObject({ code: "POLICY_DENIED" });
    expect(refused.details.approval.say).toMatch(/^I'd like to send 5 LYX from my profile to 0x1000…0022 on LUKSO\. I'm asking because you haven't given me a daily amount to spend on my own\. If that's OK, reply /);
    await savePolicy(home, { ...INITIAL_POLICY, maxValuePerTx: { "*": (10n * LYX).toString() }, maxValuePerDay: { "*": (2n * LYX).toString() } });
    const above = await decideFor(home, { yes: true }, send()).then(() => undefined, (e) => e);
    expect(above.details.approval.say).toContain("I'm asking because that's above your daily limit of 2 LYX.");
    // the developer text stays in the error message for the agent; the sentence for the human has no field names
    expect(above.message).toMatch(/policy\.maxValuePerDay/);
    expect(above.details.approval.say).not.toMatch(/maxValuePerDay|wei/);
  });
  it("S2: the hint says what approving does, per kind", async () => {
    const action = await decideFor(home, { yes: true }, send()).then(() => undefined, (e) => e);
    expect(action.hint).toMatch(/Approving lets this one action through and never changes the limits$/);
    const limit = await getVerb("policy set")!.run(testContext(home, undefined, { yes: false }), coerceArgs(getVerb("policy set")!, { policy: { maxTxPerDay: 60 } })).then(() => undefined, (e) => e);
    expect(limit).toMatchObject({ code: "CONSENT_REQUIRED" });
    expect(limit.hint).toMatch(/Approving saves exactly the new limits shown and nothing else$/);
    expect(limit.hint).not.toMatch(/never changes the limits/);
  });
  it("a verb's own reason is kept in meaning, with networks by name and without flags", () => {
    expect(plainReason("the relayer on chain 42 refused it", words)).toBe("the relayer on LUKSO refused it");
    expect(plainReason("--fund-from-controller pays the call value from the agent's gas money instead of the profile's balance (drop it so the profile pays from its own balance)", words)).toBe('the "fund from controller" option pays the call value from the agent\'s gas money instead of the profile\'s balance');
  });
});

describe("M3 and M7: limits and levels in words", () => {
  const budget: DelegationPolicy = { ...INITIAL_POLICY, level: "budget", maxValuePerDay: { "*": (5n * LYX).toString() }, maxValuePerTx: { "*": (5n * LYX).toString() }, tokenBudgets: { [`8453:${TOKEN}`]: { perDay: "100000000" } }, x402MonthlyUSDC: "5", x402MaxPerPaymentUSDC: "0.10" };
  it("the limits, one plain line each", () => {
    expect(limitsInWords(INITIAL_POLICY, words)).toEqual(["do up to 50 actions a day", "spend no coins without asking you", "move no tokens without asking you"]);
    expect(limitsInWords(budget, words)).toEqual(["do up to 50 actions a day", "spend up to 5 LYX a day", "send at most 5 LYX in one go", "move up to 100 USDC a day on Base", "pay for web content: up to $0.10 per item and $5 a month in USDC"]);
    expect(limitsInWords({ ...INITIAL_POLICY, maxTxPerDay: 0 }, words)).toEqual(["I ask you for every action"]);
  });
  it("the level sentence names the amounts and the worst case (the Budget confirmation left the 5 LYX out)", () => {
    expect(levelSentence("budget", budget, words)).toBe("switch to Budget: I have my own profile and spend only what you give it. On my own I may do up to 50 actions a day, spend up to 5 LYX a day, send at most 5 LYX in one go, move up to 100 USDC a day on Base and pay for web content: up to $0.10 per item and $5 a month in USDC. Worst case if I make a mistake: the money in my profile plus any allowance you gave it");
  });
  it("a change of limits names every limit that changes, with the old value", () => {
    expect(limitChangesInWords(INITIAL_POLICY, { ...INITIAL_POLICY, maxTxPerDay: 10 }, words)).toEqual(["at most 10 actions a day (was 50)"]);
    expect(limitChangesInWords(INITIAL_POLICY, budget, words)).toEqual(["spend up to 5 LYX a day (was 0 LYX)", "send at most 5 LYX in one go (was 0 LYX)", "move up to 100 USDC a day on Base (new)", "pay for web content on my own: up to $0.10 per item and $5 a month in USDC on Base (was nothing)"]);
    expect(limitChangesInWords(INITIAL_POLICY, INITIAL_POLICY, words)).toEqual([]);
  });
  it("policy preset and policy set show those sentences in the code's confirmation", async () => {
    const run = (name: string, raw: Record<string, unknown>) => getVerb(name)!.run(testContext(home, undefined, { yes: false }), coerceArgs(getVerb(name)!, raw)).then(() => undefined, (e: any) => e);
    const level = await run("policy preset", { level: "budget", "native-per-day": "5lyx" });
    expect(level.details.approval.say).toMatch(/^This changes how much I may do on my own without asking you\. I'd like to switch to Budget: I have my own profile and spend only what you give it\. On my own I may do up to 50 actions a day, spend up to 5 LYX a day, send at most 5 LYX in one go and move no tokens without asking you\. Worst case if I make a mistake: the money in my profile plus any allowance you gave it\. If that's OK, reply `LEVEL /);
    const raise = await run("policy set", { policy: { x402MaxPerPaymentUSDC: "0.10", x402MonthlyUSDC: "5" } });
    expect(raise.details.approval.say).toContain("I'd like to change my limits: pay for web content on my own: up to $0.10 per item and $5 a month in USDC on Base (was nothing).");
    expect(raise.details.approval.say).toMatch(/reply `LIMIT /);
    const lower = await run("policy set", { policy: { maxTxPerDay: 10 } });
    expect(lower.details.approval.say).toContain("I'd like to lower my limits: at most 10 actions a day (was 50).");
    for (const e of [level, raise, lower]) expect(e.details.approval.say).not.toMatch(/policy\.json|x402MaxPerPaymentUSDC|maxTxPerDay|\bwei\b/);
  });
  it("M7: \"what may you do on your own?\" has one ready answer; S5: on the human's own profile it says so", async () => {
    const today = { actionsLeft: 50, nativeSpent: {} };
    expect(autonomySay(INITIAL_POLICY, today, words, "own")).toBe("Right now I'm on Own account: this profile is mine and I act on my own inside my daily limits. On my own I may do up to 50 actions a day, spend no coins without asking you and move no tokens without asking you. Today: 50 actions left. For anything above that I'll ask you for a code. Worst case if I make a mistake: everything in this profile, and the profile itself.");
    const joined = autonomySay(INITIAL_POLICY, { actionsLeft: 48, nativeSpent: { "42": (3n * LYX).toString() } }, words, "joined", ["Call, Sign"]);
    expect(joined).toMatch(/^Right now I'm on Own account, and this profile is yours, not mine: on it I can only do what you allowed when you let me in \(Call, Sign\)\./);
    expect(joined).toMatch(/Today: 48 actions left, 3 LYX on LUKSO spent\./);
    expect(joined).toMatch(/Worst case if I make a mistake: what you allowed me on your profile\.$/);
    await savePolicy(home, INITIAL_POLICY); // a brand-new folder after init (without a file the 1.x conversion applies: Custom)
    const r: any = await getVerb("autonomy show")!.run(testContext(home), coerceArgs(getVerb("autonomy show")!, { offline: true }));
    expect(r.data.say).toMatch(/^Right now I'm on Own account: /);
    expect(r.text.startsWith(r.data.say)).toBe(true);
    expect(r.data.say).not.toMatch(/\bwei\b|maxValuePerDay|\{|"/);
    // without a chain there is no "On chain: {error…}" line any more
    const noChain = mkdtempSync(join(tmpdir(), "up-say-nochain-"));
    const r2: any = await getVerb("autonomy show")!.run(testContext(noChain), coerceArgs(getVerb("autonomy show")!, {}));
    expect(r2.text).not.toMatch(/On chain: .*BAD_ARGS|no chain given/);
  });
});

describe("S6: failures in plain words", () => {
  it("the human-facing failures have a sentence without commands", () => {
    for (const [code, details] of [["KEY_BOUND_ELSEWHERE", {}], ["SIGNER_LOCKED", {}], ["NOT_DEPLOYED", { chainId: 8453 }], ["APPROVAL_CODE_INVALID", { reason: "wrong" }], ["APPROVAL_CODE_INVALID", { reason: "expired" }], ["APPROVAL_CODE_INVALID", { reason: "cleared-after-wrong-attempts" }], ["APPROVAL_CODE_REQUIRED", {}], ["RPC_UNAVAILABLE", {}]] as const) {
      const say = failureSay(code, details as Record<string, unknown>, words)!;
      expect(say, code).toBeTruthy();
      expect(say, code).not.toMatch(/\bup [a-z]|--[a-z]|UP_HOME|\bchain \d/);
    }
    expect(failureSay("NOT_DEPLOYED", { chainId: 8453 }, words)).toBe("My profile isn't on Base yet. I can add it there for a small gas fee.");
    expect(failureSay("APPROVAL_CODE_INVALID", { reason: "expired" }, words)).toBe("That code ran out. I'll get a new one.");
    expect(failureSay("BAD_ARGS", {}, words)).toBeUndefined();
  });
  it("the CLI adds details.say to such an error (and never replaces one a verb already gave)", async () => {
    const { withFailureSay } = await import("../../../src/core/output.ts");
    const { UpError } = await import("../../../src/core/errors.ts");
    const ctx = testContext(home);
    const e = await withFailureSay(ctx, new UpError("APPROVAL_CODE_INVALID", "approval code not accepted", { hint: "h", details: { reason: "expired" } }));
    expect(e).toMatchObject({ code: "APPROVAL_CODE_INVALID", hint: "h", details: { reason: "expired", say: "That code ran out. I'll get a new one." } });
    const own = await withFailureSay(ctx, new UpError("NOT_DEPLOYED", "x", { details: { say: "the verb's own sentence" } }));
    expect((own.details as any).say).toBe("the verb's own sentence");
  });
});

describe("N3: forgiving code input", () => {
  it("lowercase, no dash, spaces, quotes, backticks and a full stop after it are accepted; words are not", () => {
    for (const t of ["k7m4qx", "K7M 4QX", "k7m-4qx.", "`K7M-4QX`", "\"k7m-4qx\"", " K7M-4QX! "]) expect(parseApproval(t), t).toEqual({ code: "K7M4QX" });
    for (const t of ["limit k7m4qx", "LIMIT: K7M-4QX", "`LIMIT K7M-4QX`.", "Limit  k7m 4qx"]) expect(parseApproval(t), t).toEqual({ code: "K7M4QX", word: "LIMIT" });
    for (const t of ["yes", "ok K7M-4QX please", "K7M-4QX yes", "yes.", "LIMIT"]) expect(() => parseApproval(t), t).toThrow(expect.objectContaining({ code: "APPROVAL_CODE_REQUIRED" }));
  });
});


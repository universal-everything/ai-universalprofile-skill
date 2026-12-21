// The documents teach one rule (2.0.0, "explain before you act"), and what the agent is told to SAY is plain.
//
// 1. Free-text approvals (plan WP5, UX review M5): no document calls the human's words or a "yes" an approval, asks
//    for "a clear yes", or shows an --approval example that is not a code from the human's reply.
// 2. Machine words (UX review M1, S9): nothing the agent is told to say to the human contains wei, a verb tag, a bare
//    function selector, a file name of the skill, "chain <number>", "LSP6" or "scoped permissions". Checked on the
//    documents' messages for the human (block quotes of the onboarding scripts, quoted sentences in italics, the
//    "Tell the human" column), on the welcome the skill itself writes, and on the real sentences of verbs that can
//    be refused offline.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "../../../src/verbs/index.ts";
import { handleMcpMessage } from "../../../src/mcp/server.ts";
import { INITIAL_POLICY } from "../../../src/core/policy.ts";
import { paths } from "../../../src/core/home.ts";
import { welcomeMessage } from "../../../src/verbs/start.ts";
import { onboardingPaths, onboardingText } from "../../../src/knowledge/onboarding.ts";
import { plainProtection } from "../../../src/signer/index.ts";
import { LEVEL_WORDS } from "../../../src/explain/say.ts";
import { LEVEL_NAMES } from "../../../src/verbs/autonomy-run.ts";
import { createTestContext } from "../../support/context.ts";

const root = join(import.meta.dirname, "..", "..", "..");
const skill = join(root, "skills", "universal-profile");
const read = (f: string) => readFileSync(join(skill, f), "utf8");
/** Every document an agent or a human reads (the generated verb and function references are checked by their own tests). */
const DOCS = ["SKILL.md", "README.md", ...readdirSync(join(skill, "references")).filter((f) => f.endsWith(".md") && !/^(verbs|functions-)/.test(f)).map((f) => `references/${f}`), "platforms/meta/README.md"];

describe("no document teaches a free-text approval", () => {
  const FREE_TEXT: [RegExp, string][] = [
    [/["“]?yes["”]? is (?:the|an|their|your) approval/i, '"yes is the approval"'],
    [/their ["“]yes["”] is/i, 'their "yes" is …'],
    [/\(their ["“]?yes["”]? /i, '(their "yes" …)'],
    [/their (?:own )?words (?:approve|are the approval|as `?--approval)/i, "their words approve"],
    [/<their words/i, '--approval "<their words …>"'],
    [/ask for a clear yes/i, '"ask for a clear yes"'],
    [/\bclear ["“]?yes["”]?\b/i, '"a clear yes"'],
    [/pass (?:their|the human's) (?:own )?words/i, "pass their words"],
    [/the human's own words as/i, "the human's own words as …"],
    [/always the human's own words/i, "always the human's own words"],
    [/with (?:their|the human's) (?:explicit )?`--approval`/i, "with their `--approval` (say: the code from their reply)"],
    [/approval-gated/i, "approval-gated"],
    [/--approval ["“](?:yes|ok|okay|go ahead|approved|confirmed)\b/i, '--approval "yes"'],
  ];

  it.each(DOCS)("%s", (file) => {
    const text = read(file);
    for (const [re, name] of FREE_TEXT) {
      const hit = re.exec(text);
      expect(hit ? `${name}: …${text.slice(Math.max(0, hit.index - 60), hit.index + 80).replace(/\n/g, " ")}…` : undefined, file).toBeUndefined();
    }
  });

  it("every --approval example carries a code from the human's reply, never words", () => {
    // allowed: "<code from their reply>", "<the code from their reply>", "<code from the human>", a kind word in front, or a sample code
    const OK = /^(?:(?:LIMIT|LEVEL|CONFIG|KEYSTORE|EXPORT) )?(?:<(?:the )?code(?: from (?:their reply|the human|the human's reply))?>|[2-9A-HJKMNP-TV-Z]{3}-[2-9A-HJKMNP-TV-Z]{3})$/;
    let seen = 0;
    for (const file of [...DOCS, "references/verbs.md"]) {
      for (const m of read(file).matchAll(/--approval(?:\s+|=)["“]([^"”\n]*)["”]/g)) {
        seen++;
        expect(m[1], `${file}: --approval "${m[1]}"`).toMatch(OK);
      }
      // an --approval that is followed by neither a quoted code nor the end of a mention is an example with words
      for (const m of read(file).matchAll(/--approval\s+(?!["“`<)|,.;:]|\(|or\b|only\b|is\b|takes\b|carries\b|was\b|held\b|to\b|and\b|when\b|the code\b|\/)([A-Za-z]+)/g)) {
        expect(["LIMIT", "LEVEL", "CONFIG", "KEYSTORE", "EXPORT"], `${file}: --approval ${m[1]}…`).toContain(m[1]);
      }
    }
    expect(seen).toBeGreaterThan(20);
  });

  it("the documents state the one rule in the places an agent reads first", () => {
    const skillMd = read("SKILL.md");
    expect(skillMd).toMatch(/\*\*Explain before you act: one rule\*\*/);
    expect(skillMd).toMatch(/\*Inside the limits the human set:\* there is no approval/);
    expect(skillMd).toMatch(/That go is part of the conversation, not an approval: no code/);
    expect(skillMd).toMatch(/do not come back for anything inside the limits/);
    expect(skillMd).toMatch(/`up activity` tells them what you did/);
    for (const f of ["references/security.md", "references/onboarding.md"]) {
      const t = read(f);
      expect(t, f).toMatch(/Inside the limits there is no approval/);
      expect(t, f).toMatch(/`up activity` tells it/);
    }
    // the code is shown word for word and once more on its own line (N4)
    expect(skillMd).toMatch(/on a line of its own as a code block/);
    expect(skillMd).toMatch(/\n\s+```\n\s+LIMIT K7M-4QX\n\s+```\n/);
    // the two fixed sentences of the pop-up are documented in the skill's own words
    for (const s of ["No answer in the pop-up, so here's a code instead.", "This one always needs a typed code, even with pop-ups on."]) {
      expect(skillMd, s).toContain(s);
      expect(read("references/platforms.md"), s).toContain(s);
    }
  });
});

/** What must never be in something the agent says to the human (M1, S9). */
const MACHINE: [RegExp, string][] = [
  [/\bwei\b/i, "wei"],
  [/\[[a-z][a-z0-9 -]*\]/, "a [verb] tag"],
  [/\b0x[0-9a-fA-F]{8}\b/, "a bare function selector"],
  [/policy\.json|config\.json|audit\.log/, "a file name of the skill"],
  [/\bchain \d+/i, "chain <number>"],
  [/\bchain\(s\)/i, "chain(s)"],
  [/\bLSP6\b/, "LSP6"],
  [/scoped permissions/i, "scoped permissions"],
  [/\bcontroller key\b/i, "controller key"],
  [/\bcontroller address\b/i, "controller address (say: my gas address)"],
  [/\bup [a-z]+ [a-z-]+ --/, "a command"],
];
const plain = (text: string, label: string) => {
  for (const [re, name] of MACHINE) expect(re.test(text) ? `${name} in: ${text.slice(0, 200)}` : undefined, label).toBeUndefined();
};

describe("what the agent is told to say is plain (M1, S9)", () => {
  it("the messages of the onboarding scripts (block quotes)", () => {
    let checked = 0;
    for (const file of ["references/onboarding-ux.md"]) {
      for (const line of read(file).split("\n")) {
        const m = /^\s*>\s?(.*)$/.exec(line);
        if (!m || !m[1].trim() || /^```/.test(m[1].trim())) continue;
        // the sample reply (the code) is the only token that is not a word
        plain(m[1].replace(/`[^`]+`/g, ""), `${file}: ${m[1].slice(0, 60)}`);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(40);
  });

  it("quoted sentences for the human (*\"…\"*) in every document", () => {
    let checked = 0;
    for (const file of DOCS) {
      for (const m of read(file).matchAll(/\*"([^"\n]{12,})"\*/g)) {
        // placeholders such as <address> or 0x… stand for what the agent fills in
        plain(m[1].replace(/<[^>]+>/g, "").replace(/`[^`]+`/g, ""), `${file}: ${m[1].slice(0, 60)}`);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(30);
  });

  it("the \"Tell the human\" column of errors.md, and it quotes the sentences the skill really says", async () => {
    const rows = read("references/errors.md").split("\n").filter((l) => /^\| `[A-Z_0-9]+` \|/.test(l));
    expect(rows.length).toBeGreaterThanOrEqual(25);
    const { failureSay } = await import("../../../src/explain/say.ts");
    const words = { chain: () => "Base", symbol: () => "ETH", tokens: {} } as any;
    /** Every case in which failureSay has a sentence (a test below fails when it gains one that is not listed here). */
    const SAYS: Record<string, (Record<string, unknown> | undefined)[]> = {
      KEY_BOUND_ELSEWHERE: [undefined],
      SIGNER_LOCKED: [undefined],
      NO_SIGNER: [undefined],
      NOT_DEPLOYED: [{ chainId: 8453 }],
      APPROVAL_CODE_INVALID: [{ reason: "expired" }, { reason: "used" }, { reason: "replaced-by-newer" }, { reason: "cleared-after-wrong-attempts" }, { reason: "wrong-kind" }, { reason: "wrong" }],
      APPROVAL_CODE_REQUIRED: [undefined],
      POLICY_DENIED: [{ reason: "X402_SUSPENDED" }],
      RPC_UNAVAILABLE: [undefined],
      NETWORK_ERROR: [undefined],
      RELAYER_ERROR: [undefined],
      SIMULATION_REVERTED: [undefined],
      TX_FAILED: [undefined, { hash: "0x1" }],
    };
    const codes = rows.map((row) => /`([A-Z_0-9]+)`/.exec(row)![1]);
    for (const code of codes) if (!(code in SAYS)) expect(failureSay(code, undefined, words), `${code}: list its sentence in SAYS and in the column`).toBeUndefined();
    for (const code of Object.keys(SAYS)) expect(codes, code).toContain(code);
    for (const row of rows) {
      const cells = row.split(" | ");
      const code = /`([A-Z_0-9]+)`/.exec(cells[0])![1];
      const tell = cells[cells.length - 1].replace(/\s*\|\s*$/, "");
      expect(cells.length, code).toBeGreaterThanOrEqual(4);
      expect(tell.length, `${code}: the column is filled`).toBeGreaterThan(10);
      // the quoted sentences (what is said), not the notes around them
      for (const q of tell.matchAll(/"([^"]{12,})"/g)) plain(q[1], `errors.md ${code}`);
      // where the skill has a fixed sentence, the column quotes it exactly
      for (const details of SAYS[code] ?? []) {
        const say = failureSay(code, details as any, words);
        expect(say, `${code} ${JSON.stringify(details)}`).toBeTruthy();
        expect(tell, `${code} ${JSON.stringify(details)}`).toContain(say!);
      }
    }
  });

  it("the welcome, the onboarding choices, the key sentences and the level words the skill itself writes", () => {
    const ctx = createTestContext({ home: mkdtempSync(join(tmpdir(), "up-doc-")), flags: { json: true, dryRun: false, yes: false } });
    const welcome = welcomeMessage(ctx);
    plain(welcome, "welcome");
    // M6: one voice, no promise that the next line takes back; option 3 is the link; the app link
    expect(welcome).not.toMatch(/you stay in control of what I'm allowed to do/);
    expect(welcome).toMatch(/^I'm ready to set up my own Universal Profile: an account I use to act for you\./);
    expect(welcome).toMatch(/3\. Use a Universal Profile you already have: You open one link from me and tick what I'm allowed to do\./);
    expect(welcome).toMatch(/Good to know: with options 1 and 2 the profile is mine\. I control it and everything you send to it, so only send what you're happy for me to manage\./);
    expect(welcome).toContain("https://universalprofile.app");
    plain(onboardingText(onboardingPaths(ctx)), "onboarding options");
    for (const backend of ["macos-keychain", "linux-systemd-creds", "linux-secret-service", "windows-dpapi", "vm-protected-file", "protected-file"]) plain(plainProtection({ backend } as any), backend);
    expect(plainProtection({ backend: "vm-protected-file" } as any)).not.toMatch(/does not keep it from me/);
    for (const [level, w] of Object.entries(LEVEL_WORDS)) plain(`${w.name}: ${w.means}. Worst case: ${w.worstCase}`, level);
    // S8: the level is "Look only" wherever a human reads it; the option value stays "look"
    expect(LEVEL_NAMES.look).toBe("Look only");
    expect(LEVEL_WORDS.look.name).toBe("Look only");
    for (const f of ["SKILL.md", "references/permissions.md", "references/onboarding-ux.md", "references/onboarding.md", "references/security.md", "CHANGELOG.md"]) {
      expect(read(f).match(/\bLook(?! only\b)(?:,| limits| ceilings| level|\*\*| \(| preset)/g) ?? [], f).toEqual([]);
    }
  });

  it("the documents point to https://universalprofile.app for creating a Universal Profile, and to main or a release for installing", () => {
    for (const f of ["SKILL.md", "references/onboarding.md", "references/onboarding-ux.md"]) expect(read(f), f).toContain("https://universalprofile.app");
    expect(read("README.md")).toMatch(/Install only from the `main` branch or from a release/);
    expect(read("references/platforms.md")).toMatch(/Install only from branch `main` or from a release/);
    expect(readFileSync(join(root, "README.md"), "utf8")).toMatch(/Install only from `main` or from a \[release\]/);
    expect(read("README.md")).toMatch(/## Upgrading from 1\.x\n\n\*\*What you will notice\*\*\n\n- \*"I'll now ask you for a short code instead of a yes for bigger things\. Things you'd already allowed keep working the same way\."\*/);
  });
});

describe("the real sentences of verbs that can be refused offline are plain (the M1 test on what the skill says, not on samples)", () => {
  let home: string;
  let id = 0;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "up-doc-say-"));
    vi.stubEnv("UP_HOME", home);
    vi.stubEnv("UP_SIMULATE", "off");
    vi.stubGlobal("fetch", (async () => { throw new Error("network blocked in this test"); }) as any);
    writeFileSync(paths.policy(home), JSON.stringify(INITIAL_POLICY, null, 2) + "\n", { mode: 0o600 });
    writeFileSync(paths.config(home), JSON.stringify({ version: 1, defaultChain: 42, chains: [42, 8453] }), { mode: 0o600 });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const refuse = async (tool: string, args: object) => ((await handleMcpMessage({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: tool, arguments: args } })) as any).result.structuredContent;

  const A = "0x00000000000000000000000000000000000000A1";
  const CASES: [string, string, object][] = [
    ["raise the daily amount", "up_policy_set", { policy: { maxValuePerDay: { "42": "2000000000000000000" }, maxValuePerTx: { "42": "2000000000000000000" } } }],
    ["lower the day's actions", "up_policy_set", { policy: { maxTxPerDay: 10 } }],
    ["web payments", "up_policy_set", { policy: { x402MaxPerPaymentUSDC: "0.10", x402MonthlyUSDC: "5" } }],
    ["level look", "up_policy_preset", { level: "look" }],
    ["level social", "up_policy_preset", { level: "social" }],
    ["level ask-me", "up_policy_preset", { level: "ask-me" }],
    ["level budget", "up_policy_preset", { level: "budget", "native-per-day": "5lyx" }],
    ["level own-account", "up_policy_preset", { level: "own-account", "native-per-day": "1lyx" }],
    ["default profile", "up_config_set", { key: "default-profile", value: A }],
    ["alias", "up_config_set", { key: "alias", value: `marie=${A}` }],
    ["gateway", "up_config_set", { key: "ipfs-gateway", value: "https://gw.example.org" }],
    ["rpc", "up_chains_rpc_set", { chain: "8453", urls: ["https://bsc-rpc.publicnode.com"] }],
  ];

  it.each(CASES)("%s", async (_name, tool, args) => {
    const r = await refuse(tool, args);
    expect(r.ok, JSON.stringify(r).slice(0, 300)).toBe(false);
    expect(r.error.code, JSON.stringify(r.error).slice(0, 300)).toBe("CONSENT_REQUIRED");
    const say: string = r.error.details.approval.say;
    plain(say.replace(/`[^`]+`/g, ""), tool);
    expect(say).toMatch(/If that's OK, reply `(?:[A-Z]+ )?[2-9A-Z]{3}-[2-9A-Z]{3}` \(it works once, only for this, for 5 minutes\)\.$/);
    // the reply stands alone in details.approval.reply, for the line of its own (N4)
    expect(say).toContain(`\`${r.error.details.approval.reply}\``);
  });

  it("the level sentences name Look only, and a level without own actions does not repeat itself", async () => {
    const look = (await refuse("up_policy_preset", { level: "look" })).error.details.approval.say;
    expect(look).toContain("I'd like to switch to Look only: I can look but never change or send anything. Worst case if I make a mistake: nothing can be moved or signed.");
    const ask = (await refuse("up_policy_preset", { level: "ask-me" })).error.details.approval.say;
    expect(ask).toContain("I'd like to switch to Ask me: I ask you for every action. Worst case if I make a mistake:");
    expect(`${look} ${ask}`).not.toMatch(/I may I ask/);
    const amount = (await refuse("up_policy_set", { policy: { maxValuePerDay: { "42": "2000000000000000000" }, maxValuePerTx: { "42": "2000000000000000000" } } })).error.details.approval.say;
    // the sentence the "Daily amount" step of onboarding-ux.md shows
    expect(amount).toContain("I'd like to change my limits: spend up to 2 LYX a day on LUKSO (was 0 LYX); send at most 2 LYX in one go on LUKSO (was 0 LYX).");
    expect(read("references/onboarding-ux.md")).toContain("I'd like to change my limits: spend up to 2 LYX a day on LUKSO (was 0 LYX); send at most 2 LYX in one go on LUKSO (was 0 LYX).");
    // a real RPC host is named (re-check 2 of D1: host names were hidden when they looked like a code in capitals)
    const rpc = (await refuse("up_chains_rpc_set", { chain: "8453", urls: ["https://bsc-rpc.publicnode.com"] })).error.details.approval.say;
    expect(rpc).toContain("bsc-rpc.publicnode.com");
  });
});

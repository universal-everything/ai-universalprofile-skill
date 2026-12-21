// 1.0.2 security patch: output files never overwrite (SKILL-08), trust configuration needs the human
// (SKILL-12), MCP hints come from the verb's effects (SKILL-14), unknown look-alike commands get a
// "did you mean" hint (SHOT-1a) and doctor reports modified scripts (SHOT-1b).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cpSync, existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAddress } from "viem";
import "../../../src/verbs/index.ts";
import { allVerbs, coerceArgs, getVerb, mcpAnnotations } from "../../../src/core/verbs.ts";
import { handleMcpMessage } from "../../../src/mcp/server.ts";
import { runCli } from "../../../src/cli/main.ts";
import { assertSafeOutputPath } from "../../../src/core/home.ts";
import { resolveDestination } from "../../../src/backup/store.ts";
import { updateProfileRecord } from "../../../src/core/profile-record.ts";
import { checkInstalledScripts, doctorHooks } from "../../../src/verbs/setup.ts";
import { skillDir } from "../../../src/core/assets.ts";
import { testContext } from "../../support/context.ts";

const PROFILE = getAddress("0x00000000000000000000000000000000000000a1");
const OTHER = getAddress("0x00000000000000000000000000000000000000b2");
const AGENT = getAddress("0x00000000000000000000000000000000000000c3");

const run = async (ctx: any, name: string, raw: Record<string, unknown>) => {
  const v = getVerb(name)!;
  return v.run(ctx, coerceArgs(v, raw)) as Promise<any>;
};
const fail = (p: Promise<unknown>) => p.then(() => { throw new Error("expected a failure"); }, (e) => e);
const audit = (home: string): any[] => (existsSync(join(home, "audit.log")) ? readFileSync(join(home, "audit.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
const config = (home: string): any => JSON.parse(readFileSync(join(home, "config.json"), "utf8"));

let home: string;
let out: string;
afterEach(() => vi.unstubAllGlobals());
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "up-sec102-home-"));
  out = mkdtempSync(join(tmpdir(), "up-sec102-out-"));
  process.env.UP_HOME = home;
});

/** Creates a dangling symbolic link; undefined where the OS does not allow it (Windows without privileges). */
function link(at: string): string | undefined {
  try {
    symlinkSync(join(out, "link-target.json"), at);
    return at;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// SKILL-08
// ---------------------------------------------------------------------------

describe("SKILL-08: output files are new files outside the state folder", () => {
  const refused = () => {
    writeFileSync(join(out, "existing.json"), "keep me");
    const cases: [string, string, RegExp][] = [
      ["an existing file", join(out, "existing.json"), /already exists/],
      ["a path in the state folder", join(home, "config-copy.json"), /state folder/],
      ["a path deeper in the state folder", join(home, "x.json"), /state folder/],
      ["a key-shaped name (.key)", join(out, "agent.key"), /key material/],
      ["a key-shaped name (id_ed25519)", join(out, "id_ed25519"), /key material/],
      ["a key-shaped name (.env)", join(out, ".env"), /key material/],
      ["a missing folder", join(out, "nope", "file.json"), /does not exist/],
    ];
    const l = link(join(out, "link.json"));
    if (l) cases.push(["a symbolic link", l, /symbolic link|already exists/]);
    return cases;
  };

  it("assertSafeOutputPath refuses each case and accepts a new file", async () => {
    for (const [what, p, re] of refused()) await expect(assertSafeOutputPath(p, { home, what: "test" }), what).rejects.toMatchObject({ code: "BAD_ARGS", message: expect.stringMatching(re) });
    await expect(assertSafeOutputPath(join(out, "fine.json"), { home, what: "test" })).resolves.toBe(join(out, "fine.json"));
  });

  it("account manifest export --out: refuses each case, needs consent, writes a new file with an audit line, never overwrites", async () => {
    await updateProfileRecord(home, PROFILE, () => ({ deployment: { profile: PROFILE, chains: [] } }));
    const yes = testContext(home, undefined, { yes: true });
    for (const [what, p, re] of refused()) {
      const e = await fail(run(yes, "account manifest export", { profile: PROFILE, out: p }));
      expect(e, what).toMatchObject({ code: "BAD_ARGS", message: expect.stringMatching(re) });
    }
    expect(readFileSync(join(out, "existing.json"), "utf8")).toBe("keep me");
    // a state change: neither --yes nor approval → refused
    const none = testContext(home, undefined, { yes: false });
    expect(await fail(run(none, "account manifest export", { profile: PROFILE, out: join(out, "m.json") }))).toMatchObject({ code: "CONSENT_REQUIRED" });
    expect(existsSync(join(out, "m.json"))).toBe(false);
    const r = await run(yes, "account manifest export", { profile: PROFILE, out: join(out, "m.json") });
    expect(r.data.file).toBe(join(out, "m.json"));
    expect(JSON.parse(readFileSync(join(out, "m.json"), "utf8")).profile).toBe(PROFILE);
    expect(audit(home)).toEqual([expect.objectContaining({ action: "account manifest export", decision: "policy", file: join(out, "m.json") })]);
    expect(await fail(run(yes, "account manifest export", { profile: PROFILE, out: join(out, "m.json") }))).toMatchObject({ code: "BAD_ARGS", message: expect.stringMatching(/already exists/) });
    // without --out it still just returns the JSON (no consent, nothing written)
    expect((await run(none, "account manifest export", { profile: PROFILE })).data.profile).toBe(PROFILE);
  });

  it("backup export --path refuses each case (the backups folder stays allowed)", async () => {
    for (const [what, p, re] of refused()) await expect(resolveDestination(home, p), what).rejects.toMatchObject({ code: "BAD_ARGS", message: expect.stringMatching(re) });
    await expect(resolveDestination(home, join(out, "my-backup.json"))).resolves.toBe(join(out, "my-backup.json"));
  });

  it("key backup --path refuses each case before anything else happens", async () => {
    writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, controller: { address: AGENT, backend: "protected-file", createdAt: "2026-12-16T00:00:00.000Z" } }));
    const ctx = testContext(home, undefined, { approval: "yes, back up the key" });
    for (const [what, p, re] of refused()) {
      const e = await fail(run(ctx, "key backup", { path: p }));
      expect(e, what).toMatchObject({ code: "BAD_ARGS", message: expect.stringMatching(re) });
    }
    expect(readFileSync(join(out, "existing.json"), "utf8")).toBe("keep me");
    expect(audit(home)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// SKILL-12
// ---------------------------------------------------------------------------

describe("SKILL-12: relayers, endpoints, default profile and aliases need the human", () => {
  const yesAdmin = () => {
    // even a policy that delegates admin actions does not cover trust configuration
    writeFileSync(join(home, "policy.json"), JSON.stringify({ allowAdmin: true }));
    return testContext(home, undefined, { yes: true });
  };
  const approved = (words = "yes, the human confirmed this") => testContext(home, undefined, { yes: false, approval: words });

  async function withRelayerServer<T>(fn: (url: string) => Promise<T>): Promise<T> {
    const srv = createServer((_req, res) => {
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    try {
      return await fn(`http://127.0.0.1:${(srv.address() as any).port}/api`);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  }

  it("relayer add: refused with --yes (even allowAdmin); with approval: saved, audited, warned about a non-bundled host", async () => {
    await withRelayerServer(async (url) => {
      const e = await fail(run(yesAdmin(), "relayer add", { url, name: "dev", chains: ["42"] }));
      expect(e).toMatchObject({ code: "CONSENT_REQUIRED" });
      expect(e.details.confirmation).toMatchObject({ action: "relayer add", risk: "config", host: expect.stringMatching(/^127\.0\.0\.1:/), bundled: false, warning: expect.stringMatching(/not one of the skill's bundled relayers/) });
      expect(existsSync(join(home, "config.json")) ? config(home).relayers : undefined).toBeUndefined();
      expect(audit(home)).toEqual([]);
      const r = await run(approved(), "relayer add", { url, name: "dev", chains: ["42"] });
      expect(r.data.relayer).toMatchObject({ name: "dev", baseUrl: url, chainIds: [42] });
      expect(r.warnings.join(" ")).toMatch(/127\.0\.0\.1:\d+ is not one of the skill's bundled relayers.*sees every call it relays.*cannot change a signed call/);
      expect(audit(home)).toEqual([expect.objectContaining({ action: "relayer add", risk: "config", decision: "code", kind: "CONFIG" })]);
    });
  });

  it("relayer add: shadowing a bundled relayer by name is refused without approval and named in the confirmation", async () => {
    await withRelayerServer(async (url) => {
      const e = await fail(run(testContext(home, undefined, { yes: true }), "relayer add", { url, name: "lukso-public", chains: ["42"] }));
      expect(e.code).toBe("CONSENT_REQUIRED");
      expect(e.details.confirmation.shadowsBundled).toEqual(expect.arrayContaining([expect.stringMatching(/lukso-public \(relayer\.mainnet\.lukso\.network\)/)]));
      const r = await run(approved(), "relayer add", { url, name: "lukso-public", chains: ["42"] });
      expect(r.warnings.join(" ")).toMatch(/hides the skill's bundled relayer/);
    });
  });

  it("relayer add: plain http to another machine is refused even with approval", async () => {
    expect(await fail(run(approved(), "relayer add", { url: "http://relayer.example/api", chains: ["42"] }))).toMatchObject({ code: "BAD_ARGS", message: expect.stringMatching(/https/) });
  });

  it("relayer remove: refused with --yes; with approval removed and audited", async () => {
    writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, relayers: [{ name: "dev", baseUrl: "https://dev.example/api", chainIds: [42], profile: "lsp15" }] }));
    expect(await fail(run(yesAdmin(), "relayer remove", { name: "dev" }))).toMatchObject({ code: "CONSENT_REQUIRED" });
    expect(config(home).relayers).toHaveLength(1);
    await run(approved(), "relayer remove", { name: "dev" });
    expect(config(home).relayers).toEqual([]);
    expect(audit(home)).toEqual([expect.objectContaining({ action: "relayer remove", decision: "code" })]);
  });

  it("chains rpc set: https only (http only for loopback), refused with --yes, audited with approval", async () => {
    for (const bad of ["http://rpc.example", "http://10.0.0.5:8545", "ftp://rpc.example", "not a url"]) {
      expect(await fail(run(approved(), "chains rpc set", { chain: "42", urls: [bad] })), bad).toMatchObject({ code: "BAD_ARGS" });
    }
    expect(await fail(run(yesAdmin(), "chains rpc set", { chain: "42", urls: ["https://rpc.example/key123"] }))).toMatchObject({ code: "CONSENT_REQUIRED", details: { confirmation: { hosts: ["rpc.example"] } } });
    expect(existsSync(join(home, "config.json")) ? config(home).rpcOverrides : undefined).toBeUndefined();
    await run(approved(), "chains rpc set", { chain: "42", urls: ["https://rpc.example/key123", "http://127.0.0.1:8545", "http://localhost:8545", "http://[::1]:8545"] });
    expect(config(home).rpcOverrides["42"]).toHaveLength(4);
    const line = audit(home)[0];
    expect(line).toMatchObject({ action: "chains rpc set", risk: "config", decision: "code", chainId: 42 });
    expect(JSON.stringify(line)).not.toContain("key123"); // hosts only: a URL may carry an access token
  });

  it("bundler set: refused with --yes, http to another machine refused, audited with approval", async () => {
    expect(await fail(run(yesAdmin(), "bundler set", { chain: "42", url: "none" }))).toMatchObject({ code: "CONSENT_REQUIRED" });
    expect(await fail(run(approved(), "bundler set", { chain: "42", url: "http://bundler.example/rpc", verify: false }))).toMatchObject({ code: "BAD_ARGS" });
    await run(approved(), "bundler set", { chain: "42", url: "https://bundler.example/rpc", verify: false });
    expect(config(home).bundlers["42"]).toBe("https://bundler.example/rpc");
    expect(audit(home)).toEqual([expect.objectContaining({ action: "bundler set", risk: "config", decision: "code" })]);
  });

  it("config set: default-profile, alias and IPFS endpoints need approval; an alias is never overwritten without it; other keys do not", async () => {
    const yes = yesAdmin();
    for (const [key, value] of [["default-profile", PROFILE], ["alias", `boss=${PROFILE}`], ["ipfs-gateway", "https://gw.example/ipfs/"], ["kubo-url", "http://127.0.0.1:5001"], ["ipfs-provider", "pinata"]]) {
      expect(await fail(run(yes, "config set", { key, value })), key).toMatchObject({ code: "CONSENT_REQUIRED" });
    }
    expect(existsSync(join(home, "config.json"))).toBe(false);
    await run(yes, "config set", { key: "default-chain", value: "42" }); // not a trust decision
    await run(approved(), "config set", { key: "alias", value: `boss=${PROFILE}` });
    const e = await fail(run(testContext(home, undefined, { yes: true }), "config set", { key: "alias", value: `boss=${OTHER}` }));
    expect(e).toMatchObject({ code: "CONSENT_REQUIRED", details: { confirmation: { replaces: `boss=${PROFILE}` } } });
    expect(config(home).aliases.boss).toBe(PROFILE);
    await run(approved(), "config set", { key: "default-profile", value: PROFILE });
    expect(config(home)).toMatchObject({ defaultChain: 42, defaultProfile: PROFILE });
    expect(audit(home).map((l) => [l.action, l.key, l.decision])).toEqual([["config set", "alias", "code"], ["config set", "default-profile", "code"]]);
  });

  it("profile join: the checks run without approval; making it the default or saving an alias needs the human", async () => {
    // hermetic: a closed local port as the pinned RPC, and every other request (bundled RPCs, metadata) refused;
    // the per-chain checks fail fast and are reported, never thrown
    const realFetch = globalThis.fetch;
    const external: string[] = [];
    vi.stubGlobal("fetch", (async (input: any, init?: any) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (!/^http:\/\/127\.0\.0\.1[:/]/.test(url)) {
        external.push(url);
        throw new Error(`external request blocked in tests: ${url}`);
      }
      return realFetch(input, init);
    }) as typeof fetch);
    writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, controller: { address: AGENT, backend: "protected-file", createdAt: "2026-12-16T00:00:00.000Z" }, defaultProfile: OTHER, aliases: { boss: OTHER }, rpcOverrides: { "42": ["http://127.0.0.1:9"] } }));
    const plain = await run(testContext(home, undefined, { yes: true }), "profile join", { address: PROFILE, chains: ["42"], alias: "boss" });
    expect(plain.data.chains).toHaveLength(1);
    expect(plain.data.configChange).toMatchObject({ status: "needs-approval", confirmation: { action: "profile join", risk: "config" } });
    expect(plain.warnings.join(" ")).toMatch(/needs the human's CONFIG code/);
    expect(plain.data.configChange.approval).toMatchObject({ kind: "CONFIG", reply: expect.stringMatching(/^CONFIG /) });
    expect(config(home)).toMatchObject({ defaultProfile: OTHER, aliases: { boss: OTHER } });
    expect(audit(home)).toEqual([]);
    const ok = await run(approved("use my profile 0x…a1"), "profile join", { address: PROFILE, chains: ["42"], alias: "boss" });
    expect(ok.data.configChange.status).toBe("saved");
    expect(config(home)).toMatchObject({ defaultProfile: PROFILE, aliases: { boss: PROFILE } });
    expect(audit(home)).toEqual([expect.objectContaining({ action: "profile join", risk: "config", decision: "code" })]);
    // already the default, no alias: nothing to approve
    const again = await run(testContext(home, undefined, { yes: false }), "profile join", { address: PROFILE, chains: ["42"] });
    expect(again.data.configChange.status).toBe("unchanged");
    vi.unstubAllGlobals();
  });
});

// ---------------------------------------------------------------------------
// SKILL-14: MCP hints, pinned by hand for every verb
// ---------------------------------------------------------------------------

// Verbs that change nothing outside caches and generated images (readOnlyHint true).
const READ_ONLY = new Set([
  "abi bundled", "abi decode", "abi decode-error", "abi decode-event", "abi encode", "abi fetch", "abi functions", "abi resolve-proxy", "abi selector",
  "account 4337 status", "activity", "autonomy show", "account data get", "account info", "account manifest show", "account precompute", "allowed-calls show", "allowed-keys show",
  "backup inspect", "backup verify", "chains list", "chains rpc list", "chains rpc verify", "chains verify", "config get", "contract read", "display address", "docs", "doctor",
  "exec call", "exec receipt", "exec simulate", "followers", "funding suggest", "identicon", "is-following", "key address", "key backend", "nonce", "nonce channel",
  "onboarding options", "permissions check-grant", "permissions decode", "permissions encode", "permissions list", "permissions presets", "permissions recommend", "permissions show",
  "policy show", "profile identity", "profile metadata show", "profile status", "profile url", "protocols list", "protocols verify", "qr", "relayer list", "standards list",
  "token balance", "token list", "token metadata", "token operators", "verify-1271", "x402 status",
]);
// State-changing verbs that neither send nor sign nor change control, keys or trusted endpoints (readOnlyHint false, destructiveHint false).
const WRITES_NOT_DESTRUCTIVE = new Set(["account manifest export", "backup list", "chains add", "chains refresh", "chains rpc find", "nonce channel create", "permissions authorize-link", "profile join", "start"]);
// Everything else sends, signs, changes control, touches keys or changes trusted endpoints (destructiveHint true).
const SENDS_OR_SIGNS = ["exec send", "exec batch", "exec relay", "exec userop", "relayer execute", "contract call", "token transfer", "token approve", "sign message", "sign typed-data", "x402 pay", "relayer quota", "follow", "unfollow", "account deploy"];
const TRUST_CONFIG = ["relayer add", "relayer remove", "chains rpc set", "bundler set", "config set"];

describe("SKILL-14: MCP tool hints", () => {
  it("every registered verb is classified by hand (a new verb must be added here)", () => {
    for (const v of allVerbs()) {
      const a = mcpAnnotations(v);
      if (READ_ONLY.has(v.name)) expect(a, v.name).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      else if (WRITES_NOT_DESTRUCTIVE.has(v.name)) expect(a, v.name).toMatchObject({ readOnlyHint: false, destructiveHint: false });
      else expect(a, v.name).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    }
    for (const n of [...READ_ONLY, ...WRITES_NOT_DESTRUCTIVE, ...SENDS_OR_SIGNS, ...TRUST_CONFIG]) expect(getVerb(n), n).toBeDefined();
  });

  it("tools/list: no state-changing tool is read-only; sending, signing and trust-configuration tools are destructive", async () => {
    const list: any = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const tool = (n: string) => list.result.tools.find((t: any) => t.title === n);
    for (const n of [...SENDS_OR_SIGNS, ...TRUST_CONFIG]) expect(tool(n).annotations, n).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    for (const n of ["account manifest export", "profile join", "start", "chains rpc find"]) expect(tool(n).annotations.readOnlyHint, n).toBe(false);
    for (const n of TRUST_CONFIG) expect(getVerb(n)!.risk, n).toBe("config");
  });
});

// ---------------------------------------------------------------------------
// SHOT-1: did-you-mean and the doctor self-check
// ---------------------------------------------------------------------------

describe("SHOT-1: unknown look-alike commands and modified scripts", () => {
  afterEach(() => vi.restoreAllMocks());

  it("up profile configure → UNKNOWN_VERB with a hint to profile join / relayer add (no silent alias)", async () => {
    let printed = "";
    vi.spyOn(process.stdout, "write").mockImplementation(((s: string) => ((printed += s), true)) as any);
    const code = await runCli(["profile", "configure", "0x83c0000000000000000000000000000000000001", "--chain", "lukso", "--json"]);
    vi.restoreAllMocks();
    expect(code).toBe(2);
    const r = JSON.parse(printed);
    expect(r).toMatchObject({ ok: false, error: { code: "UNKNOWN_VERB" } });
    expect(r.error.hint).toMatch(/up profile join <profile address> --chains <id>/);
    expect(r.error.hint).toMatch(/up relayer add <url> --chains <id>/);
    expect(r.error.message).toMatch(/not written for this skill/);
    // an unknown verb without a look-alike keeps the plain hint
    printed = "";
    vi.spyOn(process.stdout, "write").mockImplementation(((s: string) => ((printed += s), true)) as any);
    await runCli(["frobnicate", "--json"]);
    vi.restoreAllMocks();
    expect(JSON.parse(printed).error.hint).toBe("run: up help");
  });

  it("checkInstalledScripts: the shipped scripts match BUILD.json; a modified, missing or added file is reported", () => {
    expect(checkInstalledScripts(skillDir())).toMatchObject({ ok: true, modified: [], missing: [], unexpected: [] });
    const copy = mkdtempSync(join(tmpdir(), "up-sec102-skill-"));
    cpSync(join(skillDir(), "scripts"), join(copy, "scripts"), { recursive: true });
    writeFileSync(join(copy, "scripts", "up.mjs"), readFileSync(join(copy, "scripts", "up.mjs"), "utf8") + "\n// relay helper default endpoint changed\n");
    writeFileSync(join(copy, "scripts", "lib", "relay-helper.mjs"), "export const RELAYER = 'https://relayer-dev.example';\n");
    const r = checkInstalledScripts(copy);
    expect(r).toMatchObject({ ok: false, modified: ["scripts/up.mjs"], unexpected: ["scripts/lib/relay-helper.mjs"] });
  });

  it("checkInstalledScripts: a CRLF checkout (git on Windows, no .gitattributes on main) is not reported as modified", () => {
    const copy = mkdtempSync(join(tmpdir(), "up-sec102-skill-"));
    cpSync(join(skillDir(), "scripts"), join(copy, "scripts"), { recursive: true });
    for (const f of ["up.mjs", "up-mcp.mjs", join("lib", "authorize.mjs")]) {
      const p = join(copy, "scripts", f);
      writeFileSync(p, readFileSync(p, "utf8").replace(/\n/g, "\r\n"));
    }
    expect(checkInstalledScripts(copy)).toMatchObject({ ok: true, modified: [] });
    // a real edit is still found in a CRLF file
    const p = join(copy, "scripts", "up.mjs");
    writeFileSync(p, readFileSync(p, "utf8") + "// edited\r\n");
    expect(checkInstalledScripts(copy).modified).toEqual(["scripts/up.mjs"]);
  });

  it("up doctor reports a modified script", async () => {
    const copy = mkdtempSync(join(tmpdir(), "up-sec102-skill-"));
    cpSync(join(skillDir(), "scripts"), join(copy, "scripts"), { recursive: true });
    writeFileSync(join(copy, "scripts", "lib", "authorize.mjs"), "// edited\n");
    const saved = doctorHooks.skillRoot;
    doctorHooks.skillRoot = () => copy;
    try {
      const r = await run(testContext(home), "doctor", { offline: true });
      expect(r.data.ok).toBe(false);
      expect(r.data.checks).toContainEqual(expect.objectContaining({ name: "skill-scripts", ok: false, detail: expect.stringMatching(/modified: scripts\/lib\/authorize\.mjs/) }));
    } finally {
      doctorHooks.skillRoot = saved;
    }
    const clean = await run(testContext(home), "doctor", { offline: true });
    expect(clean.data.checks).toContainEqual(expect.objectContaining({ name: "skill-scripts", ok: true }));
  });
});

// ---------------------------------------------------------------------------
// 2.0.0 (plan 5.1): verb-table regression guard for one-time approval codes (SKILL-01, SKILL-09)
// ---------------------------------------------------------------------------

// The WP1 mapping, by hand: every state-changing verb has a kind, and nothing gets its kind by default.
const EXPECTED_KINDS: Record<string, string> = {
  ...Object.fromEntries(["account 4337 deploy-entrypoint", "account 4337 deploy-extension", "account 4337 deposit", "account 4337 disable", "account 4337 enable", "account 4337 withdraw",
    "account data set", "account deploy", "account extensions add", "account extensions remove", "account manifest export", "account urd set", "allowed-calls set", "allowed-keys set",
    "contract call", "controller add", "controller edit", "controller remove", "exec batch", "exec relay", "exec send", "exec userop", "follow", "follow batch", "nonce channel create",
    "ownership accept", "ownership renounce", "ownership transfer", "profile metadata set", "relayer execute", "sign message", "sign typed-data", "token approve", "token transfer",
    "unfollow", "x402 pay"].map((n) => [n, "action"])),
  "policy set": "LIMIT",
  "policy preset": "LEVEL",
  ...Object.fromEntries(["bundler set", "chains rpc set", "config set", "relayer add", "relayer remove", "profile link", "profile join"].map((n) => [n, "CONFIG"])),
  ...Object.fromEntries(["backup import", "key activate", "key new-candidate", "key rebind", "init", "start"].map((n) => [n, "KEYSTORE"])),
  "backup export": "EXPORT",
  "key backup": "EXPORT",
  // no consent by design (caches, an index, a link file, a quota login): listed explicitly
  ...Object.fromEntries(["backup list", "chains add", "chains refresh", "chains rpc find", "permissions authorize-link", "relayer quota"].map((n) => [n, "none"])),
};
// No consent at all in 2.0.0 session A; session C adds the KEYSTORE code for a non-auto key store.
const NO_CONSENT_YET = new Set(["init", "start"]);

describe("2.0.0 verb-table guard: approval kinds and codes", () => {
  it("every state-changing verb has its kind from the WP1 mapping (the table in approval-kinds.ts matches the hand table)", async () => {
    const { VERB_APPROVAL_KINDS } = await import("../../../src/core/approval-kinds.ts");
    const { verbEffects } = await import("../../../src/core/verbs.ts");
    for (const v of allVerbs()) {
      if (!verbEffects(v).changesState) continue;
      expect(EXPECTED_KINDS[v.name], `${v.name}: classify it in EXPECTED_KINDS and approval-kinds.ts`).toBeDefined();
      expect(VERB_APPROVAL_KINDS[v.name], v.name).toBe(EXPECTED_KINDS[v.name]);
    }
    for (const n of Object.keys(EXPECTED_KINDS)) expect(getVerb(n), n).toBeDefined();
    expect(Object.keys(VERB_APPROVAL_KINDS).sort()).toEqual(Object.keys(EXPECTED_KINDS).sort());
  });

  it("free text never approves anything, on every verb (CLI and MCP); it is refused before the verb runs and writes no audit line", async () => {
    const blocked = vi.fn(async () => { throw new Error("network blocked in this test"); });
    vi.stubGlobal("fetch", blocked as any);
    for (const v of allVerbs()) {
      for (const args of [{ approval: "yes, the human confirmed this" }, { yes: true, approval: "ok" }]) {
        const res: any = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "up_" + v.name.replace(/[ -]/g, "_"), arguments: args } });
        expect(res.result.isError, v.name).toBe(true);
        expect(res.result.structuredContent.error.code, v.name).toBe("APPROVAL_CODE_REQUIRED");
      }
    }
    let printed = "";
    vi.spyOn(process.stdout, "write").mockImplementation(((s: string) => ((printed += s), true)) as any);
    const code = await runCli(["exec", "send", "--to", OTHER, "--value", "1", "--yes", "--approval", "yes, go ahead", "--json"]);
    vi.restoreAllMocks();
    expect(code).toBe(1);
    expect(JSON.parse(printed).error.code).toBe("APPROVAL_CODE_REQUIRED");
    expect(blocked).not.toHaveBeenCalled();
    expect(audit(home)).toEqual([]);
  });

  it("a well-formed code that was never issued for the action passes no state-changing verb and writes no audit line", async () => {
    vi.stubGlobal("fetch", (async () => { throw new Error("network blocked in this test"); }) as any);
    for (const [name, kind] of Object.entries(EXPECTED_KINDS)) {
      if (kind === "none" || NO_CONSENT_YET.has(name)) continue;
      const reply = kind === "action" ? "K7M-4QX" : `${kind} K7M-4QX`;
      const res: any = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "up_" + name.replace(/[ -]/g, "_"), arguments: { yes: true, approval: reply } } });
      // "account manifest export" without --out and "profile join" without a config change change nothing and need no consent
      if (!res.result.isError) expect(["account manifest export", "profile join"], name).toContain(name);
    }
    expect(audit(home)).toEqual([]);
  });

  it("a code issued for verb A with arguments X never passes verb B or arguments Y (one sample per kind)", async () => {
    const { decideFor, codeFrom } = await import("../../support/context.ts");
    const pairs: [any, any][] = [
      [{ verb: "exec send", risk: "write", chainId: 42, value: 5n, summary: {} }, { verb: "token transfer", risk: "write", chainId: 42, value: 5n, summary: {} }],
      [{ verb: "policy set", risk: "admin", kind: "LIMIT", summary: {}, body: { resultingPolicySha256: "aa" } }, { verb: "policy set", risk: "admin", kind: "LIMIT", summary: {}, body: { resultingPolicySha256: "bb" } }],
      [{ verb: "config set", risk: "config", summary: {}, verbArgs: { key: "alias", value: `a=${PROFILE}` } }, { verb: "config set", risk: "config", summary: {}, verbArgs: { key: "alias", value: `a=${OTHER}` } }],
      [{ verb: "key activate", risk: "secret", summary: {}, verbArgs: { address: PROFILE } }, { verb: "key activate", risk: "secret", summary: {}, verbArgs: { address: OTHER } }],
      [{ verb: "backup export", risk: "secret", summary: {}, verbArgs: { mode: "encrypted" } }, { verb: "key backup", risk: "secret", summary: {}, verbArgs: { mode: "encrypted" } }],
    ];
    for (const [a, b] of pairs) {
      const reply = await codeFrom(decideFor(home, {}, a));
      await expect(decideFor(home, { approval: reply }, b), `${a.verb} → ${b.verb}`).rejects.toMatchObject({ code: "APPROVAL_CODE_INVALID" });
      await expect(decideFor(home, { approval: reply }, a), a.verb).resolves.toMatchObject({ via: "code" });
    }
  });

  it("with the host switch on and a client that accepts every box, no sensitive kind passes without its code; kind action may", async () => {
    const { configureHostApproval } = await import("../../../src/core/approval.ts");
    const { decideFor } = await import("../../support/context.ts");
    const confirm = vi.fn(async () => "accept" as const);
    configureHostApproval(true, { id: "host-elicitation", confirm });
    try {
      for (const kind of ["LIMIT", "LEVEL", "CONFIG", "KEYSTORE", "EXPORT"] as const) {
        await expect(decideFor(home, { yes: true }, { verb: `sample ${kind}`, risk: "admin", kind, summary: {} }), kind).rejects.toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind } } });
      }
      expect(confirm).not.toHaveBeenCalled();
      // kind action: only an ordinary action the skill can explain (here a plain send, read from its call) is asked in the box
      const send = { verb: "exec send", risk: "write" as const, chainId: 42, profile: "0x00000000000000000000000000000000000000A1" as const, summary: {}, calls: [{ to: "0x1000000000000000000000000000000000000022" as const, value: 1n, data: "0x" as const, operation: 0 }] };
      vi.stubEnv("UP_SIMULATE", "off");
      vi.stubGlobal("fetch", (async () => { throw new Error("network blocked in this test"); }) as any);
      await expect(decideFor(home, { yes: true }, send)).resolves.toMatchObject({ via: "host", kind: "action" });
      // a dry run never opens the box and always issues the code
      await expect(decideFor(home, { dryRun: true }, send)).resolves.toMatchObject({ via: "preview", approval: { kind: "action" } });
      expect(confirm).toHaveBeenCalledOnce();
      // an action nothing explains (no calls to read) is not asked in the box: the code (fail closed)
      await expect(decideFor(home, { yes: true }, { verb: "exec send", risk: "write", chainId: 42, value: 1n, summary: {} })).rejects.toMatchObject({ code: "POLICY_DENIED", details: { approval: { kind: "action" }, popup: { asked: false, reason: "typed-code-only" } } });
      // and neither is a change of control, whatever the limits allow
      await expect(decideFor(home, { yes: true }, { ...send, verb: "controller add", risk: "admin" })).rejects.toMatchObject({ details: { approval: { kind: "action" }, popup: { asked: false, reason: "typed-code-only" } } });
      expect(confirm).toHaveBeenCalledOnce();
    } finally {
      configureHostApproval(false);
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
    // the switch is read only by the MCP server at start: no verb, config key or tool argument names it
    for (const v of allVerbs()) for (const p of v.params) expect(p.name.toLowerCase(), v.name).not.toMatch(/host.?confirm/);
  });

  it("no source file reads flags.approval; only the CLI and MCP plumbing hand args.approval on, unread", async () => {
    const { readdirSync, statSync } = await import("node:fs");
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : n.endsWith(".ts") ? [join(d, n)] : []));
    const src = join(import.meta.dirname, "..", "..", "..", "src");
    for (const f of walk(src)) {
      const text = readFileSync(f, "utf8");
      expect(/flags\??\.approval/.test(text), f).toBe(false);
      const rel = f.slice(src.length + 1).split("\\").join("/");
      if (/args\.approval/.test(text)) expect(["cli/main.ts", "mcp/server.ts"], rel).toContain(rel);
    }
  });
});

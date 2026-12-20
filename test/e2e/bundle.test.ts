// End-to-end: drives the BUILT, shipped bundle (skills/universal-profile/scripts/*.mjs)
// as separate processes — exactly how an agent uses the skill — against the
// local chain (canonical LSP stack at mainnet addresses). Covers journey J1
// (agent-first, self-funded) and the generic "anything as the profile" surface,
// plus the stdio MCP server. Requires `npm run build` first.
import { describe, expect, it, beforeAll } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { concat, encodeAbiParameters, encodeFunctionData, parseAbi, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { getHarness, fixture, type Harness } from "../chain/harness.ts";

const root = join(import.meta.dirname, "..", "..");
const scripts = join(root, "skills", "universal-profile", "scripts");
const VERSION = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;

let h: Harness;
let home: string;
// the release bundle has no in-memory test store (WP4 F6): the agent's key is a protected file in this test's own
// temporary UP_HOME, created by init and funded afterwards
let controller: Address;
let env: NodeJS.ProcessEnv;

type UpOut = { ok: boolean; data: any; error?: any; raw: string; code: number | null };

/**
 * Runs `up`. `--approval "<words>"` stands for "the human approves this": the command runs first without it, the
 * refusal's one-time code (details.approval.reply) is what the human types, and the command runs again with it,
 * in a new process each time (2.0.0: refuse → code → pass, across processes).
 */
async function up(args: string[], extraEnv: NodeJS.ProcessEnv = {}): Promise<UpOut> {
  const i = args.indexOf("--approval");
  if (i < 0 || /^\s*([A-Z]+\s+)?[2-9A-HJKMNP-TV-Z]{3}-?[2-9A-HJKMNP-TV-Z]{3}\s*$/i.test(args[i + 1] ?? "")) return upOnce(args, extraEnv);
  // the agent's own --yes covers what is inside the limits; above them the refusal carries the code
  const without = [...args.slice(0, i), ...args.slice(i + 2), ...(args.includes("--yes") ? [] : ["--yes"])];
  const first = await upOnce(without, extraEnv);
  const reply = first.error?.details?.approval?.reply;
  if (first.ok || !reply) return first;
  return upOnce([...without, "--approval", reply], extraEnv);
}

async function upOnce(args: string[], extraEnv: NodeJS.ProcessEnv = {}): Promise<UpOut> {
  // async spawn: the local chain's RPC server lives in this process and must keep serving
  const child = spawn(process.execPath, [join(scripts, "up.mjs"), ...args, "--json"], { env: { ...env, ...extraEnv } });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const code: number | null = await new Promise((r) => child.on("close", r));
  let parsed: any;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error(`non-JSON output for up ${args.join(" ")}:\n${stdout}\n${stderr}`);
  }
  return { ok: parsed.ok, data: parsed.data, error: parsed.error, raw: stdout, code };
}

describe("shipped bundle end-to-end (CLI + MCP processes)", () => {
  beforeAll(async () => {
    expect(existsSync(join(scripts, "up.mjs")), "run npm run build first").toBe(true);
    h = await getHarness();
    home = h.newHome();
    env = { ...process.env, UP_HOME: home, UP_RPC_ALLOW_STALE: "1", UP_POLL_MS: "50", NODE_NO_WARNINGS: "1" };
    delete env.UP_TEST_EPHEMERAL_KEY;
  });

  let profile: Address;
  let keyManager: Address;

  it("reports the version of package.json (CLI --version and MCP serverInfo below)", () => {
    expect(execFileSync(process.execPath, [join(scripts, "up.mjs"), "--version"], { env, encoding: "utf8" }).trim()).toBe(VERSION);
  });

  it("doctor + init create the controller without revealing the key", async () => {
    const d = await up(["doctor", "--offline"]);
    expect(d.data.checks.find((c: any) => c.name === "node").ok).toBe(true);
    // the shipped bundle has no memory store
    const memory = await up(["init", "--backend", "memory"]);
    expect(memory.ok).toBe(false);
    for (const f of readdirSync(scripts, { recursive: true, encoding: "utf8" }).filter((n) => n.endsWith(".mjs"))) expect(readFileSync(join(scripts, f), "utf8"), f).not.toContain("UP_TEST_EPHEMERAL_KEY");
    // a store other than auto is the human's choice: refused with a KEYSTORE code, then created with it
    const init = await up(["init", "--backend", "protected-file", "--approval", "keep my key in a private file"]);
    expect(init.ok, init.raw).toBe(true);
    controller = init.data.address;
    const keyFile = readdirSync(join(home, "keys")).find((f) => f.toLowerCase().startsWith(controller.toLowerCase().slice(2)) || f.toLowerCase().includes(controller.toLowerCase()));
    expect(keyFile, readdirSync(join(home, "keys")).join(", ")).toBeTruthy();
    const secret = readFileSync(join(home, "keys", keyFile!), "utf8").trim().replace(/^0x/, "").toLowerCase();
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(init.raw.toLowerCase()).not.toContain(secret);
    expect(statSync(join(home, "config.json")).mode & 0o777).toBe(0o600);
    await h.fund(controller, 10n ** 20n);
  });

  it("J1: precompute candidates, show them with identicon + QR, deploy the chosen one at the precomputed address", async () => {
    const pre = await up(["account", "precompute", "--count", "3", "--seed", "0x" + "11".repeat(32)]);
    expect(pre.ok, pre.raw).toBe(true);
    const candidates = pre.data.candidates ?? pre.data;
    expect(candidates.length).toBe(3);
    const chosen = candidates[1];
    const shown = await up(["display", "address", chosen.address ?? chosen.profile, "--label", "candidate #2"]);
    expect(shown.ok, shown.raw).toBe(true);
    const media = JSON.parse(shown.raw).media ?? [];
    expect(media.length).toBeGreaterThanOrEqual(2);
    for (const m of media) expect(existsSync(m.path)).toBe(true);
    // agent deploying its own profile; deploy is an account-creation write → human approval string
    const dep = await up(["account", "deploy", "--seed", "0x" + "11".repeat(32), "--candidate", "1", "--approval", "yes, deploy candidate 2"]);
    expect(dep.ok, dep.raw).toBe(true);
    profile = dep.data.profile ?? dep.data.universalProfile ?? dep.data.addresses?.profile;
    keyManager = dep.data.keyManager ?? dep.data.addresses?.keyManager;
    expect(profile).toBe(chosen.address ?? chosen.profile);
    const info = await up(["account", "info", "--profile", profile]);
    expect(info.ok, info.raw).toBe(true);
    expect(JSON.stringify(info.data).toLowerCase()).toContain(controller.toLowerCase());
  });

  it("2.0.0 approval codes across processes: words are refused, the refusal carries a code, the code passes once", async () => {
    await h.fund(profile, 10n ** 19n);
    const recipient = privateKeyToAccount(generatePrivateKey()).address;
    const args = ["exec", "send", "--profile", profile, "--to", recipient, "--value", "7", "--via", "km"];
    const words = await upOnce([...args, "--approval", "yes, the human confirmed this"]);
    expect(words.error).toMatchObject({ code: "APPROVAL_CODE_REQUIRED" });
    const preview = await upOnce([...args, "--dry-run"]);
    expect(preview.ok, preview.raw).toBe(true);
    expect(preview.data.approval).toMatchObject({ kind: "action", code: expect.stringMatching(/^[2-9A-Z]{3}-[2-9A-Z]{3}$/), say: expect.stringContaining(preview.data.approval.code) });
    const other = await upOnce(["exec", "send", "--profile", profile, "--to", recipient, "--value", "8", "--via", "km", "--approval", preview.data.approval.reply]);
    expect(other.error).toMatchObject({ code: "APPROVAL_CODE_INVALID" });
    const paid = await upOnce([...args, "--approval", preview.data.approval.reply]);
    expect(paid.ok, paid.raw).toBe(true);
    const again = await upOnce([...args, "--approval", preview.data.approval.reply]);
    expect(again.error).toMatchObject({ code: "APPROVAL_CODE_INVALID", details: { reason: "used" } });
    expect(BigInt(await h.request("eth_getBalance", [recipient, "latest"]))).toBe(7n);
    const audit = readFileSync(join(home, "audit.log"), "utf8");
    expect(audit).toContain('"decision":"code"');
    expect(audit).not.toContain(preview.data.approval.code);
  });

  it("2.0.0 EXPORT across processes: the generated password appears once in the confirmation, never in the result; the file opens with it", async () => {
    const asked = await upOnce(["backup", "export", "--bot-name", "E2E"]);
    expect(asked.ok).toBe(false);
    expect(asked.error).toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "EXPORT" }, handling: { request: { allowed: ["direct-chat-with-owner"] } } } });
    expect(asked.error.details.confirmation.passwordMode).toMatch(/generated now/); // as printed: not "[redacted]"
    expect(asked.raw).not.toContain("[redacted]");
    const pw = /The backup password will be (\S+) \(write it down/.exec(asked.error.details.approval.say)?.[1];
    expect(pw).toMatch(/^[A-HJ-NP-Za-km-z2-9]{5}(-[A-HJ-NP-Za-km-z2-9]{5}){3}$/);
    // a new process, as when the human replies: the code alone carries the password to the export
    const made = await upOnce(["backup", "export", "--bot-name", "E2E", "--approval", asked.error.details.approval.reply]);
    expect(made.ok, made.raw).toBe(true);
    expect(made.raw).not.toContain(pw!);
    expect(made.data).toMatchObject({ passwordSource: "generated", encrypted: true });
    expect(made.data).not.toHaveProperty("password");
    // the removed parameters answer BAD_ARGS with a hint; --password is never a process argument
    expect((await upOnce(["backup", "export", "--mode", "unencrypted"])).error).toMatchObject({ code: "BAD_ARGS", details: { removed: "mode=unencrypted" } });
    expect((await upOnce(["backup", "export", "--password", "Abcdef-1!"])).error).toMatchObject({ code: "BAD_ARGS" });
    const verified = await upOnce(["backup", "verify", made.data.path, "--password-env", "UP_E2E_PW"], { UP_E2E_PW: pw });
    expect(verified.ok, verified.raw).toBe(true);
    expect(verified.data.keys.map((k: any) => k.address)).toContain(controller);
  });

  it("acts as the profile: native transfer via km and lsp0; target sees the profile as msg.sender", async () => {
    await h.fund(profile, 10n ** 19n);
    const recipient = privateKeyToAccount(generatePrivateKey()).address;
    const r1 = await up(["exec", "send", "--profile", profile, "--to", recipient, "--value", "1000", "--via", "km", "--approval", "send 1000 wei"]);
    expect(r1.ok, r1.raw).toBe(true);
    const r2 = await up(["exec", "send", "--profile", profile, "--to", recipient, "--value", "2000", "--via", "lsp0", "--approval", "send 2000 wei"]);
    expect(r2.ok, r2.raw).toBe(true);
    expect(BigInt(await h.request("eth_getBalance", [recipient, "latest"]))).toBe(3000n);
  });

  it("dry-run builds and simulates but never changes chain state; --yes inside policy works for zero-value calls", async () => {
    const before = await h.request("eth_getTransactionCount", [controller, "latest"]);
    const dry = await up(["exec", "send", "--profile", profile, "--to", controller, "--value", "1", "--via", "km", "--dry-run"]);
    expect(dry.ok, dry.raw).toBe(true);
    expect(await h.request("eth_getTransactionCount", [controller, "latest"])).toBe(before);
    const noConsent = await up(["exec", "send", "--profile", profile, "--to", controller, "--value", "1", "--via", "km"]);
    expect(noConsent.ok).toBe(false);
    expect(noConsent.error.code).toBe("CONSENT_REQUIRED");
    const capped = await up(["exec", "send", "--profile", profile, "--to", controller, "--value", "1", "--via", "km", "--yes"]);
    expect(capped.error.code).toBe("POLICY_DENIED");
  });

  it("tokens: an LSP7 token owned by the profile is minted, transferred and read through generic + token verbs", async () => {
    const lsp7 = fixture("LSP7Mintable");
    const args = encodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "address" }, { type: "uint256" }, { type: "bool" }], ["Agent Token", "AGT", profile, 0n, false]);
    const token = await h.deployRaw(concat([lsp7.bytecode as Hex, args]));
    // 1.0.2: mint is not on the token guard's harmless list, so --yes alone is denied; the human approves it
    const mintDenied = await up(["contract", "call", token, "--fn", "mint", "--args", JSON.stringify([profile, "5000000000000000000", true, "0x"]), "--abi", "LSP7Mintable", "--profile", profile, "--via", "km", "--yes"]);
    expect(mintDenied.ok, mintDenied.raw).toBe(false);
    expect(mintDenied.raw).toMatch(/POLICY_DENIED/);
    const mint = await up(["contract", "call", token, "--fn", "mint", "--args", JSON.stringify([profile, "5000000000000000000", true, "0x"]), "--abi", "LSP7Mintable", "--profile", profile, "--via", "km", "--approval", "human: mint 5 tokens to the profile"]);
    expect(mint.ok, mint.raw).toBe(true);
    const bal = await up(["token", "balance", token, "--profile", profile]);
    expect(bal.ok, bal.raw).toBe(true);
    expect(JSON.stringify(bal.data)).toContain("5");
    const eoa = privateKeyToAccount(generatePrivateKey()).address;
    // token moves are not autonomous by default …
    const denied = await up(["token", "transfer", token, "--to", eoa, "--amount", "1.5", "--profile", profile, "--via", "km", "--yes"]);
    expect(denied.ok).toBe(false);
    expect(denied.error.code).toBe("POLICY_DENIED");
    // … until the human delegates them (policy changes always need the human's words)
    const pol = await up(["policy", "set", JSON.stringify({ allowTokenMoves: true, tokenTargets: [token] }), "--approval", "let the agent move this token"]);
    expect(pol.ok, pol.raw).toBe(true);
    const tx = await up(["token", "transfer", token, "--to", eoa, "--amount", "1.5", "--profile", profile, "--via", "km", "--yes"]);
    expect(tx.ok, tx.raw).toBe(true);
    const out = await h.request("eth_call", [{ to: token, data: encodeFunctionData({ abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), args: [eoa] }) }, "latest"]);
    expect(BigInt(out)).toBe(1_500_000_000_000_000_000n);
    const fns = await up(["abi", "functions", token, "--offline"]);
    expect(fns.ok, fns.raw).toBe(true);
  });

  it("permissions: add a scoped human co-controller (admin → approval), read it back, sign as the profile and verify ERC-1271", async () => {
    const human = privateKeyToAccount(generatePrivateKey()).address;
    const add = await up(["controller", "add", human, "--preset", "human-admin", "--profile", profile, "--via", "km", "--approval", "add my wallet as admin"]);
    expect(add.ok, add.raw).toBe(true);
    const show = await up(["permissions", "show", human, "--profile", profile]);
    expect(show.ok, show.raw).toBe(true);
    const sig = await up(["sign", "message", "hello from my agent", "--as", "profile", "--profile", profile, "--approval", "sign hello"]);
    expect(sig.ok, sig.raw).toBe(true);
    const v = await up(["verify-1271", sig.data.signature, "--message", "hello from my agent", "--profile", profile]);
    expect(v.ok, v.raw).toBe(true);
    expect(JSON.stringify(v.data)).toMatch(/0x1626ba7e|"valid":\s*true/);
  });

  it("profile identity reads the local state with the backup code (lib/backup.mjs, loaded on demand)", async () => {
    const id = await up(["profile", "identity"]);
    expect(id.ok, id.raw).toBe(true);
    expect(id.data.profiles.find((p: any) => p.address === profile)).toMatchObject({ role: "own" });
  });

  it("authorization links (lib/authorize.mjs, loaded on demand): made from the public address only, own profile refused, grant checked", async () => {
    const link = await up(["permissions", "authorize-link", "--for", "social,profile", "--bot-name", "Nova", "--dry-run"]);
    expect(link.ok, link.raw).toBe(true);
    expect(link.data).toMatchObject({ status: "link-ready", granted: false, chainId: 42, controller: { address: controller }, qr: null, saved: null });
    expect(link.data.url).toMatch(/^https:\/\/authorize\.universalprofile\.cloud\/authorize\?controller=/);
    const own = await up(["permissions", "authorize-link", "--for", "social", "--profile", profile, "--dry-run"]);
    expect(own.error.code, own.raw).toBe("BAD_ARGS");
    // the agent's own key on its own profile holds far more than the link asks for
    const check = await up(["permissions", "check-grant", "--request", link.data.url, "--profile", profile, "--chain", String(h.chainId)]);
    expect(check.ok, check.raw).toBe(true);
    expect(check.data).toMatchObject({ source: "request", status: "broader", authorised: true, withinRequest: false });
  });

  it("MCP stdio: initialize, list tools, call a read tool against the same state", async () => {
    const child = spawn(process.execPath, [join(scripts, "up-mcp.mjs")], { env, stdio: ["pipe", "pipe", "pipe"] });
    const lines: any[] = [];
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        lines.push(JSON.parse(buf.slice(0, i)));
        buf = buf.slice(i + 1);
      }
    });
    const send = (m: unknown) => child.stdin.write(JSON.stringify(m) + "\n");
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "up_account_info", arguments: { profile } } });
    send({ jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: "up://SKILL.md" } });
    for (let i = 0; i < 300 && lines.length < 4; i++) await new Promise((r) => setTimeout(r, 100));
    child.stdin.end();
    const byId = Object.fromEntries(lines.map((l) => [l.id, l]));
    expect(byId[1].result.serverInfo.name).toBe("universal-profile");
    expect(byId[1].result.serverInfo.version).toBe(VERSION);
    expect(byId[2].result.tools.length).toBeGreaterThanOrEqual(90);
    expect(byId[3].result.isError, JSON.stringify(byId[3])).toBe(false);
    expect(byId[4].result.contents[0].text).toContain("name: universal-profile");
  });

  /** A scripted MCP client on the shipped server (lib/mcp.mjs, loaded on demand by app.mjs). */
  function mcpClient(extraEnv: NodeJS.ProcessEnv, capabilities: object) {
    const child = spawn(process.execPath, [join(scripts, "up-mcp.mjs")], { env: { ...env, ...extraEnv }, stdio: ["pipe", "pipe", "pipe"] });
    const lines: any[] = [];
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        lines.push(JSON.parse(buf.slice(0, i)));
        buf = buf.slice(i + 1);
      }
    });
    const send = (m: unknown) => child.stdin.write(JSON.stringify(m) + "\n");
    const waitFor = async (pred: (l: any) => boolean, what: string): Promise<any> => {
      for (let i = 0; i < 400; i++) {
        const hit = lines.find(pred);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`MCP: no ${what} within 20 s; got ${JSON.stringify(lines).slice(0, 2000)}`);
    };
    let id = 0;
    const call = (name: string, args: object) => {
      const mine = ++id;
      send({ jsonrpc: "2.0", id: mine, method: "tools/call", params: { name, arguments: args } });
      return { id: mine, result: () => waitFor((l) => l.id === mine && l.result !== undefined, `result of ${name}`).then((l) => l.result.structuredContent) };
    };
    send({ jsonrpc: "2.0", id: "init", method: "initialize", params: { protocolVersion: "2025-11-25", capabilities, clientInfo: { name: "e2e-host", version: "1" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return { lines, send, call, waitFor, boxes: () => lines.filter((l) => l.method === "elicitation/create"), close: () => child.stdin.end() };
  }

  it("MCP stdio, the optional pop-up (WP3): off by default; with UP_HOST_CONFIRM=1 a capable client is asked in its own box for an ordinary send; limits (also lowering them) keep the typed code", async () => {
    const before = (await up(["policy", "show"])).data.maxTxPerDay as number;
    expect(before).toBeGreaterThan(3);
    // S5: this folder was brand-new; init wrote the first limits without a level, the agent's own deployment named them
    expect((await up(["autonomy", "show", "--offline"])).data).toMatchObject({ level: "own-account", levelChosen: true, levelName: "Own account", profileRole: "own" });
    // the ordinary action above the limits: a send of the profile's coins (the limits here give no money)
    const recipient = privateKeyToAccount(generatePrivateKey()).address;
    const sendArgs = { profile, to: recipient, value: "9", via: "km" };
    const balance = async () => BigInt(await h.request("eth_getBalance", [recipient, "latest"]));
    const lower = { policy: { maxTxPerDay: before - 1 } };

    // 1) the switch is off: a client that can show boxes gets none, the action ends in the chat code
    const off = mcpClient({}, { elicitation: {} });
    const refused = await off.call("up_exec_send", sendArgs).result();
    expect(refused.error, JSON.stringify(refused)).toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "action" } } });
    expect(refused.error.details.popup).toBeUndefined();
    expect((await off.call("up_autonomy_show", { offline: true }).result()).data.popup.state).toBe("off");
    expect(off.boxes()).toEqual([]);
    off.close();

    // 2) the human switched it on in the host's configuration, and the client declared the box
    const on = mcpClient({ UP_HOST_CONFIRM: "1", UP_AGENT_NAME: "Nova" }, { elicitation: { form: {} } });
    const shown = (await on.call("up_autonomy_show", { offline: true }).result()).data.popup;
    expect(shown.state).toBe("on");
    expect(shown.say).toMatch(/^Pop-ups are on: for an ordinary action above my limits \(sending coins, tokens or NFTs, or a contract call I can read that carries no warning\)/);
    // declined: a no, nothing is sent, no code
    const first = on.call("up_exec_send", sendArgs);
    const box1 = await on.waitFor((l) => l.method === "elicitation/create", "elicitation/create");
    expect(box1.id).toMatch(/^up-\d+$/);
    expect(box1.params.mode).toBe("form");
    expect(box1.params.message).toMatch(/^Nova wants to send /);
    expect(box1.params.message).toMatch(/Allow this once\?/);
    expect(box1.params.message).not.toMatch(/[2-9A-HJKMNP-TV-Z]{3}-[2-9A-HJKMNP-TV-Z]{3}|\bwei\b|policy\.json|\[exec send\]/);
    expect(box1.params.requestedSchema.properties.allow).toMatchObject({ type: "boolean", title: "Allow once" });
    on.send({ jsonrpc: "2.0", id: box1.id, result: { action: "decline" } });
    const declined = await first.result();
    expect(declined.error).toMatchObject({ code: "CONSENT_REQUIRED", details: { reason: "host-declined" } });
    expect(declined.error.details.approval).toBeUndefined();
    expect(await balance()).toBe(0n);
    // accepted with "Allow once" ticked: it runs, decided by the host, and it counts toward the day
    const today = async () => (await on.call("up_autonomy_show", { offline: true }).result()).data.today.actionsLeft as number;
    const leftBefore = await today();
    const second = on.call("up_exec_send", sendArgs);
    const box2 = await on.waitFor((l) => l.method === "elicitation/create" && l.id !== box1.id, "second elicitation/create");
    on.send({ jsonrpc: "2.0", id: box2.id, result: { action: "accept", content: { allow: true } } });
    const done = await second.result();
    expect(done.ok, JSON.stringify(done)).toBe(true);
    expect(await balance()).toBe(9n);
    expect(await today()).toBe(leftBefore - 1);
    expect(readFileSync(join(home, "audit.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.action === "exec send" && l.decision).at(-1)).toMatchObject({ decision: "host", kind: "action" });
    // lowering the limits is kind action, but never the box: the typed code, with the reason of a change of limits
    const tighten = await on.call("up_policy_set", lower).result();
    expect(tighten.error).toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "action" }, popup: { asked: false, reason: "typed-code-only" } } });
    expect(tighten.error.details.approval.say).toMatch(/^This one always needs a typed code, even with pop-ups on\. I'd like to lower my limits: .* I'm asking because any change to my limits needs your OK, also one that only lowers them\./);
    expect(tighten.error.details.approval.say).not.toMatch(/who controls the profile/);
    expect((await on.call("up_policy_show", {}).result()).data.maxTxPerDay).toBe(before);
    // a change of control is never the box either (here: a new controller that may only sign)
    const controllerAdd = await on.call("up_controller_add", { address: recipient, permissions: "SIGN", profile, via: "km" }).result();
    expect(controllerAdd.error, JSON.stringify(controllerAdd)).toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "action" }, popup: { asked: false, reason: "typed-code-only" } } });
    expect(controllerAdd.error.details.approval.say).toMatch(/^This one always needs a typed code, even with pop-ups on\. /);
    // loosening is a LIMIT: never the box, the typed code, and the sentence says so
    const limit = await on.call("up_policy_set", { policy: { maxTxPerDay: before + 1 } }).result();
    expect(limit.error).toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "LIMIT" }, popup: { asked: false, reason: "typed-code-only" } } });
    expect(limit.error.details.approval.say).toMatch(/^This one always needs a typed code, even with pop-ups on\. This changes my limits/);
    expect(on.boxes().length).toBe(2);
    // the server never answered the client's responses
    expect(on.lines.filter((l) => l.id === box1.id || l.id === box2.id).every((l) => l.method === "elicitation/create")).toBe(true);
    // the typed codes still work with pop-ups on: lower with the code, then back with a LIMIT code
    const lowered = await on.call("up_policy_set", { ...lower, approval: tighten.error.details.approval.reply }).result();
    expect(lowered.ok, JSON.stringify(lowered)).toBe(true);
    expect((await on.call("up_policy_show", {}).result()).data.maxTxPerDay).toBe(before - 1);
    const back = await on.call("up_policy_set", { policy: { maxTxPerDay: before } }).result();
    expect(back.error).toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "LIMIT" } } });
    const restored = await on.call("up_policy_set", { policy: { maxTxPerDay: before }, approval: back.error.details.approval.reply }).result();
    expect(restored.ok, JSON.stringify(restored)).toBe(true);
    expect(on.boxes().length).toBe(2);
    on.close();

    // 3) switched on, but the client has no box: the chat code, without a remark
    const plain = mcpClient({ UP_HOST_CONFIRM: "1" }, {});
    expect((await plain.call("up_autonomy_show", { offline: true }).result()).data.popup.state).toBe("on-no-box");
    const coded = await plain.call("up_exec_send", sendArgs).result();
    expect(coded.error).toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "action" } } });
    expect(coded.error.details.popup).toBeUndefined();
    expect(plain.boxes()).toEqual([]);
    plain.close();
    expect(await balance()).toBe(9n);
    expect((await up(["policy", "show"])).data.maxTxPerDay).toBe(before);
  });
});

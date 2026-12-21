import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgv } from "../../../src/core/args.ts";
import { defineVerb, coerceArgs, matchVerb, mcpToolName, inputSchema } from "../../../src/core/verbs.ts";
import { requireConsent, DEFAULT_POLICY, savePolicy } from "../../../src/core/policy.ts";
import { policyFromFile } from "../../../src/verbs/autonomy-run.ts";
import { policyAllows } from "../../../src/core/policy-eval.ts";
import { UpError } from "../../../src/core/errors.ts";
import { redact, releaseKeys, toJson } from "../../../src/core/json.ts";
import { writeFileAtomic, paths } from "../../../src/core/home.ts";
import { createRegistry } from "../../../src/chain/registry.ts";
import { canonicalContracts } from "../../../src/abi/bundled.ts";
import { codeHashMatches } from "../../../src/abi/codehashes.ts";
import { createRpcManager } from "../../../src/chain/rpc.ts";
import { decodeRevert } from "../../../src/chain/tx.ts";
import { encodeErrorResult, parseAbi } from "viem";

const tmp = () => mkdtempSync(join(tmpdir(), "up-core-"));

describe("argv parser", () => {
  it("parses words, flags, =values, repeated flags, --no-x and --", () => {
    const r = parseArgv(["exec", "send", "--to", "0xabc", "--value=5", "--yes", "--no-json", "--arg", "1", "--arg", "2", "--", "--literal"]);
    expect(r.words).toEqual(["exec", "send", "--literal"]);
    expect(r.options).toEqual({ to: "0xabc", value: "5", yes: true, json: false, arg: ["1", "2"] });
  });
});

describe("verb registry", () => {
  const v = defineVerb({
    name: "test echo",
    group: "test",
    summary: "echo",
    risk: "local",
    params: [
      { name: "count", type: "integer", description: "n", required: true },
      { name: "names", type: "string[]", description: "list" },
      { name: "mode", type: "string", description: "m", enum: ["a", "b"], default: "a" },
      { name: "flag", type: "boolean", description: "f" },
      { name: "obj", type: "json", description: "j" },
    ],
    async run(_ctx, a) {
      return { data: a };
    },
  });
  it("matches longest verb prefix and builds MCP names", () => {
    expect(matchVerb(["test", "echo", "x"])?.rest).toEqual(["x"]);
    expect(mcpToolName("account 4337 enable")).toBe("up_account_4337_enable");
    const s: any = inputSchema(v);
    expect(s.required).toEqual(["count"]);
    expect(s.properties.names.type).toBe("array");
    expect(s.properties.chain).toBeDefined(); // global params included
  });
  it("coerces CLI strings and validates", () => {
    expect(coerceArgs(v, { count: "3", names: "a, b", flag: "false", obj: '{"x":1}' })).toMatchObject({ count: 3, names: ["a", "b"], flag: false, obj: { x: 1 }, mode: "a" });
    expect(() => coerceArgs(v, {})).toThrow(/missing required/);
    expect(() => coerceArgs(v, { count: "1.5" })).toThrow(/integer/);
    expect(() => coerceArgs(v, { count: 1, mode: "z" })).toThrow(/one of/);
    expect(() => coerceArgs(v, { count: 1, bogus: 1 })).toThrow(/unknown option/);
  });
});

describe("consent policy", () => {
  let home: string;
  beforeEach(() => {
    home = tmp();
  });
  const base = { json: true, dryRun: false, yes: false };
  // the decision with a context of this home and these flags (2.0.0: requireConsent(ctx, approvalInput, req))
  const rc = (flags: typeof base, req: any, approval?: string) => requireConsent({ home, flags } as any, approval, req);
  const codeOf = async (p: Promise<unknown>) => ((await p.then(() => { throw new Error("expected a refusal"); }, (e) => e)) as any).details.approval.reply as string;
  it("read/local never need consent; dry-run never sends and issues a code when the action needs one", async () => {
    await rc(base, { verb: "x", risk: "read", summary: {} });
    const d = await rc({ ...base, dryRun: true }, { verb: "x", risk: "admin", summary: {} });
    expect(d).toMatchObject({ via: "preview", approval: { code: expect.stringMatching(/^[2-9A-Z]{3}-[2-9A-Z]{3}$/) } });
    await expect(rc(base, { verb: "x", risk: "admin", summary: {} }, d.approval!.reply)).resolves.toMatchObject({ via: "code" });
  });
  it("write needs --yes within policy, else CONSENT_REQUIRED", async () => {
    await expect(rc(base, { verb: "exec send", risk: "write", chainId: 42, summary: { to: "0x1" } })).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    await rc({ ...base, yes: true }, { verb: "exec send", risk: "write", chainId: 42, summary: {}, value: 0n });
    const audit = readFileSync(paths.audit(home), "utf8");
    expect(audit).toContain('"decision":"policy"');
    expect(audit).toContain('"digest":');
    expect(audit).not.toContain('"approval"');
  });
  it("native value above the policy cap is denied with --yes (with a code) and allowed with that code, never with words", async () => {
    const req = { verb: "exec send", risk: "write", chainId: 42, value: 1n, summary: {} };
    await expect(rc(base, req, "yes send 1 wei")).rejects.toMatchObject({ code: "APPROVAL_CODE_REQUIRED" });
    const reply = await codeOf(rc({ ...base, yes: true }, req));
    await expect(rc(base, { ...req, value: 2n }, reply)).rejects.toMatchObject({ code: "APPROVAL_CODE_INVALID" });
    await expect(rc(base, req, reply)).resolves.toMatchObject({ via: "code", kind: "action" });
    await expect(rc(base, req, reply)).rejects.toMatchObject({ code: "APPROVAL_CODE_INVALID", details: { reason: "used" } });
    expect(readFileSync(paths.audit(home), "utf8")).toContain('"decision":"code"');
  });
  it("admin needs a human code unless policy.allowAdmin", async () => {
    await expect(rc({ ...base, yes: true }, { verb: "controller add", risk: "admin", summary: {} })).rejects.toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "action" } } });
    await savePolicy(home, { ...DEFAULT_POLICY, allowAdmin: true });
    await rc({ ...base, yes: true }, { verb: "controller add", risk: "admin", summary: {} });
  });
  it("a sensitive kind (CONFIG) is never covered by --yes, whatever the risk class says", async () => {
    await savePolicy(home, { ...DEFAULT_POLICY, allowAdmin: true });
    await expect(rc({ ...base, yes: true }, { verb: "exec (via userop)", risk: "write", kind: "CONFIG", chainId: 42, value: 0n, summary: {} })).rejects.toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "CONFIG" } } });
  });
  it("policy target/selector/chain filters", () => {
    const p = policyFromFile({ ...DEFAULT_POLICY, chains: [42], targets: ["0xAbC0000000000000000000000000000000000001"], selectors: ["0xa9059cbb"], maxValuePerTx: { "*": "100" }, allowTokenMoves: true, tokenTargets: ["*"] });
    expect(policyAllows(p, { verb: "v", risk: "write", chainId: 1, summary: {} }).ok).toBe(false);
    expect(policyAllows(p, { verb: "v", risk: "write", chainId: 42, target: "0xabc0000000000000000000000000000000000001", selector: "0xA9059CBB", value: 100n, summary: {} }).ok).toBe(true);
    expect(policyAllows(p, { verb: "v", risk: "write", chainId: 42, target: "0xabc0000000000000000000000000000000000002", summary: {} }).ok).toBe(false);
  });
});

describe("json + home helpers", () => {
  it("redacts secret-shaped keys and serialises bigint", () => {
    expect(JSON.parse(toJson(redact({ privateKey: "0xdead", nested: { apiKey: "k", ok: 1n } })))).toEqual({ privateKey: "[redacted]", nested: { apiKey: "[redacted]", ok: "1" } });
  });
  it("masks credential-looking URL parameters, but prints a string released for output exactly as it is", () => {
    // an authorization link: allowedDataKeys looks like a credential parameter to the URL mask
    const link =
      "https://authorize.universalprofile.cloud/authorize?controller=0x5e1c0de0f9B12c2C3aB5a9c1f1B7D0D2A6e4B3c1&network=mainnet&permissions=CALL,SETDATA" +
      "&allowedDataKeys=0x00205ef83ad9559033e6e941db7d7c495acdce616347d28e90c7ce47cbfcfcad3bc5";
    expect((redact({ url: link }) as any).url).toContain("allowedDataKeys=%5Bredacted%5D"); // not released: masked as before
    expect(redact({ ok: true, data: releaseKeys({ url: link, copy: link }, "url") })).toEqual({ ok: true, data: { url: link, copy: expect.stringContaining("allowedDataKeys=%5Bredacted%5D") } });
    expect(redact({ data: releaseKeys({ url: { apiKey: "k" } }, "url") })).toEqual({ data: { url: { apiKey: "[redacted]" } } }); // objects are still searched
  });
  it("writes files atomically with 0600 in a 0700 dir", async () => {
    const home = tmp();
    const f = join(home, "sub", "x.json");
    await writeFileAtomic(f, "{}");
    expect(statSync(f).isFile()).toBe(true);
    // Windows has no POSIX modes (key files there are protected by DPAPI / the user profile ACL).
    if (process.platform !== "win32") {
      expect(statSync(f).mode & 0o777).toBe(0o600);
      expect(statSync(join(home, "sub")).mode & 0o777).toBe(0o700);
    }
  });
});

describe("registry", () => {
  it("resolves chains by id, slug, alias; knows canonical addresses", () => {
    const r = createRegistry(tmp());
    expect(r.chain(42).slug).toBe("lukso");
    expect(r.chain("lukso-testnet").chainId).toBe(4201);
    expect(r.chain("base").chainId).toBe(8453);
    expect(r.chain("arbitrum").chainId).toBe(42161);
    expect(() => r.chain(999999999)).toThrow(UpError);
    expect(r.canonical("UniversalProfileInit", "0.14.0")).toBe("0x3024D38EA2434BA6635003Dc1BDC0daB5882ED4F");
    expect(r.canonical("LSP23LinkedContractsFactory")).toBe("0x2300000A84D25dF63081feAa37ba6b62C4c89a30");
    // V2 (new profiles): bundled, and listed as deployed on LUKSO mainnet and testnet only
    expect(r.canonical("LSP23LinkedContractsFactoryV2")).toBe("0x2302222D55e2087a5e092E57e1D35Ed24C4123E3");
    expect((r.contracts() as any).LSP23LinkedContractsFactoryV2.versions.singleton.salt).toBe("0x00000000000000000000000000000000000000000000000000000000038e431c");
    expect(r.chains().filter((c) => c.lsp.versions.LSP23LinkedContractsFactoryV2).map((c) => c.chainId).sort((a, b) => a - b)).toEqual([42, 4201]);
    // same ABI as V1; its runtime code is pinned
    expect(canonicalContracts().get("0x2302222d55e2087a5e092e57e1d35ed24c4123e3")).toMatchObject({ name: "LSP23LinkedContractsFactoryV2", abiName: canonicalContracts().get("0x2300000a84d25df63081feaa37ba6b62c4c89a30")!.abiName });
    expect(codeHashMatches("0x2302222D55e2087a5e092E57e1D35Ed24C4123E3", "0xa8f444941c6f3b4e70b52b82647b82564824b69b4d4056379371c7d6087274cb")).toBe(true);
    const counts = r.chains().length;
    expect(counts).toBe(75);
    expect(r.chains().filter((c) => c.lsp.deployed).length).toBe(73);
    // every chain has at least one RPC and an explorer
    for (const c of r.chains()) {
      expect(c.rpcs.length).toBeGreaterThan(0);
      expect(c.explorers.length).toBeGreaterThan(0);
    }
  });
});

describe("rpc manager failover", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
  });
  const serve = async (handler: (m: any) => any): Promise<string> => {
    const s = createServer(async (req, res) => {
      let b = "";
      for await (const c of req) b += c;
      const out = handler(JSON.parse(b));
      if (out === "500") {
        res.writeHead(500);
        res.end("x");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(out));
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    servers.push(s);
    return `http://127.0.0.1:${(s.address() as any).port}`;
  };
  const block = () => ({ number: "0x10", timestamp: "0x" + Math.floor(Date.now() / 1000).toString(16) });

  it("skips a wrong-chain and a failing endpoint, uses the healthy one, records health", async () => {
    const home = tmp();
    const wrong = await serve((m) => ({ jsonrpc: "2.0", id: m.id, result: m.method === "eth_chainId" ? "0x1" : block() }));
    const broken = await serve(() => "500");
    const good = await serve((m) => ({ jsonrpc: "2.0", id: m.id, result: m.method === "eth_chainId" ? "0x2a" : m.method === "eth_blockNumber" ? "0x10" : block() }));
    const registry = createRegistry(home);
    const rpc = createRpcManager(home, registry, async () => ({ version: 1, rpcOverrides: { "42": [wrong, broken, good] } }) as any);
    // force only our endpoints: registry rpcs come after user overrides, and our good one succeeds first
    expect(await rpc.request(42, "eth_blockNumber")).toBe("0x10");
    const health = JSON.parse(readFileSync(paths.cache(home, "rpc-health.json"), "utf8"))["42"];
    expect(health[wrong].ok).toBe(false);
    expect(health[wrong].error).toMatch(/eth_chainId returned 1/);
    expect(health[broken].ok).toBe(false);
    expect(health[good].ok).toBe(true);
  });

  it("does not fail over on execution reverts (application errors)", async () => {
    const home = tmp();
    let calls = 0;
    const reverting = await serve((m) => {
      if (m.method === "eth_call") {
        calls++;
        return { jsonrpc: "2.0", id: m.id, error: { code: 3, message: "execution reverted", data: "0x08c379a0" } };
      }
      return { jsonrpc: "2.0", id: m.id, result: m.method === "eth_chainId" ? "0x2a" : block() };
    });
    const second = await serve((m) => ({ jsonrpc: "2.0", id: m.id, result: m.method === "eth_chainId" ? "0x2a" : m.method === "eth_call" ? "0x" : block() }));
    const rpc = createRpcManager(home, createRegistry(home), async () => ({ version: 1, rpcOverrides: { "42": [reverting, second] } }) as any);
    await expect(rpc.request(42, "eth_call", [{}, "latest"])).rejects.toThrow(/execution reverted/);
    expect(calls).toBe(1);
  });
});

describe("revert decoding", () => {
  it("decodes LSP6 NotAuthorised and Error(string)", () => {
    const abi = parseAbi(["error NotAuthorised(address from, string permission)"]);
    const data = encodeErrorResult({ abi, errorName: "NotAuthorised", args: ["0x0000000000000000000000000000000000000001", "TRANSFERVALUE"] });
    const d = decodeRevert(data);
    expect(d.errorName).toBe("NotAuthorised");
    expect(d.message).toContain("TRANSFERVALUE");
    const e = decodeRevert(encodeErrorResult({ abi: parseAbi(["error Error(string)"]), errorName: "Error", args: ["boom"] }));
    expect(e.message).toBe("Error(boom)");
    expect(decodeRevert("0x").message).toMatch(/without reason/);
  });
});

describe("state dir paths", () => {
  it("never puts profiles outside home", () => {
    const home = tmp();
    expect(paths.profile(home, "0xABC").startsWith(home)).toBe(true);
    expect(existsSync(home)).toBe(true);
  });
});

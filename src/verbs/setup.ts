// Setup verbs: doctor, config, chains, chains rpc.
import { toJson } from "../core/json.ts";
import { getAddress, isAddress } from "viem";
import { existsSync, accessSync, constants, readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { skillDir } from "../core/assets.ts";
import { defineVerb } from "../core/verbs.ts";
import { UpError } from "../core/errors.ts";
import { ensureDir } from "../core/home.ts";
import { meetsNodeFloor } from "../core/node-floor.ts";
import { loadPolicy, savePolicy, DEFAULT_POLICY } from "../core/policy.ts";
import { liftX402Suspension, x402Suspension } from "../x402/suspension.ts";
import { VERSION, SOURCE } from "../version.ts";
import { addChain, findRpcs, refreshRegistry } from "../chain/discovery.ts";
import { LSP } from "../chain/registry.ts";
import { isRecommended, recommendationRank } from "../chain/recommended.ts";
import type { UpConfig } from "../core/types.ts";
import { SECRET_CONTAINER } from "../core/json.ts";
import { IPFS_PROVIDERS, normaliseKuboUrl } from "../ipfs/providers.ts";
import { normaliseGateway } from "../ipfs/gateway.ts";
import { assertEndpointUrl } from "../core/endpoints.ts";

/** Test hook: where doctor looks for the installed skill (scripts/BUILD.json). */
export const doctorHooks = { skillRoot: (): string => skillDir() };

export interface ScriptsCheck {
  ok: boolean;
  checked: number;
  modified: string[];
  missing: string[];
  /** Script files in scripts/ that BUILD.json does not list (e.g. a helper someone added). */
  unexpected: string[];
  error?: string;
}

/**
 * Compares the installed scripts with scripts/BUILD.json (sha256 of each file as built). A modified,
 * missing or added script means the skill is not the code that was released: never sign with it.
 */
export function checkInstalledScripts(root: string): ScriptsCheck {
  const out: ScriptsCheck = { ok: false, checked: 0, modified: [], missing: [], unexpected: [] };
  let manifest: { files?: Record<string, { sha256?: string }> };
  try {
    manifest = JSON.parse(readFileSync(join(root, "scripts", "BUILD.json"), "utf8"));
  } catch (e) {
    out.error = `cannot read scripts/BUILD.json (${(e as NodeJS.ErrnoException).code ?? "invalid JSON"})`;
    return out;
  }
  const files = manifest.files ?? {};
  for (const [rel, m] of Object.entries(files)) {
    out.checked++;
    let buf: Buffer;
    try {
      buf = readFileSync(join(root, ...rel.split("/")));
    } catch {
      out.missing.push(rel);
      continue;
    }
    const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
    // a checkout with CRLF line endings (Windows git without .gitattributes on main) is the same file
    if (sha(buf) !== m?.sha256 && !(buf.includes(13) && sha(buf.toString("utf8").replace(/\r\n/g, "\n")) === m?.sha256)) out.modified.push(rel);
  }
  const walk = (dir: string, prefix: string) => {
    for (const n of readdirSync(dir, { withFileTypes: true })) {
      const rel = `${prefix}${n.name}`;
      if (n.isDirectory()) walk(join(dir, n.name), `${rel}/`);
      else if (/\.(m?js|cjs|ts|json)$/i.test(n.name) && rel !== "scripts/BUILD.json" && !(rel in files)) out.unexpected.push(rel);
    }
  };
  try {
    walk(join(root, "scripts"), "scripts/");
  } catch {}
  out.ok = out.checked > 0 && !out.modified.length && !out.missing.length && !out.unexpected.length;
  return out;
}

defineVerb({
  name: "doctor",
  group: "setup",
  summary: "Check runtime, state dir, signer backends, configured chains/RPCs and relayers; prints exact remedies.",
  risk: "read",
  params: [{ name: "offline", type: "boolean", description: "Skip network checks." }],
  async run(ctx, a) {
    const checks: { name: string; ok: boolean; detail: string; remedy?: string }[] = [];
    const nodeOk = meetsNodeFloor();
    checks.push({ name: "node", ok: nodeOk, detail: `Node ${process.versions.node}`, remedy: nodeOk ? undefined : "install Node >= 22.14 in user space (no admin): https://nodejs.org/en/download (tarball) or nvm/fnm/Volta" });
    try {
      await ensureDir(ctx.home);
      accessSync(ctx.home, constants.W_OK);
      checks.push({ name: "state-dir", ok: true, detail: ctx.home });
    } catch (e) {
      checks.push({ name: "state-dir", ok: false, detail: `${ctx.home}: ${(e as Error).message}`, remedy: "set UP_HOME to a writable directory" });
    }
    // the installed scripts must be exactly the released build (an edited "helper" is not this skill)
    const scripts = checkInstalledScripts(doctorHooks.skillRoot());
    checks.push(
      scripts.ok
        ? { name: "skill-scripts", ok: true, detail: `${scripts.checked} script files match scripts/BUILD.json` }
        : {
            name: "skill-scripts",
            ok: false,
            detail: scripts.error ?? [scripts.modified.length ? `modified: ${scripts.modified.join(", ")}` : "", scripts.missing.length ? `missing: ${scripts.missing.join(", ")}` : "", scripts.unexpected.length ? `not part of the build: ${scripts.unexpected.join(", ")}` : ""].filter(Boolean).join("; "),
            remedy: "the skill's scripts were changed after the build: do not sign or send with them; tell the human and reinstall the skill from a tagged release",
          },
    );
    const cfg = await ctx.config();
    let backends: unknown = [];
    try {
      const { probeAll } = await import("../signer/index.ts");
      backends = await probeAll();
    } catch (e) {
      backends = [{ error: (e as Error).message }];
    }
    const custodyWarnings: string[] = [];
    if (cfg.controller) {
      checks.push({ name: "controller", ok: true, detail: `${cfg.controller.address} (${cfg.controller.backend})` });
      try {
        const { controllerCustodyWarnings } = await import("../signer/index.ts");
        custodyWarnings.push(...(await controllerCustodyWarnings(cfg, ctx.home)));
      } catch {}
    }
    else checks.push({ name: "controller", ok: false, detail: "no controller key yet", remedy: "run: up init" });
    // chains where the agent signs with its own key instead of the default one
    for (const [id, k] of Object.entries(cfg.chainControllers ?? {})) {
      if (k?.address) checks.push({ name: `controller:${id}`, ok: true, detail: `${k.address} (${k.backend}), the agent's own key on chain ${id}` });
    }
    // Keys are permanent: a key missing from its store is reported plainly, never replaced.
    try {
      const { internalBackend } = await import("../signer/index.ts");
      const { missingKeyHint } = await import("../signer/base.ts");
      const probes = Array.isArray(backends) ? (backends as { id?: string; available?: boolean }[]) : [];
      const inUse = [...(cfg.controller ? [{ name: "controller-key", ...cfg.controller }] : []), ...Object.entries(cfg.chainControllers ?? {}).map(([id, k]) => ({ name: `controller-key:${id}`, ...k }))];
      for (const k of inUse) {
        if (!k?.address || typeof k.backend !== "string") continue;
        if (!probes.find((p) => p.id === k.backend)?.available) continue; // an unavailable store is reported by the probes
        const b = internalBackend(k.backend);
        if (!(await b.has(k.address).catch(() => true))) checks.push({ name: k.name, ok: false, detail: `the agent's key ${k.address} is missing from ${k.backend}`, remedy: missingKeyHint(k.backend) });
      }
    } catch {}
    const chainReports: unknown[] = [];
    if (!a.offline) {
      for (const id of cfg.chains ?? (cfg.defaultChain ? [cfg.defaultChain] : [])) {
        const health = await ctx.rpc.verify(id);
        const ok = health.some((h) => h.ok);
        chainReports.push({ chainId: id, ok, healthy: health.filter((h) => h.ok).map((h) => h.url), failing: health.filter((h) => !h.ok).length });
        checks.push({ name: `rpc:${id}`, ok, detail: ok ? `${health.filter((h) => h.ok).length} healthy endpoint(s)` : "no healthy endpoint", remedy: ok ? undefined : `run: up chains rpc find ${id}` });
      }
    }
    const allOk = checks.every((c) => c.ok);
    return {
      data: { version: VERSION, source: SOURCE, platform: `${process.platform}-${process.arch}`, home: ctx.home, checks, custodyWarnings, signerBackends: backends, chains: chainReports, ok: allOk },
      warnings: custodyWarnings,
      text: [`up ${VERSION} doctor — ${allOk ? "✅ all good" : "⚠️ action needed"}`, ...checks.map((c) => `${c.ok ? "✅" : "❌"} ${c.name}: ${c.detail}${c.remedy ? `\n   → ${c.remedy}` : ""}`)].join("\n"),
    };
  },
});

/** The host of a URL for confirmations and the audit log (a URL may carry an access token); the input itself when it is no URL. */
function safeHost(u: string): string {
  try {
    return new URL(u).host;
  } catch {
    return String(u).slice(0, 80);
  }
}

/** config set keys that decide which profile the agent acts for or which endpoints it trusts: always the human's approval. */
export const HUMAN_CONFIG_KEYS = ["default-profile", "alias", "ipfs-provider", "ipfs-gateway", "kubo-url"] as const;

const CONFIG_KEYS = ["default-chain", "default-profile", "chains", "alias", "etherscan-key", "ipfs-provider", "ipfs-gateway", "ipfs-upload-key", "pinata-jwt", "kubo-url", "kubo-auth"] as const;

/** The config as shown to anyone: every credential container's values replaced by "[redacted]" (only whether one is set is visible). */
export function publicConfig(cfg: UpConfig): UpConfig {
  const out: Record<string, unknown> = { ...cfg };
  for (const k of Object.keys(out)) {
    const v = out[k];
    if (SECRET_CONTAINER.test(k) && v && typeof v === "object") out[k] = Object.fromEntries(Object.entries(v).map(([n, s]) => [n, typeof s === "string" && s ? "[redacted]" : s]));
  }
  return out as unknown as UpConfig;
}

defineVerb({
  name: "config get",
  group: "setup",
  summary: "Show the local configuration (public data only; credentials such as etherscan-key and IPFS upload keys show as [redacted]).",
  risk: "local",
  params: [{ name: "key", type: "string", description: "Optional top-level key, e.g. aliases, chains, relayers, ipfs.", positional: 0 }],
  async run(ctx, a) {
    const cfg = publicConfig(await ctx.config());
    const data = a.key ? (cfg as any)[a.key] ?? (cfg as any)[String(a.key).replace(/-([a-z])/g, (_: string, c: string) => c.toUpperCase())] : cfg;
    return { data };
  },
});

defineVerb({
  name: "config set",
  group: "setup",
  summary: "Set default-chain, default-profile, chains (comma list), alias <name>=<address>, etherscan-key, or the IPFS upload settings for profile metadata (ipfs-provider, ipfs-gateway, ipfs-upload-key, pinata-jwt, kubo-url, kubo-auth).",
  description:
    "IPFS: ipfs-provider is universalprofile (default), pinata or kubo; ipfs-gateway is used to read and verify IPFS content (default https://api.universalprofile.cloud/ipfs/). Credentials (ipfs-upload-key, pinata-jwt, kubo-auth) are stored in config.json (0600) and never shown again; the environment variables UP_IPFS_UPLOAD_KEY, UP_PINATA_JWT and UP_KUBO_AUTH take precedence and keep them out of shell history. An empty value removes an IPFS setting. " +
    `default-profile, alias, ipfs-provider, ipfs-gateway and kubo-url decide which profile the agent acts for and which endpoints it trusts: they need the human's approval (--approval "<the code from their reply>"; --yes is not enough) and are recorded in the audit log.`,
  risk: "config",
  params: [
    { name: "key", type: "string", description: `one of ${CONFIG_KEYS.join(", ")}`, positional: 0, required: true, enum: CONFIG_KEYS },
    { name: "value", type: "string", description: "value", positional: 1, required: true },
  ],
  async run(ctx, a) {
    const cfg: UpConfig = { ...(await ctx.config()) };
    const v = String(a.value).trim();
    const setIpfs = (k: "provider" | "gateway" | "kuboUrl", val: string | undefined) => {
      const next: Record<string, unknown> = { ...(cfg.ipfs ?? {}), [k]: val };
      if (val === undefined) delete next[k];
      cfg.ipfs = next as UpConfig["ipfs"];
    };
    const setKey = (k: "universalprofile" | "pinata" | "kuboAuth", val: string | undefined) => {
      const next: Record<string, string> = { ...(cfg.ipfsKeys ?? {}) };
      if (val) next[k] = val;
      else delete next[k];
      cfg.ipfsKeys = next;
    };
    const needsHuman = (HUMAN_CONFIG_KEYS as readonly string[]).includes(a.key);
    // computed before the change: what the new value replaces
    const summary: Record<string, unknown> = { key: a.key, value: a.key === "ipfs-gateway" || a.key === "kubo-url" ? (v ? safeHost(v) : "(removed)") : v || "(removed)" };
    if (a.key === "default-profile" && cfg.defaultProfile) summary.replaces = cfg.defaultProfile;
    if (a.key === "alias") {
      const name = v.split("=")[0];
      if (name && cfg.aliases?.[name]) summary.replaces = `${name}=${cfg.aliases[name]}`;
    }
    if (a.key === "ipfs-gateway" || a.key === "kubo-url") summary.note = "this endpoint serves (or stores) the profile's metadata; only use one the human trusts";
    switch (a.key) {
      case "default-chain":
        cfg.defaultChain = ctx.registry.chain(a.value).chainId;
        break;
      case "default-profile":
        if (!isAddress(a.value, { strict: false })) throw new UpError("BAD_ARGS", "default-profile must be an address");
        cfg.defaultProfile = getAddress(a.value);
        break;
      case "chains":
        cfg.chains = String(a.value).split(",").map((s) => ctx.registry.chain(s.trim()).chainId);
        break;
      case "alias": {
        const [name, addr] = String(a.value).split("=");
        if (!name || !addr || !isAddress(addr, { strict: false })) throw new UpError("BAD_ARGS", "alias value must be <name>=<address>");
        if (isAddress(name, { strict: false })) throw new UpError("BAD_ARGS", "alias names must not look like addresses");
        cfg.aliases = { ...(cfg.aliases ?? {}), [name]: getAddress(addr) };
        break;
      }
      case "etherscan-key":
        cfg.explorerKeys = { ...(cfg.explorerKeys ?? {}), etherscan: a.value };
        break;
      case "ipfs-provider":
        if (v && !(IPFS_PROVIDERS as readonly string[]).includes(v)) throw new UpError("BAD_ARGS", `ipfs-provider must be one of ${IPFS_PROVIDERS.join(", ")}`);
        setIpfs("provider", v || undefined);
        break;
      case "ipfs-gateway":
        setIpfs("gateway", v ? normaliseGateway(v) : undefined);
        break;
      case "kubo-url":
        setIpfs("kuboUrl", v ? normaliseKuboUrl(v) : undefined);
        break;
      case "ipfs-upload-key":
        setKey("universalprofile", v || undefined);
        break;
      case "pinata-jwt":
        setKey("pinata", v || undefined);
        break;
      case "kubo-auth":
        setKey("kuboAuth", v || undefined);
        break;
    }
    if (needsHuman) {
      // which profile the agent acts for and which endpoints it trusts: the human decides (SKILL-12); values are validated first
      await ctx.consent({ verb: "config set", risk: "config", summary });
      if (ctx.flags.dryRun) return { data: { dryRun: true, key: a.key }, text: `Dry run: ${a.key} would be saved` };
    }
    await ctx.saveConfig(cfg);
    // never echo values: credentials must not come back into the conversation
    const secret = a.key === "ipfs-upload-key" || a.key === "pinata-jwt" || a.key === "kubo-auth" || a.key === "etherscan-key";
    return { data: { saved: a.key, ...(secret ? { stored: v ? "[redacted]" : "removed" } : {}) }, text: secret && !v ? `removed ${a.key}` : `saved ${a.key}` };
  },
});

defineVerb({
  name: "policy show",
  group: "setup",
  summary: "Show the delegated-autonomy policy (skill-side limits; on-chain limits are the LSP6 permissions).",
  risk: "local",
  params: [],
  async run(ctx) {
    return { data: await loadPolicy(ctx.home) };
  },
});

defineVerb({
  name: "policy set",
  group: "setup",
  summary: "Replace the delegated-autonomy policy with a JSON document (human approval required).",
  description: "Fields: chains (ids or \"*\"), targets, selectors, maxValuePerTx {chainId|\"*\": wei}, maxTxPerDay, allowAdmin, x402MonthlyUSDC and x402MaxPerPaymentUSDC (decimal USDC strings, default zero: x402 pay runs with --yes only inside both). The policy limits what the agent may do with --yes; anything else needs --approval. If x402 pay is suspended (paid content showed the agent's own key: securityWarning AGENT_SECRET_IN_PAID_CONTENT), the confirmation shows liftsX402Suspension and saving the policy lifts it: the human approves only after the leaked key has been replaced.",
  risk: "admin",
  params: [{ name: "policy", type: "json", description: "Full policy JSON.", positional: 0, required: true }],
  async run(ctx, a) {
    if (a.policy && typeof a.policy === "object" && "level" in a.policy) {
      // N4: the level is changed only by policy preset (a LEVEL code), never by policy set
      throw new UpError("BAD_ARGS", "policy set does not change the autonomy level", { hint: "use: up policy preset <level> (it needs the human's LEVEL code)" });
    }
    const p = { ...DEFAULT_POLICY, ...(typeof a.policy === "object" ? a.policy : {}) };
    for (const field of ["x402MonthlyUSDC", "x402MaxPerPaymentUSDC"] as const) {
      const v = p[field];
      if (v !== undefined && (typeof v !== "string" || !/^(0|[1-9][0-9]{0,71})(\.[0-9]{1,6})?$/.test(v))) throw new UpError("BAD_ARGS", `${field} must be a non-negative decimal string with at most six fractional digits`);
    }
    // A suspended x402 pay (the agent's key appeared in paid content) is lifted only here, by the human's approval,
    // which is always required for policy set. The confirmation shows it; it holds no origin or nonce (audit log).
    const suspended = await x402Suspension(ctx.home);
    const lifts = suspended && { since: suspended.at ?? "unknown", ...(suspended.chainId && { chainId: suspended.chainId }), ...(suspended.controller && { leakedController: suspended.controller }),
      note: "x402 pay resumes. Approve only after the leaked key has been replaced and removed from the profile." };
    // LIMIT: until the loosening rule (session B) tells a tightening change apart, every policy set is LIMIT (fail
    // closed); while the x402 suspension exists every policy set lifts it, so it is LIMIT then anyway. The digest
    // holds the SHA-256 of the resulting file, so the code never produces a different file than the one confirmed.
    const resulting = toJson(p) + "\n";
    await ctx.consent({
      verb: "policy set", risk: "admin", kind: "LIMIT",
      summary: { newPolicy: p, ...(lifts && { liftsX402Suspension: lifts }) },
      body: { resultingPolicySha256: createHash("sha256").update(resulting).digest("hex"), liftsX402Suspension: !!suspended },
      describe: `replace my limits (policy.json) with the policy shown${lifts ? ", and lift the x402 suspension" : ""}`,
    });
    if (ctx.flags.dryRun) return { data: { dryRun: true, policy: p, ...(lifts && { liftsX402Suspension: lifts }) } };
    await savePolicy(ctx.home, p);
    if (!suspended) return { data: p, text: "policy saved" };
    await liftX402Suspension(ctx.home);
    return { data: { ...p, x402SuspensionLifted: true }, text: "policy saved; the x402 suspension is lifted" };
  },
});

defineVerb({
  name: "chains list",
  group: "chains",
  summary: "List the registry networks (LSP status, explorers, RPC counts): recommended ones first (LUKSO, then the top mainnets), mainnets only unless --testnets or --all.",
  description:
    "Without flags: mainnets, the recommended networks first and marked (LUKSO first). Testnets are only for humans who explicitly ask for them: --testnets lists only testnets, --all lists both. A filter searches mainnets and testnets.",
  risk: "local",
  params: [
    { name: "filter", type: "string", description: "Substring filter on name/slug/id (searches mainnets and testnets).", positional: 0 },
    { name: "testnets", type: "boolean", description: "Only testnets (only when the human asked for a testnet)." },
    { name: "all", type: "boolean", description: "Mainnets and testnets." },
  ],
  async run(ctx, a) {
    const f = a.filter ? String(a.filter).toLowerCase() : undefined;
    const rows = ctx.registry
      .chains()
      .filter((c) => (a.testnets ? c.testnet : a.all || f ? true : !c.testnet))
      .filter((c) => !f || c.name.toLowerCase().includes(f) || c.slug.includes(f) || String(c.chainId) === f)
      .map((c) => ({ chainId: c.chainId, name: c.name, slug: c.slug, symbol: c.nativeSymbol, testnet: c.testnet, recommended: isRecommended(c.chainId), lspDeployed: c.lsp.deployed, upVersions: c.lsp.versions.UniversalProfileInit ?? [], explorer: c.explorers[0]?.url, explorerFamily: c.explorers[0]?.family, rpcs: c.rpcs.length, relayers: (c.relayers ?? []).map((r) => r.name) }))
      .map((r, i) => ({ r, i }))
      .sort((x, y) => recommendationRank(x.r.chainId) - recommendationRank(y.r.chainId) || x.i - y.i)
      .map(({ r }) => r);
    const line = (r: (typeof rows)[number]) => `${r.recommended ? "★" : " "} ${String(r.chainId).padEnd(10)} ${r.slug.padEnd(22)} ${r.symbol.padEnd(8)} ${r.lspDeployed ? "LSP✅" : "LSP❌"} ${r.explorer ?? ""}`;
    const rec = rows.filter((r) => r.recommended);
    const head = rec.length ? [`★ recommended: ${rec.map((r) => r.name).join(", ")} (LUKSO first)${a.testnets || a.all ? "" : "; testnets only on request (--testnets)"}`] : [];
    return { data: { count: rows.length, recommended: rec.map((r) => r.chainId), chains: rows }, text: [...head, ...rows.map(line)].join("\n") };
  },
});

defineVerb({
  name: "chains verify",
  group: "chains",
  summary: "Check RPC health and that the canonical LSP contracts (factory, implementations, modules) have code on a chain.",
  risk: "read",
  params: [{ name: "chain", type: "string", description: "Chain id or slug.", positional: 0 }],
  async run(ctx, a) {
    const chainId = ctx.chainId(a.chain);
    const health = await ctx.rpc.verify(chainId);
    const targets: Record<string, string> = {
      // V1: profiles created before V2 (only they replay through it); V2: new profiles
      LSP23LinkedContractsFactory: LSP.LSP23_FACTORY,
      LSP23LinkedContractsFactoryV2: LSP.LSP23_FACTORY_V2,
      UniversalProfileInitPostDeploymentModule: LSP.UP_INIT_POST_DEPLOYMENT_MODULE,
      "UniversalProfileInit v0.14.0": LSP.UP_INIT["0.14.0"],
      "LSP6KeyManagerInit v0.14.0": LSP.KM_INIT["0.14.0"],
      "LSP1UniversalReceiverDelegateUP v0.14.0": LSP.URD["0.14.0"],
      ERCTokenCallbacks: LSP.ERC_TOKEN_CALLBACKS,
      NickFactory: LSP.NICK_FACTORY,
      Multicall3: LSP.MULTICALL3,
      "EntryPoint v0.6": LSP.ENTRYPOINT_V06,
      LSP26FollowerSystem: LSP.LSP26,
    };
    const code: Record<string, boolean> = {};
    if (health.some((h) => h.ok)) {
      for (const [name, addr] of Object.entries(targets)) {
        const c = await ctx.rpc.request<string>(chainId, "eth_getCode", [addr, "latest"]);
        code[name] = typeof c === "string" && c.length > 2;
      }
    }
    return { data: { chainId, rpc: health, code }, text: [`chain ${chainId}`, ...health.map((h) => `${h.ok ? "✅" : "❌"} ${h.url} ${h.ok ? `block ${h.blockNumber} (${h.blockAgeSec}s old, ${h.latencyMs}ms)` : h.error}`), ...Object.entries(code).map(([n, ok]) => `${ok ? "✅" : "—"} ${n}`)].join("\n") };
  },
});

defineVerb({
  name: "chains add",
  group: "chains",
  summary: "Add a chain that is not in the LUKSO registry: metadata + working RPCs from chainlist.org (stored locally).",
  risk: "read",
  changesState: true, // stores the chain and its RPCs locally
  params: [{ name: "chain-id", type: "integer", description: "EVM chain id.", positional: 0, required: true }],
  async run(ctx, a) {
    try {
      const existing = ctx.registry.chain(a["chain-id"]);
      return { data: existing, text: `${existing.name} (${existing.chainId}) is already in the registry` };
    } catch {}
    const info = await addChain(ctx.home, a["chain-id"]);
    return { data: info, text: `added ${info.name} (${info.chainId}) with ${info.rpcs.length} working RPC(s); LSP contracts are not registered there — check with: up chains verify ${info.chainId}` };
  },
});

defineVerb({
  name: "chains refresh",
  group: "chains",
  summary: "Fetch the live lsp-smart-contracts deployments list (GitHub main), diff it against the bundled mirror, store an overlay.",
  risk: "read",
  changesState: true, // stores a registry overlay
  params: [],
  async run(ctx) {
    const diff = await refreshRegistry(ctx.home);
    return { data: diff, text: `remote: ${diff.newChains.length} new chain(s), ${diff.removed.length} removed, ${diff.changedRpc.length} RPC change(s), ${diff.changedExplorers.length} explorer change(s) (stored as overlay, labelled remote-unpinned)` };
  },
});

defineVerb({
  name: "chains rpc list",
  group: "chains",
  summary: "Show the ranked RPC endpoints for a chain (user overrides, discovered, bundled) with cached health.",
  risk: "local",
  params: [{ name: "chain", type: "string", description: "Chain id or slug.", positional: 0 }],
  async run(ctx, a) {
    const chainId = ctx.chainId(a.chain);
    const cfg = await ctx.config();
    return { data: { chainId, user: cfg.rpcOverrides?.[String(chainId)] ?? [], bundled: ctx.rpc.ranked(chainId) } };
  },
});

defineVerb({
  name: "chains rpc verify",
  group: "chains",
  summary: "Health-check every known RPC endpoint of a chain (eth_chainId match, head freshness, latency).",
  risk: "read",
  params: [{ name: "chain", type: "string", description: "Chain id or slug.", positional: 0 }],
  async run(ctx, a) {
    const chainId = ctx.chainId(a.chain);
    const health = await ctx.rpc.verify(chainId);
    return { data: { chainId, health }, text: health.map((h) => `${h.ok ? "✅" : "❌"} ${h.url} ${h.ok ? `${h.latencyMs}ms, head ${h.blockAgeSec}s old` : h.error}`).join("\n") };
  },
});

defineVerb({
  name: "chains rpc find",
  group: "chains",
  summary: "Discover working public RPCs for a chain from chainlist.org / chainid.network, probe them and store the healthy ones locally.",
  description: "Run this automatically when all known endpoints fail (RPC_UNAVAILABLE) or a chain is missing. Discovered endpoints are labelled remote-discovered; eth_chainId is always verified.",
  risk: "read",
  changesState: true, // stores the working RPCs it found
  params: [{ name: "chain-id", type: "integer", description: "EVM chain id.", positional: 0, required: true }],
  async run(ctx, a) {
    const r = await findRpcs(ctx.home, a["chain-id"]);
    return { data: { chainId: a["chain-id"], working: r.working, checked: r.checked.length, sources: r.sources }, text: r.working.length ? `stored ${r.working.length} working RPC(s) for chain ${a["chain-id"]}:\n${r.working.map((w) => `  ${w.url} (tracking: ${w.tracking})`).join("\n")}` : `no working public RPC found for chain ${a["chain-id"]} (${r.checked.length} checked)` };
  },
});

defineVerb({
  name: "chains rpc set",
  group: "chains",
  summary: "Pin your own RPC URL(s) for a chain (highest priority, e.g. a private provider). Needs the human's approval.",
  description:
    "Every chain read and every transaction on that chain goes through these URLs first, so this is a trust decision for the human: re-run with --approval \"<the code from their reply>\" after showing them the host names (--yes is not enough). https only; plain http only for this machine (localhost, 127.0.0.1, ::1). Recorded in the audit log.",
  risk: "config",
  params: [
    { name: "chain", type: "string", description: "Chain id or slug.", positional: 0, required: true },
    { name: "urls", type: "string[]", description: "One or more https URLs (comma separated); empty to clear.", positional: 1 },
  ],
  async run(ctx, a) {
    const chainId = /^\d+$/.test(String(a.chain)) ? Number(a.chain) : ctx.registry.chain(a.chain).chainId;
    const urls: string[] = a.urls ?? [];
    const hosts = urls.map((u) => assertEndpointUrl(u, "an RPC URL").host);
    const cfg: UpConfig = { ...(await ctx.config()) };
    const previous = cfg.rpcOverrides?.[String(chainId)] ?? [];
    await ctx.consent({
      verb: "chains rpc set",
      risk: "config",
      chainId,
      summary: { effect: urls.length ? `use ${hosts.join(", ")} first for every read and transaction on chain ${chainId}` : `stop using your own RPC URLs on chain ${chainId}`, hosts, ...(previous.length ? { replaces: previous.map(safeHost) } : {}), note: "an RPC answers every balance, permission and nonce question the skill asks; only use a provider the human trusts" },
    });
    if (ctx.flags.dryRun) return { data: { chainId, urls, dryRun: true }, text: `Dry run: ${urls.length ? `would pin ${urls.length} RPC(s)` : "would clear the RPC overrides"} for chain ${chainId}` };
    cfg.rpcOverrides = { ...(cfg.rpcOverrides ?? {}), [String(chainId)]: urls };
    if (urls.length === 0) delete cfg.rpcOverrides[String(chainId)];
    await ctx.saveConfig(cfg);
    return { data: { chainId, urls }, text: urls.length ? `pinned ${urls.length} RPC(s) for chain ${chainId}` : `cleared RPC overrides for chain ${chainId}` };
  },
});

export const SETUP_LOADED = existsSync !== undefined;

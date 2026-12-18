// Builds the VerbContext handed to every verb.
import { getAddress, isAddress, type Address } from "viem";
import { readFileSync, existsSync } from "node:fs";
import type { ApprovalOffer, ConsentCall, ConsentRequest, Decision, Flags, UpConfig, VerbContext } from "./types.ts";
import { upHome, paths, readJsonStrict, writeJsonWithBackup, ensureDir, isJsonObject } from "./home.ts";
import { withLock } from "./lock.ts";
import { UpError } from "./errors.ts";
import { requireConsent } from "./policy.ts";
import { createRegistry } from "../chain/registry.ts";
import { createRpcManager } from "../chain/rpc.ts";

export const DEFAULT_CONFIG: UpConfig = { version: 1 };

/**
 * Loads older config files unchanged in meaning. Configs written before keys were made
 * permanent listed the agent's earlier keys under a legacy field name; they now load as
 * previousControllers (same keys, still listed, nothing dropped). Saved back under the new name.
 */
export function upgradeConfig<T>(raw: T): T {
  if (!raw || typeof raw !== "object") return raw;
  const { retiredControllers: legacy, ...rest } = raw as Record<string, any>;
  if (!Array.isArray(legacy)) return raw;
  const prev: any[] = Array.isArray(rest.previousControllers) ? [...rest.previousControllers] : [];
  for (const r of legacy) {
    if (!r || typeof r.address !== "string") continue;
    if (prev.some((p) => typeof p?.address === "string" && p.address.toLowerCase() === r.address.toLowerCase())) continue;
    prev.push({ address: r.address, backend: r.backend, switchedAt: r.retiredAt ?? r.switchedAt ?? "", ...(r.chainId !== undefined ? { chainId: r.chainId } : {}) });
  }
  return (prev.length ? { ...rest, previousControllers: prev } : rest) as T;
}

/** config.json as stored (upgraded), or the default when there is none. Throws on an unreadable or invalid file. */
const MISSING = Symbol("missing");

export async function readConfigFile(home: string): Promise<UpConfig> {
  const raw = await readJsonStrict<unknown>(paths.config(home), MISSING);
  if (raw === MISSING) return { ...DEFAULT_CONFIG };
  // `null`, a list, a number or a string is damage, not "no config": never treat it as empty
  if (!isJsonObject(raw)) {
    throw new UpError("INTERNAL", `${paths.config(home)} is damaged (it does not hold a config object); nothing was changed and it will not be overwritten`, { hint: `repair it or restore it (a previous copy may be at ${paths.config(home)}.bak); never delete it: it lists the agent's keys` });
  }
  return { ...DEFAULT_CONFIG, ...upgradeConfig(raw as unknown as UpConfig) };
}

type KeyRef = { address: string; backend: string; chainId?: number };

/** Every key address the config lists: the default key, per-chain keys and previous keys. */
export function configKeys(cfg: UpConfig): KeyRef[] {
  const out: KeyRef[] = [];
  if (cfg.controller?.address) out.push({ address: cfg.controller.address, backend: cfg.controller.backend });
  for (const [id, k] of Object.entries(cfg.chainControllers ?? {})) if (k?.address) out.push({ address: k.address, backend: k.backend, chainId: Number(id) });
  for (const k of cfg.previousControllers ?? []) if (k?.address) out.push({ address: k.address, backend: k.backend, ...(k.chainId !== undefined ? { chainId: k.chainId } : {}) });
  return out;
}

/**
 * Keys are permanent: whatever a writer did, every key listed in `latest` stays listed in the
 * result. A key that would disappear (from controller, chainControllers or previousControllers)
 * is appended to previousControllers.
 */
export function preserveKeyInventory(latest: UpConfig, next: UpConfig, now = new Date().toISOString()): UpConfig {
  const have = new Set(configKeys(next).map((k) => k.address.toLowerCase()));
  const missing = configKeys(latest).filter((k) => !have.has(k.address.toLowerCase()) && (have.add(k.address.toLowerCase()), true));
  if (!missing.length) return next;
  return { ...next, previousControllers: [...(next.previousControllers ?? []), ...missing.map((k) => ({ address: k.address as Address, backend: k.backend, switchedAt: now, ...(k.chainId !== undefined ? { chainId: k.chainId } : {}) }))] };
}

/** Applies only the top-level fields a writer changed relative to what it read (`base`) onto `latest`. */
export function applyChangedFields(latest: UpConfig, base: UpConfig, next: UpConfig): UpConfig {
  const out: Record<string, unknown> = { ...latest };
  const b = base as unknown as Record<string, unknown>;
  const n = next as unknown as Record<string, unknown>;
  for (const k of new Set([...Object.keys(b), ...Object.keys(n)])) {
    if (JSON.stringify(b[k]) === JSON.stringify(n[k])) continue;
    if (n[k] === undefined) delete out[k];
    else out[k] = n[k];
  }
  return out as unknown as UpConfig;
}

export interface ContextOptions {
  home?: string;
  flags: Flags;
  /** The --approval / MCP `approval` value, handed unread to the decision (src/core/approval.ts reads it). */
  approval?: string;
  /** The verb's coerced arguments (CLI/MCP): their normalised form is part of every digest (ConsentRequest.verbArgs). */
  args?: Record<string, unknown>;
  /** stderr logger (CLI) or no-op (MCP) */
  log?: (m: string) => void;
}

/** Arguments that differ between the preview and the approved call, or carry secrets: never part of a digest. */
const NOT_DIGESTED = new Set(["approval", "yes", "dry-run", "json", "quote", "password", "password-env", "password-stdin"]);

/** The verb arguments as bound into a digest: without NOT_DIGESTED and without any password- or secret-shaped key. */
export function digestArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) if (v !== undefined && !NOT_DIGESTED.has(k) && !/pass(word|phrase)|secret|private|mnemonic/i.test(k)) out[k] = v;
  return out;
}

export function createContext(opts: ContextOptions): VerbContext {
  const home = opts.home ?? upHome();
  let cfgCache: UpConfig | undefined;
  // What this context last read or wrote, untouched by callers that mutate the returned config:
  // saveConfig() writes only the fields that differ from it.
  let loaded: UpConfig | undefined;
  const config = async () => {
    if (!cfgCache) {
      const c = await readConfigFile(home);
      cfgCache ??= c;
      loaded ??= structuredClone(c);
    }
    return cfgCache;
  };
  const registry = createRegistry(home);
  const rpc = createRpcManager(home, registry, config);
  const verbArgs = opts.args ? digestArgs(opts.args) : undefined;
  /** Codes issued by --dry-run previews of this run, attached to the result by the CLI / MCP output layer. */
  const issued: ApprovalOffer[] = [];

  const ctx: VerbContext = {
    home,
    flags: opts.flags,
    registry,
    rpc,
    config,
    async saveConfig(cfg) {
      const base = loaded ?? { ...DEFAULT_CONFIG };
      await ctx.updateConfig((latest) => applyChangedFields(latest, base, cfg));
    },
    async updateConfig(fn) {
      await ensureDir(home);
      // One shared lock for every config write; the latest file is re-read inside it, so no
      // writer ever puts back a stale copy, and key inventory fields are never dropped.
      return withLock(home, "config", async () => {
        const latest = await readConfigFile(home);
        const draft = structuredClone(latest);
        const next = preserveKeyInventory(latest, (await fn(draft)) ?? draft);
        await writeJsonWithBackup(paths.config(home), next, isJsonObject);
        cfgCache = next;
        loaded = structuredClone(next);
        return next;
      });
    },
    async refreshConfig() {
      cfgCache = undefined;
      loaded = undefined;
      return config();
    },
    async signer(chainId) {
      const { loadSignerFromConfig } = await import("../signer/index.ts");
      const cfg = await config();
      return loadSignerFromConfig(cfg, chainId ?? verbChain());
    },
    async consent(req) {
      // the one decision (policy.ts → approval.ts); the --approval value is handed on unread
      const d = await requireConsent(ctx, opts.approval, verbArgs && req.verbArgs === undefined ? { ...req, verbArgs } : req);
      if (d.approval) issued.push(d.approval);
      return d;
    },
    issuedApprovals: () => [...issued],
    chainId(arg) {
      const v = arg ?? opts.flags.chain;
      if (v !== undefined && v !== "") return registry.chain(v).chainId;
      if (!cfgCache && existsSync(paths.config(home))) {
        try {
          const raw: unknown = JSON.parse(readFileSync(paths.config(home), "utf8"));
          // a damaged file (not an object) is never cached as an empty config; config() reports it
          if (isJsonObject(raw)) {
            const c = { ...DEFAULT_CONFIG, ...upgradeConfig(raw as unknown as UpConfig) };
            cfgCache = c;
            loaded ??= structuredClone(c);
          }
        } catch {}
      }
      if (cfgCache?.defaultChain) return cfgCache.defaultChain;
      throw new UpError("BAD_ARGS", "no chain given", { hint: "pass --chain <id|name> or set a default: up config set default-chain 42" });
    },
    async identity(arg) {
      const v = arg ?? opts.flags.profile;
      const cfg = await config();
      if (v) return ctx.resolveAddress(v);
      if (cfg.defaultProfile) return getAddress(cfg.defaultProfile);
      throw new UpError("BAD_ARGS", "no profile given", { hint: "pass --profile <address> or set one: up config set default-profile <address>" });
    },
    async profile(arg, chainId) {
      const id = await ctx.identity(arg);
      const c = chainId ?? verbChain();
      if (c === undefined) return id;
      const { profileAddressOn } = await import("./profile-record.ts");
      return profileAddressOn(home, id, c);
    },
    async resolveAddress(v) {
      if (isAddress(v, { strict: false })) return getAddress(v);
      const a = (await config()).aliases?.[v];
      if (a) return getAddress(a);
      throw new UpError("BAD_ARGS", `"${v}" is neither an address nor a known alias`, { hint: "list aliases with: up config get aliases" });
    },
    log: opts.log ?? (() => {}),
  };
  /** The chain the verb acts on (--chain or the default chain), if any. Never throws. */
  const verbChain = (): number | undefined => {
    try {
      return ctx.chainId();
    } catch {
      return undefined;
    }
  };
  // Pre-load config so chainId() can see the default synchronously after the first await in verbs.
  void config().catch(() => {});
  return ctx;
}

/**
 * The context for an action that only the human can allow, whatever the policy says (an untrusted ABI,
 * locking the profile, renouncing, call value from the agent's gas money …): every consent of it carries
 * `reason` as `outside`, so --yes is refused and the code's confirmation names the consequence.
 */
export function humanRequired(ctx: VerbContext, reason: string): VerbContext {
  return Object.create(ctx, {
    consent: { value: (req: ConsentRequest) => ctx.consent({ ...req, needsHuman: req.needsHuman ? `${req.needsHuman}; ${reason}` : reason }) },
  });
}

/**
 * The context for the steps of one action the human already approved (decision via code or host): the steps
 * listed in that confirmation (e.g. the transactions of 4337 enable) do not ask again, so one code covers one
 * confirmed plan. A preview's steps do not issue codes of their own. Policy decisions are not carried over.
 * `covers` says which inner requests are steps of the plan (stepsOf); anything else asks again.
 */
export function withinApproved(ctx: VerbContext, d: Decision, covers: (req: ConsentRequest) => boolean): VerbContext {
  if (d.via === "policy") return ctx;
  return Object.create(ctx, {
    consent: { value: async (req: ConsentRequest) => (covers(req) ? { via: d.via, kind: d.kind, digest: d.digest } : ctx.consent(req)) },
  });
}

/** The relay window a relayed step binds with the default validity (relay.ts: validityWindow(now, 600), backdated 60 s). */
export const DEFAULT_RELAY_WINDOW = 660n;

/** An inner request binds no relay window, or the one the approved request named. */
export const sameRelayWindow = (top: ConsentRequest, req: ConsentRequest) => req.relayValidity === undefined || (top.relayValidity !== undefined && String(req.relayValidity) === String(top.relayValidity));

/**
 * covers() for withinApproved: an inner request is a step of the approved plan `top` only when it is on the same chain
 * and profile, binds no other relay window, and each of its calls is one of the plan's calls (`top.calls`) or its
 * payload is the plan's payload (`top.body.payload`).
 */
export function stepsOf(top: ConsentRequest): (req: ConsentRequest) => boolean {
  const key = (c: ConsentCall) => `${c.to.toLowerCase()}|${c.value}|${c.data.toLowerCase()}|${c.operation ?? ""}`;
  const calls = new Set((top.calls ?? []).map(key));
  const payloadOf = (r: ConsentRequest) => (r.body as { payload?: unknown } | undefined)?.payload;
  const payload = typeof payloadOf(top) === "string" ? (payloadOf(top) as string).toLowerCase() : undefined;
  return (req) => {
    if (req.chainId !== top.chainId || !sameRelayWindow(top, req)) return false;
    if (req.profile !== undefined && top.profile !== undefined && req.profile.toLowerCase() !== top.profile.toLowerCase()) return false;
    if (req.calls?.length) return req.calls.every((c) => calls.has(key(c)));
    const p = payloadOf(req);
    return payload !== undefined && typeof p === "string" && p.toLowerCase() === payload;
  };
}

export async function preloadConfig(ctx: VerbContext): Promise<UpConfig> {
  return ctx.config();
}

export function checksum(a: string): Address {
  if (!isAddress(a, { strict: false })) throw new UpError("BAD_ARGS", `invalid address: ${a}`);
  return getAddress(a);
}

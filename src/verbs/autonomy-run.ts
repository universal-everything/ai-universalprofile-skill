// Policy v2 verbs and autonomy levels (plan WP2): policy show / set (the loosening rule) / preset, autonomy show,
// the sign-in (EIP-4361) rule of sign message. A lazy chunk of the bundle (lib/autonomy.mjs): the verb
// declarations in setup.ts, autonomy.ts and verbs-sign.ts load it with import() when one of them runs.
//
// Owner model: inside the limits there is no approval; above them a one-time code; approving never raises a limit.
// Changing the limits is itself coded: a policy set that loosens any effective value (or lifts the x402 suspension)
// needs LIMIT, one that only tightens an action code, a level preset LEVEL. The SHA-256 of the resulting file and of
// the file the change starts from are in the digest, so a code never produces another file than the one confirmed.
import { createHash } from "node:crypto";
import { getAddress, isAddress, parseAbi, type Address, type Hex } from "viem";
import type { VerbContext, VerbResult } from "../core/types.ts";
import { UpError } from "../core/errors.ts";
import { toJson } from "../core/json.ts";
import { readJson } from "../core/home.ts";
import {
  DEFAULT_POLICY, INITIAL_POLICY, LEVELS, budgetFor, levelUnchosen, loadApproval, perChain, readPolicyFile, savePolicy, spendFile, utcDay,
  type DaySpend, type DelegationPolicy, type Level, type TokenBudget,
} from "../core/policy.ts";
import { liftX402Suspension, x402Suspension } from "../x402/suspension.ts";
import { parseValue } from "../exec/inputs.ts";
import { lsp26Registry } from "../social/lsp26.ts";
import { tryRead, getBalance, hasCode } from "../lsp/read.ts";
import { readControllerPermissions, readControllers } from "../lsp/profile.ts";
import { ADMIN_PERMISSIONS, CALLTYPE, DATA_KEYS, PERMISSIONS } from "../lsp/constants.ts";
import { getPreset, type Preset } from "../lsp/permissions.ts";
import { isWildcardAddress, normaliseAllowedCall } from "../lsp/allowed.ts";
import type { RecommendationOptions } from "../lsp/controllers.ts";
import { controllerFor } from "../signer/select.ts";
import { loadExplain } from "../explain/load.ts";

// ---------------------------------------------------------------------------
// Reading a policy file (plan 4.1): conversion and the fail-closed cases (loadPolicy in core/policy.ts calls these)
// ---------------------------------------------------------------------------

/** A damaged or unknown policy.json: every write needs a code (fail closed). */
export const LOOK_CEILINGS: DelegationPolicy = { ...INITIAL_POLICY, level: "look", maxTxPerDay: 0 };

const UINT = /^(0|[1-9][0-9]{0,77})$/;
const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown, item: (x: unknown) => boolean) => Array.isArray(v) && v.every(item);
/** Map keys: a chain id or "*"; token budgets "<chainId|*>:<token address|*>". */
const CHAIN_KEY = /^(\*|[1-9][0-9]{0,15})$/;
const TOKEN_KEY = /^(\*|[1-9][0-9]{0,15}):(\*|0x[0-9a-fA-F]{40})$/;
const units = (v: unknown) => typeof v === "string" && UINT.test(v);
const amounts = (v: unknown) => isObj(v) && Object.entries(v).every(([k, x]) => CHAIN_KEY.test(k) && units(x));
const nat = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;

/** True when p is a well-formed version-2 policy (types and amounts; unknown fields are allowed and ignored). */
export function isPolicyV2(p: unknown): p is DelegationPolicy {
  if (!isObj(p) || p.version !== 2 || !(LEVELS as string[]).concat("custom").includes(p.level)) return false;
  const usdc = (v: unknown) => v === undefined || (typeof v === "string" && /^(0|[1-9][0-9]{0,71})(\.[0-9]{1,6})?$/.test(v));
  return (
    list(p.chains, (c) => c === "*" || nat(c)) && list(p.targets, (t) => typeof t === "string") && list(p.selectors, (s) => typeof s === "string") &&
    amounts(p.maxValuePerTx) && amounts(p.maxValuePerDay) && nat(p.maxTxPerDay) && nat(p.maxRelayValiditySeconds) && typeof p.allowAdmin === "boolean" &&
    isObj(p.tokenBudgets) && Object.entries(p.tokenBudgets).every(([k, b]) => TOKEN_KEY.test(k) && isObj(b) && (units(b.perDay) || b.perDay === "unlimited") && (b.perTx === undefined || units(b.perTx))) &&
    isObj(p.signing) && list(p.signing.siweDomains, (d) => typeof d === "string") && usdc(p.x402MonthlyUSDC) && usdc(p.x402MaxPerPaymentUSDC) &&
    (p.budget === undefined || (isObj(p.budget) && typeof p.budget.sourceProfile === "string" && (p.budget.chains === undefined || list(p.budget.chains, nat))))
  );
}

/**
 * The effective v2 policy of a policy.json value (plan 4.1): undefined (no file) or version 1 → the 1.x conversion
 * (level custom; maxValuePerDay = maxValuePerTx × maxTxPerDay per key; allowTokenMoves → "unlimited" budgets for
 * tokenTargets; sign-in messages "*"; relay window 3600 s); version 2 → as written over the Own-account base;
 * anything else → the Look ceilings.
 */
export function policyFromFile(raw: unknown): DelegationPolicy {
  if (isObj(raw) && raw.version === 2) {
    const p = { ...INITIAL_POLICY, ...raw };
    return isPolicyV2(p) ? p : LOOK_CEILINGS;
  }
  if (raw !== undefined && !(isObj(raw) && (raw.version === undefined || raw.version === 1))) return LOOK_CEILINGS;
  return convertV1({ ...DEFAULT_POLICY, ...(raw as object) }) ?? LOOK_CEILINGS;
}

/**
 * The 1.x conversion of plan 4.1; undefined for an invalid 1.x document (fail closed: the caller gives the Look
 * ceilings or BAD_ARGS). allowTokenMoves must be a real boolean. Map keys and token targets that are not a chain id,
 * an address or "*" never matched anything in 1.x and are left out.
 */
export function convertV1(v1: Record<string, any>): DelegationPolicy | undefined {
  try {
    if (typeof v1.allowTokenMoves !== "boolean" || !list(v1.tokenTargets, (t) => typeof t === "string") || !isObj(v1.maxValuePerTx)) return undefined;
    const n = BigInt(v1.maxTxPerDay);
    const perTx: Record<string, string> = Object.fromEntries(Object.entries(v1.maxValuePerTx).filter(([k]) => CHAIN_KEY.test(k)));
    const targets = (v1.tokenTargets as string[]).filter((t) => t === "*" || /^0x[0-9a-fA-F]{40}$/.test(t));
    const p: DelegationPolicy = {
      version: 2,
      level: "custom",
      chains: v1.chains,
      targets: v1.targets,
      selectors: v1.selectors,
      maxValuePerTx: perTx,
      maxValuePerDay: Object.fromEntries(Object.entries(perTx).map(([k, v]) => [k, (BigInt(v) * n).toString()])),
      maxTxPerDay: v1.maxTxPerDay,
      tokenBudgets: v1.allowTokenMoves ? Object.fromEntries(targets.map((t) => [t === "*" ? "*:*" : `*:${t.toLowerCase()}`, { perDay: "unlimited" }])) : {},
      signing: { siweDomains: ["*"] },
      maxRelayValiditySeconds: 3600,
      allowAdmin: v1.allowAdmin,
      ...(v1.x402MonthlyUSDC !== undefined && { x402MonthlyUSDC: v1.x402MonthlyUSDC }),
      ...(v1.x402MaxPerPaymentUSDC !== undefined && { x402MaxPerPaymentUSDC: v1.x402MaxPerPaymentUSDC }),
    };
    return isPolicyV2(p) ? p : undefined;
  } catch {
    return undefined;
  }
}


// ---------------------------------------------------------------------------
// Levels
// ---------------------------------------------------------------------------

export const LEVEL_NAMES: Record<Level, string> = { look: "Look only", social: "Social", "ask-me": "Ask me", budget: "Budget", "own-account": "Own account", custom: "Custom" };
/** The worst case of each level, in the plan's words (what an agent that goes around the skill could do). */
export const WORST_CASE: Record<Level, string> = {
  look: "Nothing can be moved or signed.",
  social: "Unwanted follows or a changed profile picture.",
  "ask-me": "Whatever the ticked contracts allow, if the agent goes around the skill.",
  budget: "The money in the agent's profile plus any unused allowance.",
  "own-account": "Everything in this profile, and the profile itself.",
  custom: "Set by hand: see the limits below and the key's on-chain permissions.",
};
/** LSP26 follow, unfollow, followBatch, unfollowBatch; ERC725Y setData, setDataBatch. */
const SOCIAL_SELECTORS = ["0x4dbf27cc", "0x015a4ead", "0xcf8711c8", "0x8dd1e47e", "0x7f23690c", "0x97902421"];

export interface PresetOptions {
  nativePerDay?: string;
  nativePerTx?: string;
  tokens?: string[];
  siweDomains?: string[];
  targets?: string[];
  sourceProfile?: string;
  maxTxPerDay?: number;
  profiles?: Address[];
}

const bad = (m: string, hint?: string) => new UpError("BAD_ARGS", m, hint ? { hint } : undefined);

/** "--token <address>:<perDay>[:<perTx>]" (raw units; NFTs: items; perDay may be "unlimited"), optionally "<chainId>:<address>:…". */
export function parseTokenBudget(raw: string): [string, TokenBudget] {
  const parts = raw.trim().split(":");
  const chain = parts.length === 4 || (parts.length === 3 && /^(\d+|\*)$/.test(parts[0]) && isAddress(parts[1])) ? parts.shift()! : "*";
  const [token, perDay, perTx] = parts;
  if (!token || !(token === "*" || isAddress(token))) throw bad(`--token ${raw}: expected <address>:<perDay>[:<perTx>] (raw units, NFTs as items)`);
  if (!perDay || !(/^\d+$/.test(perDay) || perDay === "unlimited")) throw bad(`--token ${raw}: the per-day amount must be raw units (digits) or "unlimited"`);
  if (perTx !== undefined && !/^\d+$/.test(perTx)) throw bad(`--token ${raw}: the per-transaction amount must be raw units (digits)`);
  return [`${chain}:${token === "*" ? "*" : token.toLowerCase()}`, { perDay: perDay === "unlimited" ? perDay : BigInt(perDay).toString(), ...(perTx !== undefined && { perTx: BigInt(perTx).toString() }) }];
}

/** The local ceilings a level preset writes (plan WP2 "Levels"). Amounts only for Budget and Own account. */
export function presetPolicy(level: Level, o: PresetOptions = {}): DelegationPolicy {
  if (!(LEVELS as string[]).includes(level)) throw bad(`unknown level "${level}"`, `use one of: ${LEVELS.join(", ")}`);
  const money = o.nativePerDay !== undefined || o.nativePerTx !== undefined || (o.tokens?.length ?? 0) > 0 || o.sourceProfile !== undefined || (o.targets?.length ?? 0) > 0;
  if (money && level !== "budget" && level !== "own-account") throw bad(`level ${level} has no amounts or targets to set`, "amounts, tokens, targets and --source-profile belong to: up policy preset budget | own-account");
  const base: DelegationPolicy = { ...INITIAL_POLICY, level, ...(o.siweDomains?.length && { signing: { siweDomains: o.siweDomains.map((d) => d.trim().toLowerCase()) } }) };
  if (level === "look" || level === "ask-me") return { ...base, maxTxPerDay: 0 };
  if (level === "social") {
    let registry: Address | undefined;
    try {
      registry = lsp26Registry().address;
    } catch {}
    return { ...base, targets: [...(registry ? [registry] : []), ...(o.profiles ?? [])], selectors: SOCIAL_SELECTORS };
  }
  const perDay = o.nativePerDay !== undefined ? parseValue(o.nativePerDay) : 0n;
  const perTx = o.nativePerTx !== undefined ? parseValue(o.nativePerTx) : perDay;
  const out: DelegationPolicy = {
    ...base,
    maxValuePerTx: { "*": perTx.toString() },
    maxValuePerDay: { "*": perDay.toString() },
    tokenBudgets: Object.fromEntries((o.tokens ?? []).map(parseTokenBudget)),
    ...(o.maxTxPerDay !== undefined && { maxTxPerDay: o.maxTxPerDay }),
  };
  if (level === "budget") {
    if (o.targets?.length) out.targets = o.targets.map((t) => (t === "*" ? t : getAddress(t)));
    if (o.sourceProfile !== undefined) {
      if (!isAddress(o.sourceProfile)) throw bad("--source-profile must be the human's profile address");
      out.budget = { sourceProfile: getAddress(o.sourceProfile) };
    }
  }
  if (!isPolicyV2(out)) throw bad("the preset options give an invalid policy");
  return out;
}

/**
 * The on-chain preset of an autonomy level for the human's profile (NEW-1): Look = STATICCALL on token contracts, no
 * SIGN; Social = the follower registry and the LSP3 profile key; Ask me = only the targets and keys the human ticks,
 * no token-wide CALL. Budget and Own account ask for nothing on the human's profile (BAD_ARGS with the way to go).
 */
export function levelPreset(level: string, opts: RecommendationOptions): Omit<Preset, "name"> & { name: string } {
  const P = PERMISSIONS;
  const reader = getPreset("agent-reader");
  const ticked = [...(opts.allowedCalls ?? []), ...(opts.allowTargets ?? []).map((t) => ({ ...t, callTypes: t.callTypes ?? ["CALL", "VALUE"] }))];
  if ((level === "look" || level === "social") && (ticked.length || opts.allowedDataKeys?.length)) throw bad(`level ${level} is a fixed preset: leave out --allowed-calls, --allow-targets and --allowed-keys (or use --level ask-me)`);
  if (level === "ask-me") {
    // no token-wide CALL: a wildcard address with CALL or VALUE is any contract or any recipient
    const wide = ticked.some((t) => {
      try {
        const c = normaliseAllowedCall(t as any);
        return isWildcardAddress(c.address) && (c.callTypes & (CALLTYPE.CALL | CALLTYPE.VALUE)) !== 0;
      } catch {
        return false; // recommend refuses it with its own message
      }
    });
    if (wide) throw bad("level ask-me asks only for the contracts the human ticks: no wildcard address with CALL or VALUE", "list the exact contracts with --allow-targets");
  }
  if (level === "look") return { ...reader, name: "level look", permissions: P.STATICCALL, summary: "Look only: STATICCALL on token contracts only; no SIGN.", notes: ["Worst case: nothing can be moved or signed."] };
  if (level === "social") {
    const follow = ["0x4dbf27cc", "0x015a4ead", "0xcf8711c8", "0x8dd1e47e"].map((selector) => ({ callTypes: CALLTYPE.CALL, address: lsp26Registry().address, standard: "0xffffffff" as Hex, selector: selector as Hex }));
    return { ...reader, name: "level social", permissions: P.CALL | P.SETDATA | P.EXECUTE_RELAY_CALL, summary: "Social: follow/unfollow on the follower registry and the profile metadata key.", allowedCalls: follow, allowedDataKeys: [DATA_KEYS.LSP3Profile], notes: ["Worst case: unwanted follows or a changed profile picture."] };
  }
  if (level === "ask-me") {
    const value = (opts.allowTargets ?? []).some((t) => /VALUE/i.test(String(t.callTypes ?? "VALUE")));
    return { ...reader, name: "level ask-me", permissions: P.CALL | P.STATICCALL | P.EXECUTE_RELAY_CALL | (value ? P.TRANSFERVALUE : 0n) | (opts.allowedDataKeys?.length ? P.SETDATA : 0n), summary: "Ask me: only the contracts and data keys you tick; no token-wide CALL.", allowedCalls: [], allowedDataKeys: [], notes: ["Worst case: whatever the ticked contracts allow, if the agent goes around the skill.", "Tick contracts with --allow-targets and data keys with --allowed-keys; with none, the agent can call nothing."] };
  }
  if (level === "own-account") return { ...getPreset("agent-owner"), notes: ["Worst case: everything in this profile, and the profile itself."] };
  throw new UpError("BAD_ARGS", level === "budget" ? "level budget needs no permission on the human's profile" : `unknown level "${level}" (look, social, ask-me, budget, own-account)`, {
    hint: "Budget: the agent acts from its own profile; fund it, or give it an LSP7 allowance from your wallet (authorizeOperator); then up policy preset budget",
  });
}

// ---------------------------------------------------------------------------
// The loosening rule (plan WP2, F5)
// ---------------------------------------------------------------------------

export const V2_FIELDS = new Set(["version", "level", "chains", "targets", "selectors", "maxValuePerTx", "maxValuePerDay", "maxTxPerDay", "tokenBudgets", "signing", "maxRelayValiditySeconds", "allowAdmin", "x402MonthlyUSDC", "x402MaxPerPaymentUSDC", "budget"]);
const V1_FIELDS = new Set(["version", "chains", "targets", "selectors", "maxValuePerTx", "maxTxPerDay", "allowAdmin", "allowTokenMoves", "tokenTargets", "x402MonthlyUSDC", "x402MaxPerPaymentUSDC"]);
const NESTED_FIELDS: Record<string, Set<string>> = { signing: new Set(["siweDomains"]), budget: new Set(["sourceProfile", "chains"]) };

/**
 * The fields of a policy set document the skill does not know, nested ones included (signing, budget, each token
 * budget): each counts as loosening (plan WP2: "any unknown field or unclear case counts as loosening", so LIMIT).
 * A 1.x document knows only the 1.x fields; the conversion ignores anything else.
 */
export function unknownFields(input: Record<string, any>, v1: boolean): string[] {
  const out = Object.keys(input).filter((k) => !(v1 ? V1_FIELDS : V2_FIELDS).has(k));
  if (v1) return out;
  for (const [field, known] of Object.entries(NESTED_FIELDS)) if (isObj(input[field])) out.push(...Object.keys(input[field]).filter((k) => !known.has(k)).map((k) => `${field}.${k}`));
  if (isObj(input.tokenBudgets)) for (const [key, b] of Object.entries(input.tokenBudgets)) if (isObj(b)) out.push(...Object.keys(b).filter((k) => k !== "perDay" && k !== "perTx").map((k) => `tokenBudgets["${key}"].${k}`));
  return out;
}
const lc = (xs: (string | number)[]) => xs.map((x) => String(x).toLowerCase());
const micro = (v: string | undefined) => {
  const [i, f = ""] = (v ?? "0").split(".");
  return BigInt(i) * 1_000_000n + BigInt((f + "000000").slice(0, 6));
};

/**
 * Every way `after` is looser than `before`, on effective values (per chain and per token, after the "*" fallback):
 * a list gaining an entry or "*", a higher amount, count or window, a new or "unlimited" token budget, a removed
 * per-transaction token amount, allowAdmin on, a set or changed budget source, and any unknown field. Empty: the
 * change only tightens (or changes nothing).
 */
export function looseningReasons(before: DelegationPolicy, after: DelegationPolicy, unknown: string[] = []): string[] {
  const out: string[] = unknown.map((k) => `unknown field ${k} (counts as loosening)`);
  const list = (name: string, b: (string | number)[], a: (string | number)[]) => {
    const B = lc(b);
    if (B.includes("*")) return;
    const added = lc(a).filter((x) => !B.includes(x));
    if (added.length) out.push(`${name} adds ${added.join(", ")}`);
  };
  list("chains", before.chains, after.chains);
  list("targets", before.targets, after.targets);
  list("selectors", before.selectors, after.selectors);
  list("signing.siweDomains", before.signing.siweDomains, after.signing.siweDomains);
  for (const f of ["maxValuePerTx", "maxValuePerDay"] as const) {
    for (const k of new Set(["*", ...Object.keys(before[f]), ...Object.keys(after[f])])) {
      if (perChain(after[f], k) > perChain(before[f], k)) out.push(`${f} on ${k === "*" ? "chains without their own key" : `chain ${k}`} rises from ${perChain(before[f], k)} to ${perChain(after[f], k)} wei`);
    }
  }
  for (const f of ["maxTxPerDay", "maxRelayValiditySeconds"] as const) if (after[f] > before[f]) out.push(`${f} rises from ${before[f]} to ${after[f]}`);
  for (const f of ["x402MaxPerPaymentUSDC", "x402MonthlyUSDC"] as const) if (micro(after[f]) > micro(before[f])) out.push(`${f} rises from ${before[f] ?? "0"} to ${after[f]}`);
  // every chain × token pair either file names ("*" included): the effective budget of a pair can change through
  // another key (removing "*:token" exposes a larger "chain:*"; a new "*:token" overrides a smaller "chain:*")
  const keys = [...Object.keys(before.tokenBudgets), ...Object.keys(after.tokenBudgets)].map((k) => k.toLowerCase().split(":"));
  const chainsOf = new Set(["*", ...keys.map((k) => k[0])]);
  const tokensOf = new Set(["*", ...keys.map((k) => k[1])]);
  const pairs = [...chainsOf].flatMap((c) => [...tokensOf].map((t) => [c, t] as const));
  for (const [chain, token] of pairs) {
    if (chain === undefined || token === undefined) continue;
    const key = `${chain}:${token}`;
    const b = budgetFor(before, chain, token);
    const a = budgetFor(after, chain, token);
    if (!a) continue;
    if (!b) out.push(`a new token budget for ${key}`);
    else if (a.perDay === "unlimited" && b.perDay !== "unlimited") out.push(`the token budget for ${key} becomes "unlimited"`);
    else if (a.perDay !== "unlimited" && b.perDay !== "unlimited" && BigInt(a.perDay) > BigInt(b.perDay)) out.push(`the daily token budget for ${key} rises from ${b.perDay} to ${a.perDay}`);
    else if (b.perTx !== undefined && (a.perTx === undefined || BigInt(a.perTx) > BigInt(b.perTx))) out.push(`the per-transaction token budget for ${key} rises or is removed`);
  }
  if (after.allowAdmin && !before.allowAdmin) out.push("allowAdmin is switched on");
  if (after.budget !== undefined && JSON.stringify(after.budget) !== JSON.stringify(before.budget)) out.push("budget.sourceProfile is set or changed");
  return out;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** The effective policy now and the bytes it comes from (the hash of the starting file is bound to the code). */
async function current(home: string): Promise<{ policy: DelegationPolicy; fileSha256: string; state: "none" | "file" | "damaged" }> {
  const f = await readPolicyFile(home);
  return { policy: f.state === "damaged" ? LOOK_CEILINGS : policyFromFile(f.raw), fileSha256: f.text === undefined ? "none" : sha(f.text), state: f.state };
}

// ---------------------------------------------------------------------------
// policy show / set / preset
// ---------------------------------------------------------------------------

/** The fields a 1.x file was converted to (plan 4.1), each with what it means. */
export function conversionNotes(raw: unknown, state: "none" | "file" | "damaged"): string[] {
  if (state === "damaged") return ["policy.json could not be read: the Look only ceilings apply (every write needs a code) until a coded policy set or policy preset writes a new file"];
  const v = raw as { version?: unknown } | undefined;
  if (v && typeof v === "object" && v.version === 2) return isPolicyV2({ ...INITIAL_POLICY, ...v }) ? [] : ["policy.json is not a valid version-2 policy: the Look only ceilings apply (every write needs a code)"];
  if (v !== undefined && !(typeof v === "object" && v !== null && (v.version === undefined || v.version === 1))) return ["policy.json has an unknown version: the Look only ceilings apply (every write needs a code)"];
  const p = policyFromFile(raw);
  // a 1.x file whose values are not valid (allowTokenMoves not true or false, amounts that are no numbers …) is not converted
  if (p === LOOK_CEILINGS) return ["policy.json is not a valid 1.x policy: the Look only ceilings apply (every write needs a code) until a coded policy set or policy preset writes a new file"];
  return [
    `${state === "none" ? "no policy.json: the 1.x defaults are used" : "policy.json is a 1.x file"}, converted in memory (the file is not rewritten until a coded policy set or policy preset)`,
    "level: custom (1.x limits; review them with up autonomy show)",
    `maxValuePerDay: maxValuePerTx × maxTxPerDay per chain key = ${JSON.stringify(p.maxValuePerDay)} wei (the 1.x daily maximum)`,
    Object.keys(p.tokenBudgets).length ? `tokenBudgets: ${Object.keys(p.tokenBudgets).join(", ")} "unlimited" (1.x allowTokenMoves: any call to these tokens, unlimited approvals included; the widest setting — narrow it with a per-day amount: up policy set with a LIMIT or action code)` : "tokenBudgets: none (1.x allowTokenMoves false: every token move needs a code, as in 1.x)",
    'signing.siweDomains: ["*"] (every EIP-4361 sign-in message passes as in 1.x; any other message to sign now needs a code)',
    "maxRelayValiditySeconds: 3600 (relay windows longer than one hour need a code)",
  ];
}

/** The level as doctor and autonomy show name it: the first limits of a new setup have none yet (S5). */
const NO_LEVEL = "not chosen yet";

/** The doctor line for policy.json: the level, each conversion of a 1.x file, the widest settings; not ok for a damaged or unknown file. */
export async function policyCheck(home: string): Promise<{ name: string; ok: boolean; detail: string; remedy?: string }> {
  const f = await readPolicyFile(home);
  const policy = f.state === "damaged" ? LOOK_CEILINGS : policyFromFile(f.raw);
  const notes = conversionNotes(f.raw, f.state);
  const bad = policy === LOOK_CEILINGS;
  const widest = describeLimits(policy).widest;
  return {
    name: "policy",
    ok: !bad,
    detail: [levelUnchosen(f.text) ? `level ${NO_LEVEL} (the first limits: no money moves without a code)` : `level ${LEVEL_NAMES[policy.level]}`, ...notes, ...widest].join("; "),
    ...(bad ? { remedy: "every write needs the human's code until a coded up policy preset or up policy set writes a valid file" } : widest.length ? { remedy: "narrow it with up policy set (the human's code), e.g. a per-day token amount instead of \"unlimited\"" } : {}),
  };
}

/**
 * What the pop-up takes and what it never takes, as the human hears it (the same rule as approval.ts boxMayAsk, and
 * the same words as references/platforms.md "The optional pop-up": a test compares them).
 */
export const POPUP_ON =
  "Pop-ups are on: for an ordinary action above my limits (sending coins, tokens or NFTs, or a contract call I can read that carries no warning), this app asks you in its own box instead of with a code. " +
  "Everything else always needs a typed code: changes to who controls the profile or what its controllers may do, changes to my limits, settings, keys and backups, signatures, and anything I can't fully explain.";

/**
 * Whether the host's own confirmation box (plan WP3) is in use, in plain words. Only the human can switch it on,
 * in the host's MCP server configuration (UP_HOST_CONFIRM=1, read once when the server starts); nothing here can.
 */
export async function popupState(): Promise<{ state: "on" | "on-no-box" | "off" | "not-here"; say: string }> {
  if (process.env.UP_MCP_SERVER !== "1") return { state: "not-here", say: "Pop-ups are not used here: they exist only where a chat app runs me as its own tool server and you switched them on in that app's settings. Here I ask with codes." };
  const s = (await loadApproval()).hostApprovalState();
  if (s.available) return { state: "on", say: POPUP_ON };
  if (s.enabled) return { state: "on-no-box", say: "Pop-ups are switched on, but this app can't show them, so I ask with codes." };
  return { state: "off", say: "Pop-ups are off: above my limits I ask with a code. Only you can switch them on, in this app's settings for me; I can't." };
}

/** doctor: the policy file and the host pop-up. */
export async function doctorChecks(home: string): Promise<{ name: string; ok: boolean; detail: string; remedy?: string }[]> {
  const popup = await popupState().catch(() => undefined);
  return [await policyCheck(home), ...(popup ? [{ name: "host-popup", ok: true, detail: `${popup.state}: ${popup.say}` }] : [])];
}

export async function runPolicyShow(ctx: VerbContext): Promise<VerbResult> {
  const f = await readPolicyFile(ctx.home);
  const policy = f.state === "damaged" ? LOOK_CEILINGS : policyFromFile(f.raw);
  const converted = conversionNotes(f.raw, f.state);
  return { data: { ...policy, ...(converted.length && { converted }) }, text: [toJson(policy), ...converted.map((c) => `converted: ${c}`)].join("\n") };
}

export async function runPolicySet(ctx: VerbContext, a: Record<string, any>): Promise<VerbResult> {
  const input = a.policy;
  if (!input || typeof input !== "object" || Array.isArray(input)) throw bad("the policy must be a JSON object");
  // N4: the level is changed only by policy preset (a LEVEL code), never by policy set
  if ("level" in input) throw bad("policy set does not change the autonomy level", "use: up policy preset <level> (it needs the human's LEVEL code)");
  if (input.version !== undefined && input.version !== 1 && input.version !== 2) throw bad(`unknown policy version ${JSON.stringify(input.version)} (2, or 1 for a 1.x document)`);
  const now = await current(ctx.home);
  // a 1.x document (allowTokenMoves / tokenTargets / version 1) is converted as a 1.x file would be; otherwise the given
  // fields replace the current ones and the rest stays as it is
  const v1 = input.version === 1 || "allowTokenMoves" in input || "tokenTargets" in input;
  const converted = v1 ? convertV1({ ...DEFAULT_POLICY, ...input, version: 1 }) : undefined;
  if (v1 && !converted) throw bad("the 1.x policy document is not valid", "allowTokenMoves is true or false, tokenTargets a list of token addresses or \"*\", amounts decimal wei strings, counts whole numbers");
  const next: DelegationPolicy = converted ? { ...converted, level: now.policy.level } : { ...now.policy, ...input, version: 2, level: now.policy.level };
  for (const field of ["x402MonthlyUSDC", "x402MaxPerPaymentUSDC"] as const) {
    const v = next[field];
    if (v !== undefined && (typeof v !== "string" || !/^(0|[1-9][0-9]{0,71})(\.[0-9]{1,6})?$/.test(v))) throw bad(`${field} must be a non-negative decimal string with at most six fractional digits`);
  }
  if (!isPolicyV2(next)) throw bad("the resulting policy is not valid", "amounts are decimal wei strings, tokenBudgets {\"<chainId|*>:<token|*>\": {\"perDay\": \"<units>|unlimited\", \"perTx\"?: \"<units>\"}}, signing {\"siweDomains\": [...]}, counts are whole numbers");
  const unknown = unknownFields(input, v1);
  const loosens = looseningReasons(now.policy, next, unknown);
  // A suspended x402 pay (the agent's key appeared in paid content) is lifted only here: every policy set then lifts
  // it, so it needs LIMIT even when it only tightens. The confirmation shows it; it holds no origin or nonce (audit log).
  const suspended = await x402Suspension(ctx.home);
  const lifts = suspended && { since: suspended.at ?? "unknown", ...(suspended.chainId && { chainId: suspended.chainId }), ...(suspended.controller && { leakedController: suspended.controller }),
    note: "x402 pay resumes. Approve only after the leaked key has been replaced and removed from the profile." };
  const kind = loosens.length || suspended ? "LIMIT" : "action";
  const resulting = toJson(next) + "\n";
  // M3: the sentence names every limit that changes, in plain words with the old value (the digest binds the file's hash)
  // (without the explain chunk the change still goes on: the sentence then says less, the confirmation holds the limits)
  const changes = await loadExplain().then(async (x) => x.limitChangesInWords(now.policy, next, await x.wordsFor(ctx, await x.cachedTokenFacts(ctx, next)))).catch(() => undefined);
  const changed = !changes ? "the new limits are in the confirmation" : changes.length ? changes.slice(0, 6).join("; ") + (changes.length > 6 ? `; and ${changes.length - 6} more` : "") : "nothing that changes what I may do";
  await ctx.consent({
    verb: "policy set", risk: "admin", kind,
    summary: { newPolicy: next, ...(loosens.length ? { loosens } : { onlyTightens: true }), ...(lifts && { liftsX402Suspension: lifts }), ...(changes && { changes }) },
    body: { resultingPolicySha256: sha(resulting), currentPolicySha256: now.fileSha256, liftsX402Suspension: !!suspended },
    describe: `${loosens.length ? "change my limits" : "lower my limits"}: ${changed}${lifts ? ". This also lets me pay for web content again; it was stopped because my key showed up in something I paid for, so only approve once that key has been replaced" : ""}`,
  });
  if (ctx.flags.dryRun) return { data: { dryRun: true, policy: next, kind, ...(loosens.length && { loosens }), ...(lifts && { liftsX402Suspension: lifts }) } };
  await savePolicy(ctx.home, next);
  if (!suspended) return { data: next, text: "policy saved" };
  await liftX402Suspension(ctx.home);
  return { data: { ...next, x402SuspensionLifted: true }, text: "policy saved; the x402 suspension is lifted" };
}

export function presetOptions(a: Record<string, any>): PresetOptions {
  return {
    ...(a["native-per-day"] !== undefined && { nativePerDay: String(a["native-per-day"]) }),
    ...(a["native-per-tx"] !== undefined && { nativePerTx: String(a["native-per-tx"]) }),
    ...(a.token?.length && { tokens: a.token }),
    ...(a["siwe-domain"]?.length && { siweDomains: a["siwe-domain"] }),
    ...(a.targets?.length && { targets: a.targets }),
    ...(a["source-profile"] !== undefined && { sourceProfile: String(a["source-profile"]) }),
    ...(a["max-tx-per-day"] !== undefined && { maxTxPerDay: Number(a["max-tx-per-day"]) }),
  };
}

export async function runPolicyPreset(ctx: VerbContext, a: Record<string, any>): Promise<VerbResult> {
  const level = String(a.level ?? "") as Level;
  if (!(LEVELS as string[]).includes(level)) throw bad(`unknown level "${a.level}"`, `use one of: ${LEVELS.join(", ")}`);
  const o = presetOptions(a);
  if (level === "social") {
    try {
      o.profiles = [await ctx.profile(a.profile)];
    } catch {}
  }
  const next = presetPolicy(level, o);
  const now = await current(ctx.home);
  const resulting = toJson(next) + "\n";
  // M3: the level, what it lets me do alone (with the amounts) and its worst case, in one plain sentence
  // (without the explain chunk: the level's name and worst case, as the confirmation holds them)
  const describe = await loadExplain().then(async (x) => x.levelSentence(level, next, await x.wordsFor(ctx, await x.cachedTokenFacts(ctx, next)))).catch(() => `switch to ${LEVEL_NAMES[level]}. Worst case if I make a mistake: ${WORST_CASE[level]}`);
  await ctx.consent({
    verb: "policy preset", risk: "admin", kind: "LEVEL",
    summary: { level, levelName: LEVEL_NAMES[level], worstCase: WORST_CASE[level], from: now.policy.level, newPolicy: next },
    body: { level, resultingPolicySha256: sha(resulting), currentPolicySha256: now.fileSha256 },
    describe,
  });
  if (ctx.flags.dryRun) return { data: { dryRun: true, level, worstCase: WORST_CASE[level], policy: next } };
  await savePolicy(ctx.home, next);
  return { data: { level, worstCase: WORST_CASE[level], policy: next }, text: `autonomy level ${LEVEL_NAMES[level]} saved. Worst case: ${WORST_CASE[level]}` };
}

// ---------------------------------------------------------------------------
// autonomy show
// ---------------------------------------------------------------------------

const ERC20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function authorizedAmountFor(address operator, address tokenOwner) view returns (uint256)"]);

/** What the agent does alone and what needs a code, from the local ceilings. */
export function describeLimits(p: DelegationPolicy): { alone: string[]; needsCode: string[]; widest: string[] } {
  const alone: string[] = [];
  const needsCode: string[] = [];
  const widest: string[] = [];
  if (p.maxTxPerDay === 0) needsCode.push("every write (maxTxPerDay is 0)");
  else {
    alone.push(`up to ${p.maxTxPerDay} actions a day on ${p.chains.includes("*") ? "any configured chain" : `chains ${p.chains.join(", ")}`}, to ${p.targets.includes("*") ? "any target" : `${p.targets.length} listed targets`}, ${p.selectors.includes("*") ? "any function" : `${p.selectors.length} listed functions`}`);
    const day = Object.entries(p.maxValuePerDay).filter(([, v]) => v !== "0");
    alone.push(day.length ? `native value per day: ${day.map(([k, v]) => `${v} wei on ${k === "*" ? "each other chain" : `chain ${k}`}`).join(", ")} (per transaction ${JSON.stringify(p.maxValuePerTx)})` : "no native value (maxValuePerDay 0)");
    for (const [k, b] of Object.entries(p.tokenBudgets)) alone.push(`token ${k}: ${b.perDay === "unlimited" ? "unlimited" : `${b.perDay} units/items a day`}${b.perTx ? `, ${b.perTx} per transaction` : ""}`);
    if (p.signing.siweDomains.length) alone.push(`sign-in (EIP-4361) messages for ${p.signing.siweDomains.join(", ")}`);
    alone.push(`relay windows up to ${p.maxRelayValiditySeconds} s`);
    if (p.allowAdmin) alone.push("admin changes (controllers, permissions) — allowAdmin");
  }
  needsCode.push("anything above these limits (action code); tokens without a budget; other messages to sign; typed data; relay windows above the cap", "policy set (LIMIT to loosen, action to tighten), policy preset (LEVEL), relayers/RPC/default profile (CONFIG), key stores (KEYSTORE), key backups (EXPORT)");
  for (const [k, b] of Object.entries(p.tokenBudgets)) if (b.perDay === "unlimited") widest.push(`token budget ${k} is "unlimited": any call to that token, unlimited approvals included (the widest setting)`);
  if (p.signing.siweDomains.includes("*")) widest.push('signing.siweDomains is ["*"]: any EIP-4361 sign-in message, for any site');
  if (p.allowAdmin) widest.push("allowAdmin is on: admin changes pass with --yes");
  return { alone, needsCode, widest };
}

export async function runAutonomyShow(ctx: VerbContext, a: Record<string, any>): Promise<VerbResult> {
  const f = await readPolicyFile(ctx.home);
  const policy = f.state === "damaged" ? LOOK_CEILINGS : policyFromFile(f.raw);
  const converted = conversionNotes(f.raw, f.state);
  const limits = describeLimits(policy);
  const spend = await readJson<Partial<DaySpend> | null>(spendFile(ctx.home, utcDay()), null);
  const legacy = await readJson<{ day?: string; count?: number }>(spendFile(ctx.home, utcDay()).replace(/spend-[^/\\]+$/, "daily-counter.json"), {});
  const used: DaySpend = spend?.day === utcDay() ? { day: utcDay(), count: spend.count ?? 0, native: spend.native ?? {}, tokens: spend.tokens ?? {} } : { day: utcDay(), count: legacy.day === utcDay() ? (legacy.count ?? 0) : 0, native: {}, tokens: {} };
  const today = {
    day: used.day,
    actionsLeft: Math.max(0, policy.maxTxPerDay - used.count),
    nativeSpent: used.native,
    tokensSpent: used.tokens,
  };
  // the Social baseline is the registry and the active profile only (as policy preset social writes it), so another
  // contract added to policy.targets is flagged
  let profiles: Address[] = [];
  if (policy.level === "social") {
    try {
      profiles = [await ctx.profile(a.profile)];
    } catch {}
  }
  const presetDiff = policy.level === "custom" || policy.level === "budget" || policy.level === "own-account" ? [] : looseningReasons(presetPolicy(policy.level, { profiles }), policy);
  const flags: string[] = [...limits.widest, ...presetDiff.map((d) => `ceilings wider than the ${LEVEL_NAMES[policy.level]} preset: ${d}`)];
  // on chain: the agent key's own permission and AllowedCalls (read from its permission key, not the controller list),
  // other admin controllers (from the controller list: index-only, SKILL-18), balances and allowances
  let chain: Record<string, unknown> | undefined;
  if (!a.offline) {
    try {
      const chainId = ctx.chainId(a.chain);
      // the agent's key address from the config (a read verb does not open the key store), else the signer's
      const signer = controllerFor(await ctx.config(), chainId) ?? (await ctx.signer(chainId).catch(() => undefined));
      const profile = await ctx.profile(a.profile, chainId);
      chain = { chainId, profile };
      if (!(await hasCode(ctx, chainId, profile))) chain.deployed = "no: the profile is not deployed on this chain; the first key would control this address if anyone deployed it here";
      else {
        chain.nativeBalance = (await getBalance(ctx, chainId, profile)).toString();
        if (signer) {
          const me = await readControllerPermissions(ctx, chainId, profile, signer.address);
          const value = me.permissions.value;
          chain.agentKey = { address: signer.address, permissions: me.permissions.names, allowedCalls: me.allowedCallsDescribed, allowedDataKeys: me.allowedDataKeys };
          const P = PERMISSIONS;
          // a wildcard address with CALL or VALUE (any standard, the wildcard standard 0xffffffff included: any contract)
          const tokenWide = me.allowedCalls.some((c) => /^0x(ff){20}$/i.test(c.address) && (c.callTypes & (CALLTYPE.CALL | CALLTYPE.VALUE)) !== 0) || (value & (P.SUPER_CALL | P.SUPER_TRANSFERVALUE)) !== 0n;
          if (tokenWide && policy.level !== "own-account" && policy.level !== "budget") flags.push(`level ${LEVEL_NAMES[policy.level]} but the agent's key has token-wide CALL or SUPER_CALL/SUPER_TRANSFERVALUE on chain ${chainId} (it can move every token in the profile if it goes around the skill): narrow it with a new link, up permissions authorize-link --level ask-me`);
          if ((value & ADMIN_PERMISSIONS) !== 0n && policy.level !== "own-account" && policy.level !== "custom") flags.push(`level ${LEVEL_NAMES[policy.level]} but the agent's key can change controllers or ownership on chain ${chainId}`);
          // what the key can do on chain beyond its level (Look: read only; Social: follows and the profile metadata)
          const beyond = policy.level === "look" ? P.CALL | P.TRANSFERVALUE | P.SETDATA | P.DEPLOY | P.SUPER_SETDATA | P.SIGN
            : policy.level === "social" ? P.TRANSFERVALUE | P.DEPLOY | P.SUPER_SETDATA | P.SIGN : 0n;
          const extra = (Object.keys(P) as (keyof typeof P)[]).filter((n) => (beyond & P[n] & value) !== 0n);
          if (extra.length) flags.push(`level ${LEVEL_NAMES[policy.level]} but the agent's key has ${extra.join(", ")} on chain ${chainId}`);
          if (policy.level === "social") {
            let registry = "";
            try {
              registry = lsp26Registry().address.toLowerCase();
            } catch {}
            const others = me.allowedCalls.filter((c) => (c.callTypes & (CALLTYPE.CALL | CALLTYPE.VALUE)) !== 0 && c.address.toLowerCase() !== registry && !/^0x(ff){20}$/i.test(c.address));
            if (others.length) flags.push(`level Social but the agent's key may call ${others.map((c) => c.address).join(", ")} on chain ${chainId} (beyond the follower registry)`);
          }
          const all = await readControllers(ctx, chainId, profile, { limit: 20 }).catch(() => undefined);
          if (all) chain.otherAdmins = { addresses: all.controllers.filter((c) => c.address !== signer.address && (c.permissions.value & ADMIN_PERMISSIONS) !== 0n).map((c) => c.address), note: "from the controller list (AddressPermissions[]) only: a key with permissions that is not listed is not seen (SKILL-18)" };
        }
        const tokens = Object.keys(policy.tokenBudgets).map((k) => k.split(":")).filter(([c, t]) => (c === "*" || Number(c) === chainId) && isAddress(t)).map(([, t]) => getAddress(t));
        const source = policy.budget?.sourceProfile && isAddress(policy.budget.sourceProfile) ? getAddress(policy.budget.sourceProfile) : undefined;
        chain.tokens = await Promise.all(
          tokens.map(async (t) => ({
            token: t,
            balance: ((await tryRead<bigint>(ctx, chainId, t, ERC20, "balanceOf", [profile])) ?? "unknown").toString(),
            ...(source && { allowanceFrom: source, allowanceLeft: ((await tryRead<bigint>(ctx, chainId, t, ERC20, "authorizedAmountFor", [profile, source])) ?? "unknown").toString() }),
          })),
        );
      }
    } catch (e) {
      chain = { error: e instanceof UpError ? `${e.code}: ${e.message}` : String((e as Error)?.message ?? e) };
    }
  }
  // M7: the answer to "what may you do on your own?" as one ready paragraph; S5: on the human's own profile the
  // level's words are about what they allowed, not "this profile is mine"
  // (without the explain chunk the limits are still shown: the paragraph is then the plain level line)
  const x = await loadExplain().catch(() => undefined);
  let role: "own" | "joined" | "unknown" = "unknown";
  try {
    const word = x ? await x.profileWord(ctx, await ctx.identity(a.profile)) : "the";
    role = word === "my" ? "own" : word === "your" ? "joined" : "unknown";
  } catch {}
  const unchosen = levelUnchosen(f.text);
  if (unchosen && role === "joined") flags.push("no level is chosen yet and this profile belongs to the human: offer the levels once, one line each with its worst case (references/permissions.md), and set the one they pick with up policy preset and their LEVEL code");
  if (role === "joined" && policy.level === "own-account") flags.push("the level is Own account, but this profile belongs to the human: offer Ask me (or Budget when they give you money to spend) with up policy preset and their LEVEL code");
  const agentKey = (chain?.agentKey as { permissions?: string[] } | undefined)?.permissions;
  const levelName = unchosen ? NO_LEVEL : LEVEL_NAMES[policy.level];
  const worstCase = unchosen ? "What the profile holds and what the agent's key is allowed to do there." : WORST_CASE[policy.level];
  let say = `Autonomy level: ${levelName}. Worst case: ${worstCase}`;
  try {
    if (x) say = x.autonomySay(policy, today, await x.wordsFor(ctx, await x.cachedTokenFacts(ctx, policy)), role, agentKey?.length ? [x.permissionWords(agentKey)] : undefined, unchosen);
  } catch {}
  // the host's own confirmation box (WP3): said in the paragraph only when the human switched it on
  const popup = await popupState().catch(() => undefined);
  if (popup && (popup.state === "on" || popup.state === "on-no-box")) say += ` ${popup.say}`;
  const data = {
    say,
    profileRole: role,
    level: policy.level,
    levelChosen: !unchosen,
    levelName,
    worstCase,
    ...(popup && { popup }),
    alone: limits.alone,
    needsCode: limits.needsCode,
    today,
    ...(flags.length && { flags }),
    ...(converted.length && { converted }),
    ...(chain && { chain }),
    note: "These are the skill's own limits. On a host where the agent also has a shell, only the on-chain limits hold: the money in the profile and the permissions of the agent's key.",
  };
  const text = [
    say,
    "",
    `Autonomy level: ${levelName}. Worst case: ${worstCase}`,
    ...(popup ? [popup.say] : []),
    "I do alone:", ...limits.alone.map((l) => `  - ${l}`),
    "Needs your code:", ...limits.needsCode.map((l) => `  - ${l}`),
    `Today (${today.day} UTC): ${today.actionsLeft} actions left`,
    ...flags.map((x) => `Note: ${x}`),
    ...converted.map((c) => `Converted: ${c}`),
    // no chain given is not an error to show: the line is left out (M7)
    ...(chain && !chain.error ? [`On chain: ${toJson(chain, false)}`] : chain && !/no chain given/.test(String(chain.error)) ? [`On chain: could not be read (${chain.error})`] : []),
  ];
  return { data, text: text.join("\n") };
}

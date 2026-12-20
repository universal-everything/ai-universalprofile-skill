// Consent model (J5 "ongoing autonomy"):
//  - local/read verbs never need consent.
//  - write verbs pass with --yes when the action is inside the delegated policy
//    (policy.json version 2: chains, targets, selectors, native value per transaction and per UTC day per chain,
//    token budgets per day, the daily action count, sign-in domains, the relay window). These limits are enforced
//    by the skill (client side) — the only on-chain limits are what LSP6 enforces (permission bits, AllowedCalls,
//    AllowedERC725YDataKeys). Outside the policy → the human's one-time code (approval.ts).
//  - admin verbs need a code unless policy.allowAdmin is true; secret and config verbs
//    (relayers, RPC/bundler/IPFS endpoints, default profile, aliases) always need a code.
//  - --dry-run never sends; a preview of an action that needs approval issues its code.
// Every consented action is appended to the local audit log (no secrets).
//
// A version-1 file (1.x) is converted in memory (plan 4.1) so what worked autonomously in 1.x keeps working; the
// file is rewritten only by a coded policy set / policy preset. A damaged or unknown file gives the Look ceilings
// (every write needs a code), never "*". The checks themselves live in policy-eval.ts (lazy approval chunk); the
// conversion, levels, presets, loosening rule and autonomy show in verbs/autonomy-run.ts (lazy chunk, so app.mjs
// stays under its 1 MiB limit).
import { appendFile, readFile, writeFile } from "node:fs/promises";
import type { ConsentRequest, Decision, VerbContext } from "./types.ts";
import { paths, writeJson, ensureDir, writeFileAtomic } from "./home.ts";
import { toJson } from "./json.ts";

export type Level = "look" | "social" | "ask-me" | "budget" | "own-account" | "custom";
export const LEVELS: readonly Level[] = ["look", "social", "ask-me", "budget", "own-account"];

/** A token's budget: raw units (NFTs: items) per UTC day, or "unlimited" (as 1.x allowTokenMoves: any call to that token). */
export interface TokenBudget {
  perTx?: string;
  perDay: string;
}

export interface DelegationPolicy {
  version: 2;
  level: Level;
  /** Chains on which the agent may act autonomously ("*" = all configured chains). */
  chains: (number | "*")[];
  /** Allowed targets (checksummed or lowercase) or "*" for any target. */
  targets: (string | "*")[];
  /** Allowed 4-byte selectors or "*" (native value transfers have selector "0x"). */
  selectors: (string | "*")[];
  /** Max native value per transaction per chain, in wei (decimal string). "*" key = default. */
  maxValuePerTx: Record<string, string>;
  /** Max native value per UTC day per chain, in wei. "*" key = default (each chain counted on its own). */
  maxValuePerDay: Record<string, string>;
  /** Max number of autonomous or approved actions per UTC day (all chains). */
  maxTxPerDay: number;
  /** "<chainId|*>:<token|*>" → budget. A token without an entry needs a code for any state-changing call. */
  tokenBudgets: Record<string, TokenBudget>;
  /** sign message without a code: well-formed EIP-4361 messages for these domains ("*": any EIP-4361 message). */
  signing: { siweDomains: string[] };
  /** Relay calls whose validity window is longer (or unlimited) need a code. */
  maxRelayValiditySeconds: number;
  /** Allow admin actions (permissions/controllers/ownership/extensions) with --yes. Never covers key, config or policy verbs. */
  allowAdmin: boolean;
  /** x402 pay only: decimal USDC per UTC month / per payment the agent may pay with --yes; absent means zero. */
  x402MonthlyUSDC?: string;
  x402MaxPerPaymentUSDC?: string;
  /** Budget level: the human's profile the allowances come from. */
  budget?: { sourceProfile: string; chains?: number[] };
}

/** The 1.x policy file (version 1); still read (converted in memory) and accepted by policy set. */
export interface PolicyV1 {
  version: 1;
  chains: (number | "*")[];
  targets: (string | "*")[];
  selectors: (string | "*")[];
  maxValuePerTx: Record<string, string>;
  maxTxPerDay: number;
  x402MonthlyUSDC?: string;
  x402MaxPerPaymentUSDC?: string;
  allowAdmin: boolean;
  allowTokenMoves: boolean;
  tokenTargets: (string | "*")[];
}

/**
 * Verbs that always need the human's code, whatever the policy says (allowAdmin included):
 * the policy itself, and which contract is "your profile" on a chain (profile link / unlink).
 */
export const ALWAYS_HUMAN_VERBS: ReadonlySet<string> = new Set(["policy set", "profile link"]);

/**
 * The fee ceiling of a user operation without --max-prefund: 0.01 native units (the most its prefund may charge the
 * profile's EntryPoint deposit). Inside it the agent acts alone; a higher --max-prefund needs the human's code
 * (policy-eval.ts), like any other action above a limit.
 */
export const DEFAULT_USEROP_FEE_CEILING = 10n ** 16n;

/** The 1.x default (a state folder without policy.json runs on its conversion, plan 4.1). */
export const DEFAULT_POLICY: PolicyV1 = {
  version: 1,
  chains: ["*"],
  targets: ["*"],
  selectors: ["*"],
  maxValuePerTx: { "*": "0" },
  maxTxPerDay: 50,
  allowAdmin: false,
  allowTokenMoves: false,
  tokenTargets: ["*"],
};

/** Own account, money limits 0 (D1, D7/Q8): the first policy.json of a brand-new state folder (init) and the v2 base. */
export const INITIAL_POLICY: DelegationPolicy = {
  version: 2,
  level: "own-account",
  chains: ["*"],
  targets: ["*"],
  selectors: ["*"],
  maxValuePerTx: { "*": "0" },
  maxValuePerDay: { "*": "0" },
  maxTxPerDay: 50,
  tokenBudgets: {},
  signing: { siweDomains: [] },
  maxRelayValiditySeconds: 3600,
  allowAdmin: false,
};

/** policy.json as read: "none" (no file), else its parsed value, or "damaged" (not JSON). */
export async function readPolicyFile(home: string): Promise<{ text?: string; raw?: unknown; state: "none" | "file" | "damaged" }> {
  let text: string;
  try {
    text = await readFile(paths.policy(home), "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? { state: "none" } : { state: "damaged" };
  }
  try {
    return { text, raw: JSON.parse(text), state: "file" };
  } catch {
    return { text, state: "damaged" };
  }
}

/** The effective v2 policy of this state folder (the conversion lives in the lazy autonomy chunk: policyFromFile). */
export async function loadPolicy(home: string): Promise<DelegationPolicy> {
  const f = await readPolicyFile(home);
  const m = await import("../verbs/autonomy-run.ts");
  return f.state === "damaged" ? m.LOOK_CEILINGS : m.policyFromFile(f.raw);
}

export async function savePolicy(home: string, p: DelegationPolicy | PolicyV1): Promise<void> {
  await writeJson(paths.policy(home), p);
}

/**
 * What init writes in a brand-new state folder: the Own-account limits (money 0), but no level yet. The human has
 * not picked a path at that point (own profile, or their own profile with the agent let in), so the file must not
 * say "Own account" (UX review S5). `level: "custom"` with exactly these limits is "no level chosen yet".
 */
export const UNCHOSEN_POLICY: DelegationPolicy = { ...INITIAL_POLICY, level: "custom" };
const unchosenText = () => toJson(UNCHOSEN_POLICY) + "\n";

/** True when policy.json is still exactly what init wrote: nobody has chosen a level yet. */
export const levelUnchosen = (text: string | undefined) => text === unchosenText();

/**
 * init in a brand-new state folder (no controller in config.json, no policy.json before this init) writes the first
 * policy.json (the Own-account limits, money 0, no level chosen yet) with an exclusive create: never over an existing
 * file (plan WP2 "Initial policy"). True when it wrote the file.
 */
export async function writeInitialPolicy(home: string): Promise<boolean> {
  await ensureDir(home);
  try {
    await writeFile(paths.policy(home), unchosenText(), { flag: "wx", mode: 0o600 });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
}

/**
 * The agent's own profile now exists (account deploy): a first policy.json that nobody changed becomes Own account
 * (owner decision D1). The limits are byte for byte the same (INITIAL_POLICY against UNCHOSEN_POLICY), so this names
 * the level and loosens nothing; any other file is left alone. True when it wrote the file.
 */
export async function chooseOwnAccount(home: string): Promise<boolean> {
  if (!levelUnchosen((await readPolicyFile(home)).text)) return false;
  await writeFileAtomic(paths.policy(home), toJson(INITIAL_POLICY) + "\n", 0o600);
  return true;
}

/** Day of the UTC calendar (the counters' key). */
export function utcDay(): string {
  return new Date().toISOString().slice(0, 10);
}

/** The day's counters (cache/spend-<YYYY-MM-DD>.json): actions, native wei per chain, token units per "<chainId>:<token>". */
export interface DaySpend {
  day: string;
  count: number;
  native: Record<string, string>;
  tokens: Record<string, string>;
}
export const spendFile = (home: string, day: string) => paths.cache(home, `spend-${day}.json`);

/** The effective value of a per-chain map after the "*" fallback (absent: 0). */
export const perChain = (m: Record<string, string>, chainId: number | string) => BigInt(m[String(chainId)] ?? m["*"] ?? "0");

/** The budget that applies to a token on a chain: "<chain>:<token>", "*:<token>", "<chain>:*", then "*:*". */
export function budgetFor(p: DelegationPolicy, chainId: number | string, token: string): TokenBudget | undefined {
  const t = token.toLowerCase();
  const b = p.tokenBudgets;
  const get = (k: string) => Object.entries(b).find(([key]) => key.toLowerCase() === k)?.[1];
  return get(`${chainId}:${t}`) ?? get(`*:${t}`) ?? get(`${chainId}:*`) ?? get("*:*");
}

/** The one door to the approval chunk (lib/approval.mjs) for the other lazy chunks, so it is bundled exactly once. */
export const loadApproval = () => import("./approval.ts");

/**
 * The one decision for an action (plan WP1): see decide() in approval.ts (a lazy chunk of the bundle, so the
 * order, the per-call checks and the code handling live there). Returns how the action was allowed or throws.
 */
export async function requireConsent(ctx: VerbContext, approvalInput: string | undefined, req: ConsentRequest): Promise<Decision> {
  if (req.risk === "local" || req.risk === "read") return { via: "policy", kind: "action", digest: "" };
  return (await loadApproval()).decide(ctx, approvalInput, req);
}

/**
 * Appends a security event to the local audit log after a consented action (e.g. x402 pay found the agent's own key
 * in paid content). The entry holds only fixed codes and public identifiers, never content; the guard checks it too.
 */
export async function auditEvent(home: string, event: { action: string; event: string; code: string; chainId?: number; [k: string]: unknown }): Promise<void> {
  await ensureDir(home);
  const line = toJson({ at: new Date().toISOString(), ...event }, false) + "\n";
  (await import("./secret-guard.ts")).assertNothingSecretToWrite(line, "the audit log");
  await appendFile(paths.audit(home), line, { mode: 0o600 });
}

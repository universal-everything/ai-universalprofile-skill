// Consent model (J5 "ongoing autonomy"):
//  - local/read verbs never need consent.
//  - write verbs pass with --yes when the action is inside the delegated policy
//    (policy.json: chains, targets, selectors, per-chain native value cap, daily
//    tx count). These limits are enforced by the skill (client side) — the only
//    on-chain limits are what LSP6 enforces (permission bits, AllowedCalls,
//    AllowedERC725YDataKeys). Outside the policy → the human's one-time code (approval.ts).
//  - admin verbs need a code unless policy.allowAdmin is true; secret and config verbs
//    (relayers, RPC/bundler/IPFS endpoints, default profile, aliases) always need a code.
//  - --dry-run never sends; a preview of an action that needs approval issues its code.
// Every consented action is appended to the local audit log (no secrets).
import { appendFile } from "node:fs/promises";
import { toFunctionSelector } from "viem";
import type { ConsentRequest, Decision, VerbContext } from "./types.ts";
import { paths, readJson, writeJson, ensureDir } from "./home.ts";
import { toJson } from "./json.ts";

export interface DelegationPolicy {
  version: 1;
  /** Chains on which the agent may act autonomously ("*" = all configured chains). */
  chains: (number | "*")[];
  /** Allowed targets (checksummed or lowercase) or "*" for any target. */
  targets: (string | "*")[];
  /** Allowed 4-byte selectors or "*" (native value transfers have selector "0x"). */
  selectors: (string | "*")[];
  /** Max native value per transaction per chain, in wei (decimal string). "*" key = default. */
  maxValuePerTx: Record<string, string>;
  /** Max number of write actions per UTC day (all chains). */
  maxTxPerDay: number;
  /** x402 pay only. Decimal USDC per UTC month per chain that the agent may pay with --yes; absent means zero. */
  x402MonthlyUSDC?: string;
  /** x402 pay only. Highest price in decimal USDC of one payment the agent may make with --yes; absent means zero.
   *  A payment above either x402 limit needs the human's --approval for that one payment; the limits never change. */
  x402MaxPerPaymentUSDC?: string;
  /** Allow admin actions (permissions/controllers/ownership/extensions) without a human approval string.
   *  Never covers key-lifecycle ("secret") verbs or changes to this policy itself — those always need a human. */
  allowAdmin: boolean;
  /** Allow token/asset moves and approvals (transfers, approvals, operators, permits, bridges, withdrawals)
   *  with --yes. Default false: each such call needs a human --approval. When true, optionally restrict
   *  to the token contracts listed in `tokenTargets`. */
  allowTokenMoves: boolean;
  /** Token contracts the agent may move/approve autonomously when allowTokenMoves is true ("*" = any). */
  tokenTargets: (string | "*")[];
}

/**
 * Selectors that move assets or grant spending rights. The skill-side policy treats
 * them like native value: autonomous (--yes) only when policy.allowTokenMoves allows it.
 * This is a client-side guard; the on-chain limit is the controller's LSP6 AllowedCalls.
 */
export const VALUE_MOVING_SIGNATURES = [
  // LSP7 / LSP8
  "function transfer(address,address,uint256,bool,bytes)",
  "function transfer(address,address,bytes32,bool,bytes)",
  "function transferBatch(address[],address[],uint256[],bool[],bytes[])",
  "function transferBatch(address[],address[],bytes32[],bool[],bytes[])",
  "function authorizeOperator(address,uint256,bytes)",
  "function authorizeOperator(address,bytes32,bytes)",
  "function increaseAllowance(address,uint256,bytes)",
  // ERC-20 / 721 / 1155 / 2612
  "function transfer(address,uint256)",
  "function transferFrom(address,address,uint256)",
  "function approve(address,uint256)",
  "function increaseAllowance(address,uint256)",
  "function safeTransferFrom(address,address,uint256)",
  "function safeTransferFrom(address,address,uint256,bytes)",
  "function safeTransferFrom(address,address,uint256,uint256,bytes)",
  "function safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)",
  "function setApprovalForAll(address,bool)",
  "function permit(address,address,uint256,uint256,uint8,bytes32,bytes32)",
  // Permit2, WETH, EntryPoint deposit, Hyperlane, CoW
  "function approve(address,address,uint160,uint48)",
  "function transferFrom(address,address,uint160,address)",
  "function withdraw(uint256)",
  "function withdrawTo(address,uint256)",
  "function transferRemote(uint32,bytes32,uint256)",
  "function setPreSignature(bytes,bool)",
] as const;
export const VALUE_MOVING_SELECTORS: ReadonlySet<string> = new Set(VALUE_MOVING_SIGNATURES.map((s) => toFunctionSelector(s).toLowerCase()));

/**
 * Verbs that always need the human's own words, whatever the policy says (allowAdmin included):
 * the policy itself, and which contract is "your profile" on a chain (profile link / unlink),
 * because a wrong link would point the human's assets at someone else's contract.
 */
export const ALWAYS_HUMAN_VERBS: ReadonlySet<string> = new Set(["policy set", "profile link"]);

/**
 * The fee ceiling of a user operation without --max-prefund: 0.01 native units (the most its prefund may charge the
 * profile's EntryPoint deposit). Inside it the agent acts alone; a higher --max-prefund needs the human's code
 * (policy-eval.ts), like any other action above a limit.
 */
export const DEFAULT_USEROP_FEE_CEILING = 10n ** 16n;

export const DEFAULT_POLICY: DelegationPolicy = {
  version: 1,
  chains: ["*"],
  targets: ["*"],
  selectors: ["*"],
  maxValuePerTx: { "*": "0" }, // no native value moves without explicit policy or approval
  maxTxPerDay: 50,
  allowAdmin: false,
  allowTokenMoves: false, // token transfers/approvals/permits need a human approval unless the human enables this
  tokenTargets: ["*"],
};

export async function loadPolicy(home: string): Promise<DelegationPolicy> {
  return { ...DEFAULT_POLICY, ...(await readJson<Partial<DelegationPolicy>>(paths.policy(home), {})) };
}

export async function savePolicy(home: string, p: DelegationPolicy): Promise<void> {
  await writeJson(paths.policy(home), p);
}

interface DailyCounter {
  day: string;
  count: number;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function policyAllows(p: DelegationPolicy, req: ConsentRequest): { ok: boolean; reason?: string } {
  if (req.outside) return { ok: false, reason: req.outside };
  if (req.chainId !== undefined && !p.chains.includes("*") && !p.chains.includes(req.chainId)) return { ok: false, reason: `chain ${req.chainId} is not in policy.chains` };
  if (req.target && !p.targets.includes("*") && !p.targets.map((t) => t.toLowerCase()).includes(req.target.toLowerCase())) return { ok: false, reason: `target ${req.target} is not in policy.targets` };
  if (req.selector !== undefined && !p.selectors.includes("*") && !p.selectors.map((s) => s.toLowerCase()).includes(req.selector.toLowerCase())) return { ok: false, reason: `selector ${req.selector} is not in policy.selectors` };
  if (req.selector && VALUE_MOVING_SELECTORS.has(req.selector.toLowerCase())) {
    if (!p.allowTokenMoves) return { ok: false, reason: `function ${req.selector} moves assets or grants spending rights; policy.allowTokenMoves is false` };
    if (req.target && !p.tokenTargets.includes("*") && !p.tokenTargets.map((t) => t.toLowerCase()).includes(req.target.toLowerCase())) return { ok: false, reason: `token ${req.target} is not in policy.tokenTargets` };
  }
  if (req.value !== undefined && req.value > 0n) {
    const cap = BigInt(p.maxValuePerTx[String(req.chainId)] ?? p.maxValuePerTx["*"] ?? "0");
    if (req.value > cap) return { ok: false, reason: `value ${req.value} wei exceeds policy.maxValuePerTx (${cap} wei) on chain ${req.chainId}` };
  }
  return { ok: true };
}

/**
 * The one decision for an action (plan WP1): see decide() in approval.ts (a lazy chunk of the bundle, so the
 * order, the per-call checks and the code handling live there). Returns how the action was allowed or throws.
 */
export async function requireConsent(ctx: VerbContext, approvalInput: string | undefined, req: ConsentRequest): Promise<Decision> {
  if (req.risk === "local" || req.risk === "read") return { via: "policy", kind: "action", digest: "" };
  return (await import("./approval.ts")).decide(ctx, approvalInput, req);
}

/** Day of the UTC calendar (the daily counter's key). */
export { today as utcDay };
export type { DailyCounter };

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

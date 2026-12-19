// Policy evaluation and the day's counting, behind one seam (plan WP1/WP2).
//
// approval.ts decides HOW an action is allowed (policy, code, host, preview); this module answers the two policy
// questions it asks: does the delegated policy cover this request on its own (evaluatePolicy), and record an action
// that was allowed (recordAction). Policy v2 (session B, WP2):
//  - every call, including the calls nested in execute/executeBatch (of the profile, a vault or another account,
//    and the payloads of a Key Manager execute) up to MAX_NESTING levels, is checked against chains, targets,
//    selectors and the per-transaction native value (SKILL-09/10);
//  - native value per UTC day per chain (maxValuePerDay, "*" fallback) and token amounts per token per day
//    (tokenBudgets; LSP7/ERC-20 amounts, approvals and operator grants at their full amount, NFTs as items). An
//    unlimited approval (>= 2^255) needs a code unless the token's budget is "unlimited"; a token without a budget
//    needs a code; "unlimited" (the 1.x allowTokenMoves conversion) lets any call to that token through;
//  - the relay window (maxRelayValiditySeconds; "unlimited" always needs a code) and the user-operation fee
//    ceiling above the 0.01-native default (session A, kept);
//  - counters in cache/spend-<YYYY-MM-DD>.json (seeded once from the 1.x daily-counter.json of the same UTC day).
//    Actions allowed by a code or the host box count too (Q5): approving never raises a limit.
//
// Only approval.ts imports it (statically), so it stays inside the lazy approval chunk (lib/approval.mjs).
import { readdir, unlink } from "node:fs/promises";
import { decodeFunctionData, parseAbi, toFunctionSelector, type Hex } from "viem";
import type { ConsentCall, ConsentRequest, VerbContext } from "./types.ts";
import { DEFAULT_USEROP_FEE_CEILING, budgetFor, perChain, spendFile, utcDay, type DaySpend, type DelegationPolicy } from "./policy.ts";
import { paths, readJson, writeJson } from "./home.ts";
import { UpError } from "./errors.ts";
import { withLock } from "./lock.ts";
import { TOKEN_SAFE_SELECTORS, TokenCheckUnavailable, delegated, guardTokenMoves, isErc721 } from "./token-guard.ts";
import type { LimitReason } from "../explain/say.ts";

/** How an action that is recorded was allowed (a preview records nothing). */
export type RecordedVia = "policy" | "code" | "host";

/** Gives back what recordAction counted (a send that failed before broadcast). Safe to call more than once. */
export type ReleaseAction = () => Promise<void>;

/**
 * Selectors that move assets or grant spending rights. Each needs a token budget for its target; the ones the
 * amount table below cannot count need a code unless that token's budget is "unlimited".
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

/** The selector of a call's data ("0x" for a plain value transfer). */
const selectorOf = (data: Hex | undefined): Hex => ((data && data.length >= 10 ? data.slice(0, 10).toLowerCase() : "0x") as Hex);
const inList = (list: (string | number)[], v: string) => list.includes("*") || list.some((x) => String(x).toLowerCase() === v.toLowerCase());

/** The request (or one of its calls) against chains, targets, selectors and the per-transaction native value. */
export function policyAllows(p: DelegationPolicy, req: ConsentRequest): { ok: boolean; reason?: string; plain?: LimitReason } {
  // `outside` is the verb's own reason: the approval sentence names it itself, so it has no plain form here
  if (req.outside) return { ok: false, reason: req.outside };
  if (req.chainId !== undefined && !inList(p.chains, String(req.chainId))) return { ok: false, reason: `chain ${req.chainId} is not in policy.chains`, plain: { code: "chain", chainId: req.chainId } };
  if (req.target && !inList(p.targets, req.target)) return { ok: false, reason: `target ${req.target} is not in policy.targets`, plain: { code: "target", chainId: req.chainId } };
  if (req.selector !== undefined && !inList(p.selectors, req.selector)) return { ok: false, reason: `selector ${req.selector} is not in policy.selectors`, plain: { code: "function", chainId: req.chainId } };
  if (req.value !== undefined && req.value > 0n) {
    const cap = perChain(p.maxValuePerTx, req.chainId ?? "*");
    if (req.value > cap) return { ok: false, reason: `value ${req.value} wei exceeds policy.maxValuePerTx (${cap} wei) on chain ${req.chainId}`, plain: nativeCap(p, req.chainId, req.value, cap) };
  }
  return { ok: true };
}

/**
 * A native amount above the per-transaction cap, for the approval sentence: when there is no daily amount at all the
 * human never gave one, which is the reason to name (not the per-transaction number).
 */
function nativeCap(p: DelegationPolicy, chainId: number | undefined, amount: bigint, cap: bigint): LimitReason {
  const day = perChain(p.maxValuePerDay, chainId ?? "*");
  return day === 0n ? { code: "native-per-day", chainId, amount: amount.toString(), cap: "0" } : { code: "native-per-tx", chainId, amount: amount.toString(), cap: cap.toString() };
}

// ---------------------------------------------------------------------------
// Nested calls (execute / executeBatch inside a call)
// ---------------------------------------------------------------------------

/** Calls nested deeper than this (execute inside execute inside execute …) are not unpacked: a code is needed. */
export const MAX_NESTING = 3;
const NEST_ABI = parseAbi([
  "function execute(uint256,address,uint256,bytes)", // ERC725X (profile, vault)
  "function executeBatch(uint256[],address[],uint256[],bytes[])",
  "function execute(bytes)", // LSP6 Key Manager
  "function executeBatch(uint256[],bytes[])",
  "function batchCalls(bytes[])", // LSP0 / LSP9 / LSP7 / LSP8: each payload is a call of the contract to itself
]);
const NEST = Object.fromEntries(NEST_ABI.map((f) => [toFunctionSelector(f).toLowerCase(), f.inputs.length])) as Record<string, number>;
const BATCH_CALLS = toFunctionSelector("function batchCalls(bytes[])").toLowerCase();
const RELAY_SELECTORS = new Set(["function executeRelayCall(bytes,uint256,uint256,bytes)", "function executeRelayCallBatch(bytes[],uint256[],uint256[],uint256[],bytes[])"].map((s) => toFunctionSelector(s).toLowerCase()));

/** The calls one call makes on: undefined when it nests nothing, else its inner calls or why they cannot be checked. */
function innerCalls(c: ConsentCall): { calls: ConsentCall[] } | { reason: string } | undefined {
  const sel = selectorOf(c.data);
  if (RELAY_SELECTORS.has(sel)) return { reason: "a signed relay call made from inside a call is not checked on its own" };
  if (!(sel in NEST)) return undefined;
  let d;
  try {
    d = decodeFunctionData({ abi: NEST_ABI, data: c.data });
  } catch {
    return { reason: `function ${sel} looks like execute but its calls could not be decoded` };
  }
  const a = d.args as unknown as any[];
  // a DELEGATECALL runs foreign code in the caller's storage: nothing after it can be checked (fail closed)
  const checkedOps = (calls: ConsentCall[]) => (calls.some((x) => x.operation === 4) ? { reason: "a nested DELEGATECALL is not checked on its own" } : { calls });
  if (sel === BATCH_CALLS) return { calls: (a[0] as Hex[]).map((data) => ({ to: c.to, value: 0n, data })) };
  if (a.length === 4 && !Array.isArray(a[0])) return checkedOps([{ operation: Number(a[0]), to: a[1], value: BigInt(a[2]), data: a[3] }]);
  if (a.length === 4) {
    const [ops, tos, values, datas] = a as [bigint[], Hex[], bigint[], Hex[]];
    if (ops.length !== tos.length || tos.length !== values.length || values.length !== datas.length) return { reason: "executeBatch with lists of different lengths" };
    return checkedOps(ops.map((op, i) => ({ operation: Number(op), to: tos[i] as any, value: BigInt(values[i]), data: datas[i] })));
  }
  // a Key Manager's execute(bytes) / executeBatch(uint256[],bytes[]): each payload must itself be an ERC725X execute
  const payloads: Hex[] = a.length === 1 ? [a[0]] : a[1];
  const out: ConsentCall[] = [];
  for (const payload of payloads) {
    const r = innerCalls({ to: c.to, value: 0n, data: payload });
    if (!r || "reason" in r || NEST[selectorOf(payload)] !== 4) return { reason: "a Key Manager call whose payload is not an execute/executeBatch is not checked on its own" };
    out.push(...r.calls);
  }
  return { calls: out };
}

/** Every call of a request with the calls nested in them (fails closed beyond MAX_NESTING levels or on anything undecodable). */
export function expandCalls(calls: ConsentCall[], depth = 0): { calls: ConsentCall[]; reason?: string } {
  const out: ConsentCall[] = [];
  for (const c of calls) {
    out.push(c);
    const inner = innerCalls(c);
    if (!inner) continue;
    if ("reason" in inner) return { calls: out, reason: `call to ${c.to}: ${inner.reason}` };
    if (depth + 1 > MAX_NESTING) return { calls: out, reason: `calls nested more than ${MAX_NESTING} levels deep (execute inside execute) are not checked on their own` };
    const r = expandCalls(inner.calls, depth + 1);
    out.push(...r.calls);
    if (r.reason) return { calls: out, reason: r.reason };
  }
  return { calls: out };
}

/**
 * The native value a list of calls sends in one transaction: per call the larger of its own value and what its nested
 * calls send (a pass-through through a vault counts once; nested calls that send more than they receive count in full).
 */
function nativeOf(calls: ConsentCall[], depth = 0): bigint {
  let total = 0n;
  for (const c of calls) {
    const inner = depth < MAX_NESTING ? innerCalls(c) : undefined;
    const nested = inner && "calls" in inner ? nativeOf(inner.calls, depth + 1) : 0n;
    total += c.value > nested ? c.value : nested;
  }
  return total;
}

// ---------------------------------------------------------------------------
// Token amounts
// ---------------------------------------------------------------------------

type Amount = { amount: bigint; grant?: boolean };
type Rule = (args: any[], nft: () => Promise<boolean>) => Promise<Amount> | Amount;
const sum = (xs: readonly bigint[]) => xs.reduce((t, x) => t + BigInt(x), 0n);
/** What a call moves or grants on its target token: units (LSP7, ERC-20), items (LSP8, ERC-721, ERC-1155 quantities). */
const AMOUNT_RULES: [string, Rule][] = [
  ["function transfer(address,address,uint256,bool,bytes)", (a) => ({ amount: a[2] })], // LSP7
  ["function transferBatch(address[],address[],uint256[],bool[],bytes[])", (a) => ({ amount: sum(a[2]) })],
  ["function authorizeOperator(address,uint256,bytes)", (a) => ({ amount: a[1], grant: true })],
  ["function increaseAllowance(address,uint256,bytes)", (a) => ({ amount: a[1], grant: true })],
  ["function transfer(address,address,bytes32,bool,bytes)", () => ({ amount: 1n })], // LSP8
  ["function transferBatch(address[],address[],bytes32[],bool[],bytes[])", (a) => ({ amount: BigInt(a[2].length) })],
  ["function authorizeOperator(address,bytes32,bytes)", () => ({ amount: 1n })],
  ["function transfer(address,uint256)", (a) => ({ amount: a[1] })], // ERC-20
  ["function transferFrom(address,address,uint256)", async (a, nft) => ((await nft()) ? { amount: 1n } : { amount: a[2] })], // ERC-20 or ERC-721
  ["function approve(address,uint256)", async (a, nft) => ((await nft()) ? { amount: 1n } : { amount: a[1], grant: true })],
  ["function increaseAllowance(address,uint256)", (a) => ({ amount: a[1], grant: true })],
  ["function safeTransferFrom(address,address,uint256)", () => ({ amount: 1n })], // ERC-721
  ["function safeTransferFrom(address,address,uint256,bytes)", () => ({ amount: 1n })],
  ["function safeTransferFrom(address,address,uint256,uint256,bytes)", (a) => ({ amount: a[3] })], // ERC-1155
  ["function safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)", (a) => ({ amount: sum(a[3]) })],
];
const AMOUNT_ABI = parseAbi(AMOUNT_RULES.map(([s]) => s));
const RULE_BY_SELECTOR = new Map(AMOUNT_RULES.map(([s, r]) => [toFunctionSelector(s).toLowerCase(), r]));
/** An approval or operator grant at or above this is unlimited: a code, unless the token's budget is "unlimited". */
export const UNLIMITED_GRANT = 2n ** 255n;

/** What one request spends: native wei (on its chain) and token units per token (lowercase address). */
export interface Usage {
  native: bigint;
  tokens: Map<string, bigint>;
}

const tokenKey = (chainId: number, token: string) => `${chainId}:${token.toLowerCase()}`;
const COUNTER_LOCK = "counter";
const legacyCounter = (home: string) => paths.cache(home, "daily-counter.json");

/** Today's counters; the first read of a day seeds the action count from the 1.x daily-counter.json of the same day. */
async function readSpend(home: string, day = utcDay()): Promise<DaySpend> {
  const s = await readJson<Partial<DaySpend> | null>(spendFile(home, day), null);
  if (s && s.day === day) return { day, count: Number(s.count) || 0, native: { ...s.native }, tokens: { ...s.tokens } };
  const old = await readJson<{ day?: string; count?: number }>(legacyCounter(home), {});
  return { day, count: old.day === day ? Number(old.count) || 0 : 0, native: {}, tokens: {} };
}

/**
 * Why the request is outside the policy (first reason) and what it spends. Reads only (previews call it too). A call
 * whose amount cannot be known (RPC down) is not counted and gives the reason; a token check that cannot be answered
 * fails closed.
 */
async function analyse(ctx: VerbContext, policy: DelegationPolicy, req: ConsentRequest): Promise<{ reason?: string; plain?: LimitReason; usage: Usage }> {
  const usage: Usage = { native: 0n, tokens: new Map() };
  let reason: string | undefined;
  let plain: LimitReason | undefined;
  /** The first reason stands; `p` is the same reason in a form the approval sentence can put into plain words. */
  const why = (r: string, p?: LimitReason) => {
    if (reason === undefined) plain = p;
    return (reason ??= r);
  };
  const top = policyAllows(policy, req);
  if (!top.ok) why(top.reason!, top.plain);
  // a user operation's fee ceiling above the default (exec userop --max-prefund) is a limit the agent cannot raise alone
  if (req.feeCeiling !== undefined && req.feeCeiling > DEFAULT_USEROP_FEE_CEILING) why(`fee ceiling ${req.feeCeiling} wei is above the default ${DEFAULT_USEROP_FEE_CEILING} wei (0.01 native)`, { code: "fee-ceiling", chainId: req.chainId, amount: req.feeCeiling.toString(), cap: DEFAULT_USEROP_FEE_CEILING.toString() });
  if (req.relayValidity !== undefined) {
    const w = req.relayValidity === "unlimited" ? undefined : BigInt(req.relayValidity);
    if (w === undefined) why("the relay call would be valid without end (no validity limit)", { code: "relay-unlimited" });
    else if (w > BigInt(policy.maxRelayValiditySeconds)) why(`the relay call would stay valid for ${w} s, longer than policy.maxRelayValiditySeconds (${policy.maxRelayValiditySeconds} s)`, { code: "relay-window", amount: w.toString(), cap: String(policy.maxRelayValiditySeconds) });
  }
  const expanded = expandCalls(req.calls ?? []);
  if (expanded.reason) why(expanded.reason, { code: "uncounted" });
  for (const c of expanded.calls) {
    const v = policyAllows(policy, { ...req, calls: undefined, outside: undefined, target: c.to, selector: selectorOf(c.data), value: c.value });
    if (!v.ok) why(`call to ${c.to}: ${v.reason}`, v.plain);
  }
  // native value of the whole transaction: the larger of the request's own value and what its calls send (nested ones
  // included), so a value moved only by nested calls or only by the request (an EntryPoint withdrawal) is counted and
  // checked against the per-transaction cap as one amount
  const callsNative = nativeOf(req.calls ?? []);
  usage.native = (req.value ?? 0n) > callsNative ? (req.value ?? 0n) : callsNative;
  if (usage.native > 0n) {
    const cap = perChain(policy.maxValuePerTx, req.chainId ?? "*");
    if (usage.native > cap) why(`the transaction sends ${usage.native} wei in total, above policy.maxValuePerTx (${cap} wei) on chain ${req.chainId}`, nativeCap(policy, req.chainId, usage.native, cap));
  }
  const chainId = req.chainId;
  // the selector rules (amounts, value-moving functions) for writes and admin actions alike (1.x checked value-moving
  // selectors for every risk class); the RPC probe of unknown functions on token contracts for writes only
  if ((req.risk === "write" || req.risk === "admin") && chainId !== undefined) {
    const spend = await readSpend(ctx.home);
    // a request without calls but with a target and selector is checked as that one call (its amount is unknown)
    const checked = req.calls?.length ? expanded.calls : req.target && req.selector ? [{ to: req.target, value: req.value ?? 0n, data: req.selector }] : [];
    for (const c of checked) {
      const sel = selectorOf(c.data);
      // an execute/executeBatch only carries the calls checked on their own (expandCalls); a contract's own batchCalls
      // is checked as well (on a token without an "unlimited" budget it needs a code, like any other wrapper)
      if (sel === "0x" || TOKEN_SAFE_SELECTORS.has(sel) || (sel in NEST && sel !== BATCH_CALLS)) continue;
      const rule = RULE_BY_SELECTOR.get(sel);
      const budget = budgetFor(policy, chainId, c.to);
      // "unlimited" without a per-transaction amount: any call to that token passes (1.x allowTokenMoves)
      if (budget?.perDay === "unlimited" && budget.perTx === undefined) continue;
      if (rule) {
        let a: Amount | undefined;
        let unknown: string | undefined;
        try {
          const d = decodeFunctionData({ abi: AMOUNT_ABI, data: c.data });
          a = await rule([...((d.args ?? []) as unknown[])], () => isErc721(ctx, chainId, c.to));
        } catch (e) {
          unknown = e instanceof TokenCheckUnavailable ? `could not check whether ${c.to} is an ERC-721 token (RPC error), so the amount of function ${sel} is unknown` : `function ${sel} on ${c.to}: its amount could not be decoded`;
        }
        const key = tokenKey(chainId, c.to);
        const total = (usage.tokens.get(key) ?? 0n) + BigInt(a?.amount ?? 0n);
        if (a) usage.tokens.set(key, total);
        if (!budget) why(`token ${c.to}: function ${sel} moves assets or grants spending rights and policy.tokenBudgets has no budget for this token`, { code: "token-no-budget", chainId, token: c.to });
        else if (!a) why(unknown!, { code: "uncounted", chainId, token: c.to });
        else if (a.grant && BigInt(a.amount) >= UNLIMITED_GRANT && budget.perDay !== "unlimited") why(`token ${c.to}: an unlimited approval or operator grant needs the human's code (its budget is not "unlimited")`, { code: "unlimited-grant", chainId, token: c.to });
        else if (budget.perTx !== undefined && total > BigInt(budget.perTx)) why(`token ${c.to}: ${total} in this transaction is above its per-transaction budget (${budget.perTx})`, { code: "token-per-tx", chainId, token: c.to, amount: total.toString(), cap: budget.perTx });
        else if (budget.perDay !== "unlimited" && BigInt(spend.tokens[key] ?? "0") + total > BigInt(budget.perDay)) why(`token ${c.to}: ${a.amount} would bring today's total to ${BigInt(spend.tokens[key] ?? "0") + total}, above its daily budget (${budget.perDay}) on chain ${chainId}`, { code: "token-per-day", chainId, token: c.to, amount: total.toString(), cap: budget.perDay, used: spend.tokens[key] ?? "0" });
        continue;
      }
      if (delegated(policy, chainId, c.to)) continue;
      // a token the human named in tokenBudgets with a finite limit: a call whose amount cannot be counted needs a code
      // (no RPC probe needed: the human said it is a token)
      const named = [`*:${c.to.toLowerCase()}`, `${chainId}:${c.to.toLowerCase()}`];
      if (budget && Object.keys(policy.tokenBudgets).some((k) => named.includes(k.toLowerCase()))) {
        why(`function ${sel} on token ${c.to} cannot be counted against its budget in policy.tokenBudgets (only an "unlimited" budget without perTx covers it)`, { code: "uncounted", chainId, token: c.to });
        continue;
      }
      if (VALUE_MOVING_SELECTORS.has(sel)) {
        why(`function ${sel} on ${c.to} moves assets or grants spending rights that cannot be counted against a budget (only an "unlimited" token budget covers it)`, { code: "uncounted", chainId, token: c.to });
        continue;
      }
      if (req.risk !== "write") continue;
      try {
        await guardTokenMoves(ctx, policy, { ...req, calls: [{ to: c.to, value: c.value, data: c.data }] });
      } catch (e) {
        if (e instanceof UpError && e.code === "POLICY_DENIED") why(e.message.replace(/^outside the delegated policy: /, ""), { code: "token-no-budget", chainId, token: c.to });
        else throw e;
      }
    }
  }
  if (usage.native > 0n && chainId !== undefined) {
    const spend = await readSpend(ctx.home);
    const cap = perChain(policy.maxValuePerDay, chainId);
    const after = BigInt(spend.native[String(chainId)] ?? "0") + usage.native;
    if (after > cap) why(`value ${usage.native} wei would bring today's native total on chain ${chainId} to ${after} wei, above policy.maxValuePerDay (${cap} wei)`, { code: "native-per-day", chainId, amount: usage.native.toString(), cap: cap.toString(), used: spend.native[String(chainId)] ?? "0" });
  }
  return { reason, plain, usage };
}

/** What evaluatePolicy found for a request, for recordAction (decide() passes the same request object to both). */
const analysed = new WeakMap<ConsentRequest, Usage>();

/**
 * Why the delegated policy does not cover this request on its own (undefined: inside the limits). Checks the
 * request and every one of its calls (nested ones too; SKILL-09: one disallowed call in a batch is never hidden
 * behind the first), the relay window, the fee ceiling, token budgets, native value per day and the day's count.
 */
export async function evaluatePolicy(ctx: VerbContext, policy: DelegationPolicy, req: ConsentRequest): Promise<string | undefined> {
  const { reason, plain, usage } = await analyse(ctx, policy, req);
  analysed.set(req, usage);
  if (plain) plainReasons.set(req, plain);
  if (reason) return reason;
  const spend = await readSpend(ctx.home);
  if (spend.count >= policy.maxTxPerDay) {
    plainReasons.set(req, { code: "actions-per-day", cap: String(policy.maxTxPerDay), used: String(spend.count) });
    return `daily limit of ${policy.maxTxPerDay} autonomous actions reached`;
  }
  return undefined;
}

/** Why evaluatePolicy found a request outside the limits, in the form the approval sentence puts into plain words (UX S3). */
const plainReasons = new WeakMap<ConsentRequest, LimitReason>();
export const limitReasonOf = (req: ConsentRequest): LimitReason | undefined => plainReasons.get(req);

const add = (m: Record<string, string>, k: string, v: bigint) => {
  const n = BigInt(m[k] ?? "0") + v;
  if (n > 0n) m[k] = n.toString();
  else delete m[k];
};

/** Deletes counter files older than 31 days (one small file per day). */
async function prune(home: string, day: string): Promise<void> {
  const cutoff = new Date(Date.parse(day) - 31 * 86_400_000).toISOString().slice(0, 10);
  try {
    for (const n of await readdir(paths.cache(home))) {
      const m = /^spend-(\d{4}-\d{2}-\d{2})\.json$/.exec(n);
      if (m && m[1] < cutoff) await unlink(paths.cache(home, n)).catch(() => {});
    }
  } catch {}
}

/**
 * Records an allowed action (policy, code or host: each counts toward the day's actions and amounts, Q5) under the
 * counter's own lock, and returns how to give it back (a send that failed before broadcast).
 */
export async function recordAction(ctx: VerbContext, policy: DelegationPolicy, req: ConsentRequest, _via: RecordedVia): Promise<ReleaseAction | undefined> {
  const home = ctx.home;
  let usage = analysed.get(req);
  if (!usage) usage = await analyse(ctx, policy, req).then((r) => r.usage, () => ({ native: 0n, tokens: new Map<string, bigint>() }));
  const u = usage;
  const chain = req.chainId === undefined ? undefined : String(req.chainId);
  const apply = (s: DaySpend, sign: 1n | -1n) => {
    s.count = Math.max(0, s.count + Number(sign));
    if (chain !== undefined && u.native > 0n) add(s.native, chain, sign * u.native);
    for (const [k, v] of u.tokens) add(s.tokens, k, sign * v);
  };
  const day = await withLock(home, COUNTER_LOCK, async () => {
    const s = await readSpend(home);
    const fresh = !(await readJson<unknown>(spendFile(home, s.day), null));
    apply(s, 1n);
    await writeJson(spendFile(home, s.day), s);
    if (fresh) await prune(home, s.day);
    return s.day;
  });
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    await withLock(home, COUNTER_LOCK, async () => {
      if (day !== utcDay()) return;
      const s = await readSpend(home, day);
      apply(s, -1n);
      await writeJson(spendFile(home, day), s);
    });
  };
}

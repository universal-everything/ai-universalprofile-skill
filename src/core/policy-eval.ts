// Policy evaluation and the day's counting, behind one seam (plan WP1/WP2).
//
// approval.ts decides HOW an action is allowed (policy, code, host, preview); this module answers the two policy
// questions it asks: does the delegated policy cover this request on its own (evaluatePolicy), and record an action
// that was allowed (recordAction). Session B owns this file (WP2: spend-<YYYY-MM-DD>.json, maxValuePerDay,
// tokenBudgets, maxRelayValiditySeconds, counting approved actions' amounts, releasing a reservation when a send fails
// before broadcast) and fills it in without touching approval.ts.
//
// Only approval.ts imports it (statically), so it stays inside the lazy approval chunk (lib/approval.mjs).
import type { ConsentRequest, Hex, VerbContext } from "./types.ts";
import { DEFAULT_USEROP_FEE_CEILING, policyAllows, utcDay, type DailyCounter, type DelegationPolicy } from "./policy.ts";
import { paths, readJson, writeJson } from "./home.ts";
import { UpError } from "./errors.ts";
import { withLock } from "./lock.ts";
import { guardTokenMoves } from "./token-guard.ts";

/** How an action that is recorded was allowed (a preview records nothing). */
export type RecordedVia = "policy" | "code" | "host";

/** Gives back what recordAction counted (a send that failed before broadcast). Safe to call more than once. */
export type ReleaseAction = () => Promise<void>;

/** The selector of a call's data ("0x" for a plain value transfer). */
const selectorOf = (data: Hex | undefined): Hex => ((data && data.length >= 10 ? data.slice(0, 10).toLowerCase() : "0x") as Hex);

const counterFile = (home: string) => paths.cache(home, "daily-counter.json");
/** The counter's own lock: a leaf lock, never held together with "approvals" (no lock-order cycle). */
const COUNTER_LOCK = "counter";

/**
 * Why the delegated policy does not cover this request on its own (undefined: inside the limits). Checks the
 * request and every one of its calls (SKILL-09: one disallowed call in a batch is never hidden behind the
 * first), the token guard for writes, and the day's count.
 */
export async function evaluatePolicy(ctx: VerbContext, policy: DelegationPolicy, req: ConsentRequest): Promise<string | undefined> {
  const top = policyAllows(policy, req);
  if (!top.ok) return top.reason;
  // a user operation's fee ceiling above the default (exec userop --max-prefund) is a limit the agent cannot raise alone
  if (req.feeCeiling !== undefined && req.feeCeiling > DEFAULT_USEROP_FEE_CEILING) return `fee ceiling ${req.feeCeiling} wei is above the default ${DEFAULT_USEROP_FEE_CEILING} wei (0.01 native)`;
  for (const c of req.calls ?? []) {
    const v = policyAllows(policy, { ...req, calls: undefined, outside: undefined, target: c.to, selector: selectorOf(c.data), value: c.value });
    if (!v.ok) return `call to ${c.to}: ${v.reason}`;
  }
  if (req.risk === "write") {
    try {
      await guardTokenMoves(ctx, policy, req);
    } catch (e) {
      if (e instanceof UpError && e.code === "POLICY_DENIED") return e.message.replace(/^outside the delegated policy: /, "");
      throw e;
    }
  }
  const c = await readJson<DailyCounter>(counterFile(ctx.home), { day: utcDay(), count: 0 });
  if (c.day === utcDay() && c.count >= policy.maxTxPerDay) return `daily limit of ${policy.maxTxPerDay} autonomous actions reached`;
  return undefined;
}

/**
 * Records an allowed action (policy, code or host: each counts toward the day's actions, Q5) under the counter's own
 * lock, and returns how to give it back. Session A counts one action; session B adds the amounts (native per chain,
 * tokens) and the reservation semantics.
 */
export async function recordAction(ctx: VerbContext, _policy: DelegationPolicy, _req: ConsentRequest, _via: RecordedVia): Promise<ReleaseAction | undefined> {
  const home = ctx.home;
  const day = await withLock(home, COUNTER_LOCK, async () => {
    const c = await readJson<DailyCounter>(counterFile(home), { day: utcDay(), count: 0 });
    const cur = c.day === utcDay() ? c : { day: utcDay(), count: 0 };
    await writeJson(counterFile(home), { day: cur.day, count: cur.count + 1 });
    return cur.day;
  });
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    await withLock(home, COUNTER_LOCK, async () => {
      const c = await readJson<DailyCounter>(counterFile(home), { day: utcDay(), count: 0 });
      if (c.day === day && c.count > 0) await writeJson(counterFile(home), { day: c.day, count: c.count - 1 });
    });
  };
}

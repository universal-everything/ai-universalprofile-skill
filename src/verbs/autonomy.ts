// Policy and autonomy verbs (plan WP2): policy show / set / preset, autonomy show. This file only declares them;
// the code is in autonomy-run.ts, loaded on demand (the bundle's lib/autonomy.mjs).
import { defineVerb } from "../core/verbs.ts";
import { UpError } from "../core/errors.ts";
import { loadExplain } from "../explain/load.ts";
// shared by the x402, approval and autonomy chunks: it must stay part of app.mjs (one copy, build/build.mjs)
import "../x402/suspension.ts";

const run = () => import("./autonomy-run.ts");

defineVerb({
  name: "policy show",
  group: "setup",
  summary: "Show the effective delegated-autonomy policy (version 2; a 1.x file is shown converted, each conversion named).",
  risk: "local",
  params: [],
  run: (ctx) => run().then((m) => m.runPolicyShow(ctx)),
});

defineVerb({
  name: "policy set",
  group: "setup",
  summary: "Change the delegated-autonomy limits (JSON; omitted fields keep their value). Loosening needs the human's LIMIT code, tightening an action code.",
  description:
    'Fields: chains, targets, selectors, maxValuePerTx and maxValuePerDay {chainId|"*": wei}, maxTxPerDay, tokenBudgets {"<chainId|*>:<token|*>": {perDay: units|"unlimited", perTx?}}, signing.siweDomains, maxRelayValiditySeconds, allowAdmin, x402MonthlyUSDC, x402MaxPerPaymentUSDC, budget.sourceProfile. ' +
    "A 1.x document (allowTokenMoves, tokenTargets) is converted. Not level (use policy preset). If x402 pay is suspended, saving lifts it (shown as liftsX402Suspension; LIMIT): approve only after the leaked key was replaced.",
  risk: "admin",
  params: [{ name: "policy", type: "json", description: "Policy fields (JSON).", positional: 0, required: true }],
  run: (ctx, a) => run().then((m) => m.runPolicySet(ctx, a)),
});

defineVerb({
  name: "policy preset",
  group: "setup",
  summary: "Set the autonomy level (look, social, ask-me, budget, own-account): writes its local limits; needs the human's LEVEL code.",
  description: "Amounts only for budget and own-account (default 0). Shows the level's worst case. The on-chain side: permissions recommend --level / permissions authorize-link --level.",
  risk: "admin",
  params: [
    { name: "level", type: "string", description: "look | social | ask-me | budget | own-account", positional: 0, required: true, enum: ["look", "social", "ask-me", "budget", "own-account"] },
    { name: "native-per-day", type: "string", description: 'Native value per UTC day per chain (wei or "5 lyx").' },
    { name: "native-per-tx", type: "string", description: "Native value per transaction (default: the per-day amount)." },
    { name: "token", type: "string[]", description: "Token budgets <address>:<perDay>[:<perTx>] in raw units (NFTs: items), or :unlimited." },
    { name: "siwe-domain", type: "string[]", description: "Sites the agent may sign in to (EIP-4361) without a code." },
    { name: "targets", type: "string[]", description: "budget: contracts the agent may call (default any)." },
    { name: "source-profile", type: "string", description: "budget: the human's profile its allowances come from." },
    { name: "max-tx-per-day", type: "number", description: "Actions per day (default 50)." },
  ],
  examples: ["up policy preset budget --native-per-day 5lyx --source-profile 0x… --dry-run", "up policy preset own-account --native-per-day 1lyx --approval \"LEVEL <code from the human>\""],
  run: (ctx, a) => run().then((m) => m.runPolicyPreset(ctx, a)),
});

defineVerb({
  name: "autonomy show",
  group: "setup",
  summary: "What the agent does alone, what needs the human's code, the worst case, today's use, and the agent key's on-chain permissions and balances.",
  risk: "read",
  params: [{ name: "offline", type: "boolean", description: "Skip the on-chain part." }],
  run: (ctx, a) => run().then((m) => m.runAutonomyShow(ctx, a)),
});

defineVerb({
  name: "activity",
  group: "setup",
  summary: 'What the agent did, in plain words, from the audit log: per day or since a time ("What did you do today?"). Amounts in coin units.',
  description: "Each line says what was done, on which network, whether it was done alone inside the limits or approved by the human, and whether it finished (an action without a recorded result is reported as started). data.say is ready to show. Times are UTC.",
  risk: "local",
  params: [
    { name: "since", type: "string", description: 'Start of the period: today (default), yesterday, 24h, 7d, a date (2026-12-19) or an ISO time.' },
    { name: "day", type: "string", description: "One UTC day (YYYY-MM-DD); overrides --since." },
    { name: "limit", type: "integer", description: "Most recent items to return (default 200)." },
  ],
  // without the explain chunk there is no summary: said in a plain sentence, never as an internal error with a path
  run: (ctx, a) =>
    loadExplain().then(
      (m) => m.runActivity(ctx, a),
      () => {
        throw new UpError("NOT_SUPPORTED", "the activity summary is not available: a file of the skill is missing or damaged (scripts/lib/explain.mjs)", {
          hint: "up doctor checks the installed scripts; reinstall the skill from a release. The audit log itself is untouched",
          details: { say: "I can't put together what I did right now: a part of my skill is missing on this computer. The record of what I did is still there." },
        });
      },
    ),
});

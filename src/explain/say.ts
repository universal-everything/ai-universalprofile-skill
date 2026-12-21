// The sentences a human reads when a code is needed (UX review M1–M3, S2, S3), the plain words for limits and
// levels (M3, M7), and the plain sentence of a failure (S6). Pure: the callers hand in names and units.
//
// Rules for every sentence here: amounts in coin units with their symbol, networks by name, short addresses, the
// reason a code is needed. No wei, no function selectors, no verb names in brackets, no file names, no "chain 42".
// The sentence is never part of what a code is bound to: the digest (approval.ts digestOf) is unchanged.
import type { ApprovalKind, ConsentRequest } from "../core/types.ts";
import type { DelegationPolicy, Level } from "../core/policy.ts";
import { approx, duration, formatUnits, joinAnd, plural, safeHost, safeLabel, shortAddress, tokenAmount, untrusted } from "./format.ts";
import type { Explanation, Lookup, TokenFacts } from "./types.ts";

/** Why the limits do not cover an action, as policy-eval.ts found it (structured, so it can be said in plain words). */
export interface LimitReason {
  code:
    | "native-per-tx" | "native-per-day" | "token-no-budget" | "token-per-tx" | "token-per-day" | "unlimited-grant" | "actions-per-day"
    | "chain" | "target" | "function" | "relay-window" | "relay-unlimited" | "fee-ceiling" | "uncounted" | "admin" | "limits" | "other";
  chainId?: number;
  token?: string;
  /** Base units (wei, token units) or seconds, as decimal strings. */
  amount?: string;
  cap?: string;
  used?: string;
}

export interface Words {
  /** A network's name ("LUKSO"), or "network 123" for one the registry does not know. */
  chain(chainId: number | string): string;
  /** A network's coin ("LYX"). */
  symbol(chainId: number | string): string;
  /** The network amounts without their own entry are shown in (the default network), if there is one. */
  defaultChain?: number;
  tokens?: Record<string, TokenFacts>;
}

const coins = (wei: string | bigint, chainId: number | string, w: Words) => `${approx(formatUnits(BigInt(wei), 18))} ${w.symbol(chainId)}`;
const tokenOf = (token: string, amount: string | bigint, w: Words) => tokenAmount(token, amount, { tokens: w.tokens ?? {} });

/** The reason clause of a confirmation (S3): "that's above your daily limit of 5 LYX (3 LYX already used today)". */
export function whyInWords(r: LimitReason, w: Words): string {
  const c = r.chainId ?? w.defaultChain ?? "*";
  switch (r.code) {
    case "native-per-day":
      if (!r.cap || r.cap === "0") return "you haven't given me a daily amount to spend on my own";
      return `that's above your daily limit of ${coins(r.cap, c, w)}${r.used && r.used !== "0" ? ` (${coins(r.used, c, w)} already used today)` : ""}`;
    case "native-per-tx":
      if (!r.cap || r.cap === "0") return "you haven't given me an amount I may send on my own";
      return `that's above the ${coins(r.cap, c, w)} I may send in one go`;
    case "token-no-budget":
      return "this token has no budget yet";
    case "token-per-tx":
      return r.token && r.cap ? `that's above what I may move of this token in one go (${tokenOf(r.token, r.cap, w)})` : "that's above what I may move of this token in one go";
    case "token-per-day":
      return r.token && r.cap ? `that's above this token's daily budget of ${tokenOf(r.token, r.cap, w)}${r.used && r.used !== "0" ? ` (${tokenOf(r.token, r.used, w)} already used today)` : ""}` : "that's above this token's daily budget";
    case "unlimited-grant":
      return "an unlimited allowance always needs your OK";
    case "actions-per-day":
      return r.cap === "0" ? "I'm set to ask you for every action" : `I've used today's ${r.cap ?? ""} actions`.replace("  ", " ");
    case "chain":
      return `${r.chainId !== undefined ? w.chain(r.chainId) : "this network"} isn't a network I may act on alone`;
    case "target":
      return "this address isn't on my list of contracts I may use alone";
    case "function":
      return "this kind of call isn't on my list of things I may do alone";
    case "relay-unlimited":
      return "the signed call would stay valid without an end";
    case "relay-window":
      return `the signed call would stay valid for ${duration(Number(r.amount ?? 0))}, longer than my limit of ${duration(Number(r.cap ?? 0))}`;
    case "fee-ceiling":
      return `its fee could reach ${coins(r.amount ?? "0", c, w)}, above my usual ceiling of ${coins(r.cap ?? "0", c, w)}`;
    case "uncounted":
      return "it moves assets in a way I can't count against a budget";
    case "admin":
      return "changing who controls the profile, or what its controllers may do, always needs your OK";
    case "limits":
      return "any change to my limits needs your OK, also one that only lowers them";
    default:
      return "it is outside what I may do on my own";
  }
}

const UNSHOWN_SITE = "a website whose name I can't show safely";
const TYPED_DATA_REASON = ") can authorise actions off-chain: ";

/**
 * The signing verbs (lsp/sign-run.ts) put names from what is signed into their reason and description: a type's
 * name, an app's name, a website's. Those sentences are bound to the code as they are, so the names are taken out
 * of them here: a website's name is shown only as a plain host name, a type's name cleaned and in quotes, and an
 * app's name not at all (the explanation of the signature names it). None of them can end the sentence or add one.
 */
function isolateNames(text: string): string {
  // "<type>" typed data (<app>) can authorise actions off-chain: …
  const typed = text.lastIndexOf(TYPED_DATA_REASON);
  if (text.startsWith('"') && typed > 0) return `this structured data${text.slice(typed + 1)}`;
  // sign "<type>" typed data (hash 0x…) as profile
  const described = text.lastIndexOf('" typed data (hash 0x');
  if (text.startsWith('sign "') && described > 0) return `sign "${safeLabel(text.slice(6, described), 40) ?? "unknown"}${text.slice(described)}`;
  // a website's name, with the full stop, comma or semicolon that follows it in the sentence
  const site = (name: string) => {
    const end = /[;,.]*$/.exec(name)![0];
    return `${safeHost(name.slice(0, name.length - end.length)) ?? UNSHOWN_SITE}${end}`;
  };
  return text
    .replace(/^sign-in for (\S+)(?= which is not in policy\.signing\.siweDomains: )/, (_m, d: string) => `sign-in for ${site(d)}`)
    .replace(/^the sign-in message's URI host \(([^]*)\) is not its domain (\S+)/, (_m, h: string, d: string) => `the sign-in message's URI host (${safeHost(h) ?? "one I can't show safely"}) is not its domain ${site(d)}`);
}

/**
 * A verb's own reason (`needsHuman`, `outside`) for a sentence: networks by name, no flags. It can quote what the
 * action carries, so it is cleaned and cut like any text from outside, and no quote mark or backtick of it reaches
 * the sentence (the only backticks there are around the reply). The digest keeps the original.
 */
export function plainReason(text: string, w: Words): string {
  if (/removes the LAST controller/.test(text)) return "this removes the last controller that can change permissions or ownership: nobody could change controllers again, so nobody could ever repair or recover the profile's access";
  return untrusted(isolateNames(String(text)), 400)
    .replace(/\bon chain (\d+)\b/g, (_m, id: string) => `on ${w.chain(id)}`)
    .replace(/\bchain (\d+)\b/g, (_m, id: string) => w.chain(id))
    .replace(/\s*\((?:drop it|use|run|pass)[^)]*\)/g, "")
    .replace(/--([a-z][a-z0-9-]*)/g, (_m, f: string) => `the "${f.replace(/-/g, " ")}" option`)
    .replace(/\(([0-9.]+) of x402MonthlyUSDC ([0-9.]+) USDC\)/g, "($1 USDC left of the $2 USDC monthly limit)")
    .replace(/ x402MaxPerPaymentUSDC| x402MonthlyUSDC/g, "")
    .replace(/policy\.json/g, "my limits")
    .replace(/\[/g, "(").replace(/\]/g, ")");
}

// ---------------------------------------------------------------------------
// Limits and levels in words (M3, M7)
// ---------------------------------------------------------------------------

export const LEVEL_WORDS: Record<Level, { name: string; means: string; worstCase: string }> = {
  look: { name: "Look only", means: "I can look but never change or send anything", worstCase: "nothing can be moved or signed" },
  social: { name: "Social", means: "I can follow people and update the profile's name and pictures", worstCase: "an odd follow or a changed picture" },
  "ask-me": { name: "Ask me", means: "I ask you for every action", worstCase: "only what you ticked when you let me in" },
  budget: { name: "Budget", means: "I have my own profile and spend only what you give it", worstCase: "the money in my profile plus any allowance you gave it" },
  "own-account": { name: "Own account", means: "this profile is mine and I act on my own inside my daily limits", worstCase: "everything in this profile, and the profile itself" },
  custom: { name: "Custom", means: "my limits were set by hand", worstCase: "depends on the limits below and on what my key is allowed on the network" },
};

const perChainWords = (m: Record<string, string>, w: Words, each: string): string[] =>
  Object.entries(m).filter(([, v]) => v !== "0").map(([k, v]) => (k === "*" ? `${coins(v, w.defaultChain ?? "*", w)} ${each}${w.defaultChain === undefined ? " on each network" : ""}` : `${coins(v, k, w)} ${each} on ${w.chain(k)}`));

const tokenBudgetWords = (key: string, b: { perDay: string; perTx?: string }, w: Words): string => {
  const [chain, token] = key.split(":");
  const where = chain === "*" ? "" : ` on ${w.chain(chain)}`;
  if (token === "*") return b.perDay === "unlimited" ? `any amount of any token${where}, unlimited allowances included` : `up to ${b.perDay} units of each token a day${where}`;
  const name = safeLabel((w.tokens ?? {})[token.toLowerCase()]?.symbol, 12) ?? `the token ${shortAddress(token)}`;
  if (b.perDay === "unlimited") return `any amount of ${name}${where}, unlimited allowances included`;
  return `up to ${tokenOf(token, b.perDay, w)} a day${where}${b.perTx ? ` (${tokenOf(token, b.perTx, w)} in one go)` : ""}`;
};

/**
 * The two x402 limits in words. A payment needs both: the amount per item and the monthly amount. alone: both are
 * set. half: only one is, so every payment still asks.
 */
function x402Words(p: DelegationPolicy): { alone: boolean; half: boolean; text: string } {
  const set = (v: string | undefined) => !!v && !/^0*(\.0*)?$/.test(v);
  const per = set(p.x402MaxPerPaymentUSDC);
  const month = set(p.x402MonthlyUSDC);
  if (per && month) return { alone: true, half: false, text: `up to $${p.x402MaxPerPaymentUSDC} per item and $${p.x402MonthlyUSDC} a month` };
  if (month) return { alone: false, half: true, text: `$${p.x402MonthlyUSDC} a month is set, but the amount per item is 0` };
  if (per) return { alone: false, half: true, text: `$${p.x402MaxPerPaymentUSDC} per item is set, but the monthly amount is 0` };
  return { alone: false, half: false, text: "" };
}

/** What the limits let the agent do alone, one plain line each (the one place every policy field is put into words). */
export function limitsInWords(p: DelegationPolicy, w: Words): string[] {
  const out: string[] = [];
  if (p.maxTxPerDay === 0) return ["I ask you for every action"];
  out.push(`do up to ${plural(p.maxTxPerDay, "action")} a day${p.chains.includes("*") ? "" : ` on ${joinAnd(p.chains.map((c) => w.chain(c)))}`}`);
  // coins need both limits: the daily amount and the amount for one transaction (each with its "*" fallback). A
  // network where only one of them is set is a network where every send is refused, and it is said that way.
  const eff = (m: Record<string, string>, k: string) => m[k] ?? m["*"] ?? "0";
  const nets = [...new Set([...Object.keys(p.maxValuePerDay), ...Object.keys(p.maxValuePerTx)])];
  const usable = nets.filter((k) => eff(p.maxValuePerDay, k) !== "0" && eff(p.maxValuePerTx, k) !== "0");
  const half = nets.filter((k) => (eff(p.maxValuePerDay, k) !== "0") !== (eff(p.maxValuePerTx, k) !== "0"));
  const only = (m: Record<string, string>) => Object.fromEntries(usable.map((k) => [k, eff(m, k)]));
  const missing = half.some((k) => eff(p.maxValuePerTx, k) === "0") ? "a daily amount is set, but the amount for one transaction is 0" : "an amount for one transaction is set, but the daily amount is 0";
  if (usable.length) {
    out.push(`spend up to ${joinAnd(perChainWords(only(p.maxValuePerDay), w, "a day"))}`);
    out.push(`send at most ${joinAnd(perChainWords(only(p.maxValuePerTx), w, "in one go"))}`);
    if (half.length) out.push(`spend no coins ${half.includes("*") ? "on the other networks" : `on ${joinAnd(half.map((k) => w.chain(k)))}`} without asking you (${missing})`);
  } else out.push(`spend no coins without asking you${half.length ? ` (${missing})` : ""}`);
  const budgets = Object.entries(p.tokenBudgets);
  if (budgets.length) for (const [k, b] of budgets) out.push(`move ${tokenBudgetWords(k, b, w)}`);
  else out.push("move no tokens without asking you");
  if (!p.targets.includes("*")) out.push(`use only ${plural(p.targets.length, "listed contract")}`);
  if (!p.selectors.includes("*")) out.push(`make only ${plural(p.selectors.length, "listed kind", "listed kinds")} of call`);
  if (p.signing.siweDomains.length) out.push(p.signing.siweDomains.includes("*") ? "sign in to any website" : `sign in to ${joinAnd(p.signing.siweDomains.slice(0, 4))}${p.signing.siweDomains.length > 4 ? " and more" : ""}`);
  const pay = x402Words(p);
  if (pay.alone) out.push(`pay for web content: ${pay.text} in USDC`);
  else if (pay.half) out.push(`pay for no web content without asking you (${pay.text})`);
  if (p.allowAdmin) out.push("change controllers and permissions without asking you");
  return out;
}

/** What a new set of limits changes against the current one, in plain words ("at most 10 actions a day (was 50)"). */
export function limitChangesInWords(before: DelegationPolicy, after: DelegationPolicy, w: Words): string[] {
  const out: string[] = [];
  const was = (s: string) => ` (was ${s})`;
  if (before.maxTxPerDay !== after.maxTxPerDay) out.push(`at most ${plural(after.maxTxPerDay, "action")} a day${was(String(before.maxTxPerDay))}`);
  const amounts = (label: (v: string, k: string) => string, b: Record<string, string>, a: Record<string, string>) => {
    for (const k of new Set([...Object.keys(b), ...Object.keys(a)])) {
      const x = b[k] ?? b["*"] ?? "0";
      const y = a[k] ?? a["*"] ?? "0";
      if (x !== y) out.push(`${label(y, k)}${was(coins(x, k === "*" ? (w.defaultChain ?? "*") : k, w))}`);
    }
  };
  const where = (k: string) => (k === "*" ? (w.defaultChain === undefined ? " on each network" : "") : ` on ${w.chain(k)}`);
  amounts((v, k) => `spend up to ${coins(v, k === "*" ? (w.defaultChain ?? "*") : k, w)} a day${where(k)}`, before.maxValuePerDay, after.maxValuePerDay);
  amounts((v, k) => `send at most ${coins(v, k === "*" ? (w.defaultChain ?? "*") : k, w)} in one go${where(k)}`, before.maxValuePerTx, after.maxValuePerTx);
  for (const k of new Set([...Object.keys(before.tokenBudgets), ...Object.keys(after.tokenBudgets)])) {
    const x = before.tokenBudgets[k];
    const y = after.tokenBudgets[k];
    if (JSON.stringify(x) === JSON.stringify(y)) continue;
    out.push(y ? `move ${tokenBudgetWords(k, y, w)}${x ? was(tokenBudgetWords(k, x, w)) : " (new)"}` : `no budget any more for ${tokenBudgetWords(k, x!, w).replace(/^up to |^any amount of /, "")}`);
  }
  // both x402 limits are compared (a payment needs both): a change of either one is said
  const x402 = (p: DelegationPolicy) => {
    const y = x402Words(p);
    return y.alone ? y.text : y.half ? `nothing yet (${y.text})` : "nothing";
  };
  if (x402(before) !== x402(after)) out.push(`pay for web content on my own: ${x402(after)} in USDC on Base${was(x402(before))}`);
  const list = (xs: (string | number)[], name: (x: string | number) => string) => (xs.includes("*") ? "any" : xs.length ? joinAnd(xs.slice(0, 4).map(name)) + (xs.length > 4 ? " and more" : "") : "none");
  if (JSON.stringify(before.chains) !== JSON.stringify(after.chains)) out.push(`networks I may act on alone: ${list(after.chains, (c) => w.chain(c))}${was(list(before.chains, (c) => w.chain(c)))}`);
  if (JSON.stringify(before.targets) !== JSON.stringify(after.targets)) out.push(`contracts I may use alone: ${list(after.targets, (t) => shortAddress(String(t)))}${was(list(before.targets, (t) => shortAddress(String(t))))}`);
  if (JSON.stringify(before.selectors) !== JSON.stringify(after.selectors)) out.push(`kinds of call I may make alone: ${after.selectors.includes("*") ? "any" : plural(after.selectors.length, "listed kind")}${was(before.selectors.includes("*") ? "any" : String(before.selectors.length))}`);
  if (JSON.stringify(before.signing) !== JSON.stringify(after.signing)) out.push(`websites I may sign in to alone: ${list(after.signing.siweDomains, String)}${was(list(before.signing.siweDomains, String))}`);
  if (before.maxRelayValiditySeconds !== after.maxRelayValiditySeconds) out.push(`signed calls may stay valid for up to ${duration(after.maxRelayValiditySeconds)}${was(duration(before.maxRelayValiditySeconds))}`);
  if (before.allowAdmin !== after.allowAdmin) out.push(after.allowAdmin ? "change controllers and permissions without asking you (was: always ask)" : "always ask before changing controllers and permissions (was: on my own)");
  if (JSON.stringify(before.budget) !== JSON.stringify(after.budget)) out.push(after.budget ? `my allowances come from ${shortAddress(after.budget.sourceProfile)}` : "no allowance source any more");
  return out;
}

/** "Switch me to Budget: I have my own profile and spend only what you give it. I may … Worst case: …". */
export function levelSentence(level: Level, policy: DelegationPolicy, w: Words): string {
  const l = LEVEL_WORDS[level];
  // a level without actions of my own (Look only, Ask me) has nothing to list: its meaning already says it
  const alone = policy.maxTxPerDay === 0 ? "" : ` On my own I may ${joinAnd(limitsInWords(policy, w))}.`;
  return `switch to ${l.name}: ${l.means}.${alone} Worst case if I make a mistake: ${l.worstCase}`;
}

/**
 * The answer to "what may you do on your own?" (M7). `unchosen`: the first limits of a new setup, before the human
 * picked a level (S5): the sentence then names no level and says what holds meanwhile.
 */
export function autonomySay(policy: DelegationPolicy, today: { actionsLeft: number; nativeSpent: Record<string, string>; tokensSpent?: Record<string, string> }, w: Words, role: "own" | "joined" | "unknown" = "unknown", onChain?: string[], unchosen = false): string {
  const l = LEVEL_WORDS[policy.level];
  const spent = Object.entries(today.nativeSpent).filter(([, v]) => v !== "0").map(([k, v]) => `${coins(v, k, w)} on ${w.chain(k)}`);
  const yours = `this profile is yours, not mine: on it I can only do what you allowed when you let me in${onChain?.length ? ` (${joinAnd(onChain)})` : ""}`;
  const head = unchosen
    ? role === "joined" ? `You haven't picked a level for me yet, and ${yours}.` : "No level is set for me yet: that happens once my profile exists or you pick one."
    : role === "joined" ? `Right now I'm on ${l.name}, and ${yours}.` : `Right now I'm on ${l.name}: ${l.means}.`;
  const alone = policy.maxTxPerDay === 0 ? "I ask you for every action." : `${unchosen ? "Until then, on" : "On"} my own I may ${joinAnd(limitsInWords(policy, w))}.`;
  const left = policy.maxTxPerDay === 0 ? "" : ` Today: ${plural(today.actionsLeft, "action")} left${spent.length ? `, ${joinAnd(spent)} spent` : ""}.`;
  const worst = role === "joined" ? "what you allowed me on your profile" : unchosen ? "what my profile holds and what its key is allowed to do" : l.worstCase;
  return `${head} ${alone}${left} For anything above that I'll ask you for a code. Worst case if I make a mistake: ${worst}.`;
}

// ---------------------------------------------------------------------------
// What is approved, per verb (M1, M2)
// ---------------------------------------------------------------------------

const KEY_STORE_WORDS: Record<string, string> = {
  "macos-keychain": "this Mac's keychain",
  "linux-secret-service": "this computer's desktop keyring",
  "linux-systemd-creds": "this computer's protected credential store",
  "windows-dpapi": "this Windows account's protected store",
  "protected-file": "a plain file on this computer",
  "vm-protected-file": "a plain file inside this cloud computer",
  env: "a variable set by this computer's operator",
  memory: "memory only (a test key)",
};
export const keyStoreWords = (id: unknown) => KEY_STORE_WORDS[String(id)] ?? `the "${untrusted(String(id), 40)}" key store`;

/** The host of a URL for a sentence; what is not a plain host name is not shown at all (never the raw input). */
const host = (v: unknown): string => {
  const s = String(v ?? "");
  let h = s;
  try {
    h = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`).host || s;
  } catch {}
  return safeHost(h) ?? "an address I can't show safely";
};
const s = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/**
 * What a request asks for, as a phrase that completes "I'd like to …", with an optional second sentence. From the
 * request's own fields (arguments, body, confirmation). undefined: no sentence for this verb here (the caller uses
 * the explanation of the action, or the verb's own sentence).
 */
export function whatInWords(req: ConsentRequest, w: Words): { what: string; note?: string } | undefined {
  const a = req.verbArgs ?? {};
  const b = (req.body ?? {}) as Record<string, unknown>;
  const m = req.summary ?? {};
  const chain = req.chainId !== undefined ? w.chain(req.chainId) : undefined;
  switch (req.verb.replace(/ \([^)]*\)$/, "")) {
    case "config set": {
      const key = s(m.key) ?? s(a.key);
      const value = s(m.value) ?? s(a.value) ?? "";
      const replaces = s(m.replaces);
      if (key === "default-profile") return { what: `make ${shortAddress(value)} the profile I act for by default${replaces ? ` (instead of ${shortAddress(replaces)})` : ""}`, note: "From then on, everything I do without naming a profile happens with this one." };
      if (key === "alias") {
        const [name, addr] = value.split("=");
        const label = safeLabel(name, 32);
        return { what: `remember ${shortAddress(addr ?? "")} ${label ? `under the name "${label}"` : "under a name I can't show safely"}${replaces ? ` (it replaces ${shortAddress(replaces.split("=")[1] ?? "")})` : ""}`, note: "When you use that name, I'll act on that address." };
      }
      if (key === "ipfs-provider") return { what: value === "(removed)" ? "go back to the standard service for uploading profile pictures and info" : `upload profile pictures and info through ${safeLabel(value, 24) ?? "another service"}` };
      if (key === "ipfs-gateway") return { what: value === "(removed)" ? "go back to the standard address for reading profile pictures and info" : `read profile pictures and info through ${host(value)}`, note: "It serves what I show you about profiles, so only use one you trust." };
      if (key === "kubo-url") return { what: value === "(removed)" ? "stop using my own upload server" : `upload profile pictures and info to the server at ${host(value)}` };
      return undefined;
    }
    case "relayer add": {
      const chains = list(m.chains).length ? list(m.chains) : list(b.chainIds);
      return { what: `use the relayer at ${host(m.host ?? b.baseUrl)} for ${joinAnd(chains.map((c) => w.chain(c as number))) || "my relayed actions"}`, note: `It will see what I do there and pay the gas; it can't change anything I sign.${m.warning ? " It is not one of the relayers the skill knows, so only use it if you trust it." : ""}` };
    }
    case "relayer remove":
      return { what: `stop using the relayer "${safeLabel(s(a.name) ?? s(m.relayer), 40) ?? "you named"}"` };
    case "chains rpc set": {
      const hosts = list(m.hosts).map(host);
      return hosts.length ? { what: `use ${joinAnd(hosts)} to talk to ${chain ?? "this network"}`, note: "It answers every balance and permission question I ask, so only use a provider you trust." } : { what: `go back to the standard connection for ${chain ?? "this network"}` };
    }
    case "bundler set":
      return s(m.bundler) ? { what: `send my gasless operations on ${chain ?? "this network"} through ${host(m.bundler)}`, note: "It sees every gasless operation it carries and can delay or drop it." } : { what: `stop using a bundler on ${chain ?? "this network"}` };
    case "profile join": {
      const profile = s(m.profile) ?? "";
      const effect = s(m.effect) ?? "";
      const parts = [/default profile/.test(effect) ? `make ${shortAddress(profile)} the profile I act for by default` : "", /alias (\S+)/.test(effect) ? `remember it under ${safeLabel(/alias (\S+)/.exec(effect)![1], 32) ? `the name "${safeLabel(/alias (\S+)/.exec(effect)![1], 32)}"` : "a name I can't show safely"}` : ""].filter(Boolean);
      return parts.length ? { what: joinAnd(parts) } : undefined;
    }
    case "profile link": {
      if (s(b.unlink)) return { what: `stop treating ${shortAddress(String(b.unlink))} as your profile on ${chain ?? "this network"}` };
      if (s(b.link)) return { what: `treat ${shortAddress(String(b.link))} as your profile on ${chain ?? "this network"}`, note: "On that network I will act with that address instead of the usual one." };
      return undefined;
    }
    case "init":
    case "start":
      return { what: `create my signing key in ${keyStoreWords(b.backend ?? m.keyStore)}`, ...(s(m.protection) ? { note: s(m.protection) } : {}) };
    case "key new-candidate":
      return { what: "create a spare signing key for me", note: "It does nothing until you approve switching to it." };
    case "key activate": {
      const to = shortAddress(String(b.to ?? m.to ?? ""));
      return { what: b.toDefault ? `use my usual signing key again on ${chain ?? "this network"}` : `switch my signing key to ${to}${chain ? ` on ${chain} only` : ""}`, note: "Only the key I sign with changes. Nothing changes on the network, so the new key must already be allowed on the profile." };
    }
    case "key rebind":
      return { what: "tie my signing key to this setup folder", note: "It will no longer load from the folder it was made in. The key itself stays the same." };
    case "backup export": {
      const profiles = list(m.profiles).length;
      const keys = Number(m.keyCount ?? list(m.keyAddresses).length);
      return { what: `write a backup of my account (${plural(profiles, "profile")}, ${plural(keys, "key")}) to ${fileWords(m.destination)}` };
    }
    case "key backup":
      return { what: `write a password-locked copy of my signing key ${shortAddress(String(m.controller ?? b.key ?? ""))} to ${fileWords(m.path ?? b.file)}` };
    case "backup import": {
      const keys = list(b.keys).length;
      const profiles = list(b.profiles).length;
      return { what: `restore ${plural(profiles, "profile")} and ${plural(keys, "key")} from the backup file${b.keyStore ? ` into ${keyStoreWords(b.keyStore)}` : ""}`, note: `Keys are only added; none is replaced or deleted.${b.offline ? " The check on the networks is skipped, so it is not confirmed that these keys control the profiles." : ""}` };
    }
    case "nonce channel create":
      return { what: "set up a new numbering channel for my relayed actions", note: "It changes nothing on the network." };
    case "account manifest export":
      return { what: `write my profile's public deployment record to ${fileWords(b.file)}`, note: "It holds no key." };
    default:
      return undefined;
  }
}

/** A path as a human reads it: the last folder and the file name, never the whole path. */
function fileWords(v: unknown): string {
  // a path comes from the call's arguments: cleaned like any other untrusted text before it is shown
  const p = untrusted(String(v ?? ""), 200).replace(/\\/g, "/");
  if (!p || /default name/.test(p)) return "my backups folder";
  const parts = p.split("/").filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : p;
}

export interface SayInput {
  req: ConsentRequest;
  kind: ApprovalKind;
  /** The fixed sentence of a sensitive kind (approval.ts KIND_WORDING), "" for an action. */
  kindSentence: string;
  /** What the human replies ("K7M-4QX", "LIMIT K7M-4QX"). Without it the sentence ends "Allow this once?" (the host's own box, which shows no code). */
  reply?: string;
  /** Why a code is needed, already in plain words (a limit, or the verb's own reason). */
  why?: string;
  explain?: Pick<Explanation, "what" | "dangers" | "severity" | "unread">;
  password?: string;
  /** The password replaces one shown with an earlier code for the same backup (S4). */
  passwordReplaces?: boolean;
  words: Words;
}

/** What is asked, as a phrase that completes "I'd like to …" (and an optional second sentence): the same for the code's sentence and the host's box. */
function approvalWhat(i: SayInput): { what: string; note?: string } {
  const { req, words } = i;
  const chain = req.chainId !== undefined ? words.chain(req.chainId) : undefined;
  const own = whatInWords(req, words);
  let what: string;
  let note: string | undefined;
  // a verb of the skill that says itself what it does (describe, or the confirmation's effect) is believed over an
  // explanation that could not read the calls; a description built from the agent's own input is never used for that
  const verbSays = s(req.describe) ?? s(req.summary?.effect);
  if (own) ({ what, note } = own);
  else if (i.explain?.what && !(i.explain.unread && verbSays)) what = `${i.explain.what}${chain ? ` on ${chain}` : ""}`;
  else if (verbSays) {
    const text = plainReason(verbSays, words).replace(/ \(hash 0x[0-9a-fA-F]+\)/, "");
    what = `${text}${chain && !text.includes(chain) ? ` on ${chain}` : ""}`;
  } else {
    const m = req.summary ?? {};
    const effect = s(m.action) ?? s(m.description);
    what = effect ? `${plainReason(effect, words)}${chain && !effect.includes(chain) ? ` on ${chain}` : ""}` : `do this${chain ? ` on ${chain}` : ""}`;
  }
  // what else the code is bound to: the relay window and the fee ceiling of a gasless operation
  if (req.relayValidity !== undefined && req.relayValidity !== "unlimited") what += `, as a signed call that stays valid for ${duration(Number(req.relayValidity))}`;
  if (req.relayValidity === "unlimited") what += ", as a signed call that never runs out";
  if (req.feeCeiling !== undefined && req.chainId !== undefined) what += `, with a fee of at most ${coins(req.feeCeiling, req.chainId, words)} from the profile's gas deposit`;
  const bundler = (req.summary?.bundlerOverride as { bundler?: unknown } | undefined)?.bundler;
  if (typeof bundler === "string") what += `, through the bundler ${host(bundler)} for this one time`;
  return { what, ...(note ? { note } : {}) };
}

/**
 * The first line of the host's own box (plan WP3): who asks and for what, e.g. "Nova wants to send 5 LYX from its
 * profile to 0x12…78 on LUKSO". The name is the host's UP_AGENT_NAME (cleaned like any text from outside), else
 * "Your AI". Never a code, never raw units.
 */
export function popupTitle(i: SayInput, name?: string): string {
  const who = safeLabel(name, 40) ?? "Your AI";
  const what = approvalWhat(i).what.replace(/\bmy\b/g, "its").replace(/\bI\b/g, "it").replace(/\bme\b/g, "it");
  const title = `${who} wants to ${what}`;
  return title.length > 160 ? `${title.slice(0, 159)}…` : title;
}

/**
 * The sentence the agent shows word for word. Shape: what, on which network, why a code is needed, the most serious
 * danger, then how to answer.
 */
export function approvalSay(i: SayInput): string {
  const { req, kind, words } = i;
  const { what, note } = approvalWhat(i);
  const head = kind === "action" || !i.kindSentence ? "" : `${i.kindSentence} `;
  const reasons = [i.why, req.needsHuman ? plainReason(req.needsHuman, words) : undefined, req.outside ? plainReason(req.outside, words) : undefined].filter((x): x is string => !!x);
  const why = reasons.length ? ` I'm asking because ${reasons.join("; ")}.` : "";
  const dangers = (i.explain?.dangers ?? []).filter((d) => d.tone !== "info").slice(0, 2).map((d) => d.text);
  const danger = dangers.length ? ` ${dangers.join(" ")}` : "";
  const pw = i.password ? ` The backup password will be ${i.password} (write it down now; I will not repeat it with the file).${i.passwordReplaces ? " It replaces the password I showed you before for this backup: cross that one out and use this one." : ""}` : "";
  const end = i.reply ? `If that's OK, reply \`${i.reply}\` (it works once, only for this, for 5 minutes).` : "Allow this once?";
  return `${head}I'd like to ${what}.${note ? ` ${note}` : ""}${why}${danger}${pw} ${end}`;
}

// ---------------------------------------------------------------------------
// Failures in plain words (S6)
// ---------------------------------------------------------------------------

/** One sentence for the human about a failure, or undefined when the error has none (the agent explains it itself). */
export function failureSay(code: string, details: Record<string, unknown> | undefined, w: Words): string | undefined {
  const reason = s(details?.reason);
  switch (code) {
    case "KEY_BOUND_ELSEWHERE":
      return "My key belongs to a different setup folder on this computer, so I won't use it from here. If you moved me on purpose, I can switch it over with your OK (a KEYSTORE code).";
    case "SIGNER_LOCKED":
      return "I can't open my key right now: the computer's key store is locked or not reachable. Logging in to the computer once usually fixes it; I'll try again then.";
    case "NO_SIGNER":
      return "I don't have a signing key here yet, so I can't do this. Setting me up creates one.";
    case "NOT_DEPLOYED": {
      const chain = details?.chainId !== undefined ? w.chain(details.chainId as number) : "that network";
      return `My profile isn't on ${chain} yet. I can add it there for a small gas fee.`;
    }
    case "APPROVAL_CODE_INVALID":
      if (reason === "expired") return "That code ran out. I'll get a new one.";
      if (reason === "used") return "That code was already used; each one works once. I'll get a new one if this still needs doing.";
      if (reason === "replaced-by-newer") return "That was an older code; a newer one replaced it. Please use the newest one.";
      if (reason === "cleared-after-wrong-attempts") return "Too many wrong codes, so I cleared them for safety. I'll get a new one.";
      if (reason === "wrong-kind") return "That code needs its word in front (for example LIMIT K7M-4QX). Please send it exactly as shown.";
      return "That code didn't match. I'll get a fresh one.";
    case "APPROVAL_CODE_REQUIRED":
      return "For this I need the short code from my last message, not a yes. It protects against my own mistakes.";
    case "POLICY_DENIED":
      if (reason === "X402_SUSPENDED") return "I've stopped paying for web content: something I paid for contained my own key, so the key may have leaked. It needs replacing before I pay again.";
      return undefined;
    case "RPC_UNAVAILABLE":
    case "NETWORK_ERROR":
      return "I can't reach the network right now. Nothing was sent; I'll try again in a moment.";
    case "RELAYER_ERROR":
      return "The service that pays my gas didn't take this. Nothing is confirmed yet; I'm checking before I try anything again.";
    case "SIMULATION_REVERTED":
      return "I checked this first and it would fail, so I didn't send anything.";
    case "TX_FAILED":
      return details?.hash ? "The transaction was sent but I have no confirmation yet. I won't send it twice; I'll check on it." : "It didn't go through. Nothing was changed.";
    default:
      return undefined;
  }
}

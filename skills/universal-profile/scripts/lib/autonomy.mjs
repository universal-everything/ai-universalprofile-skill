// Universal Profile skill — policy v2, autonomy levels and presets (loaded on demand by app.mjs)
// Universal Profile Agent Skill v2.0.0 — MIT-0 — https://github.com/universal-everything/ai-universalprofile-skill
// Built from source fingerprint 38406afb4a58 (sha256 of the bundled src/ modules and build inputs) with `npm ci && npm run build` (esbuild, unminified). Do not edit; edit src/ instead.
import { $s9, $s10, $s11, $s13, $s20, $s25, $s29, $s30, $s38, $s41 } from "./app.mjs";
import { createRequire as __upCreateRequire } from "node:module";
const require = __upCreateRequire(import.meta.url);


// src/verbs/autonomy-run.ts
import { createHash } from "node:crypto";
import { getAddress, isAddress, parseAbi } from "./vendor-viem.mjs";
const { UpError } = $s9;
const { toJson } = $s11;
const { readJson } = $s10;
const {
  DEFAULT_POLICY,
  INITIAL_POLICY,
  LEVELS,
  budgetFor,
  perChain,
  readPolicyFile,
  savePolicy,
  spendFile,
  utcDay
} = $s13;
const { liftX402Suspension, x402Suspension } = $s41;
const { parseValue } = $s20;
const { lsp26Registry } = $s38;
const { tryRead, getBalance, hasCode } = $s30;
const { readControllerPermissions, readControllers } = $s29;
const { ADMIN_PERMISSIONS, PERMISSIONS } = $s25;
var LOOK_CEILINGS = { ...INITIAL_POLICY, level: "look", maxTxPerDay: 0 };
var UINT = /^(0|[1-9][0-9]{0,77})$/;
var isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var list = (v, item) => Array.isArray(v) && v.every(item);
var amounts = (v, extra) => isObj(v) && Object.values(v).every((x) => typeof x === "string" && (UINT.test(x) || x === extra));
var nat = (v) => Number.isSafeInteger(v) && v >= 0;
function isPolicyV2(p) {
  if (!isObj(p) || p.version !== 2 || !LEVELS.concat("custom").includes(p.level)) return false;
  const usdc = (v) => v === void 0 || typeof v === "string" && /^(0|[1-9][0-9]{0,71})(\.[0-9]{1,6})?$/.test(v);
  return list(p.chains, (c) => c === "*" || nat(c)) && list(p.targets, (t) => typeof t === "string") && list(p.selectors, (s) => typeof s === "string") && amounts(p.maxValuePerTx) && amounts(p.maxValuePerDay) && nat(p.maxTxPerDay) && nat(p.maxRelayValiditySeconds) && typeof p.allowAdmin === "boolean" && isObj(p.tokenBudgets) && Object.values(p.tokenBudgets).every((b) => isObj(b) && (UINT.test(b.perDay) || b.perDay === "unlimited") && (b.perTx === void 0 || UINT.test(b.perTx))) && isObj(p.signing) && list(p.signing.siweDomains, (d) => typeof d === "string") && usdc(p.x402MonthlyUSDC) && usdc(p.x402MaxPerPaymentUSDC) && (p.budget === void 0 || isObj(p.budget) && typeof p.budget.sourceProfile === "string" && (p.budget.chains === void 0 || list(p.budget.chains, nat)));
}
function policyFromFile(raw) {
  try {
    if (isObj(raw) && raw.version === 2) {
      const p2 = { ...INITIAL_POLICY, ...raw };
      return isPolicyV2(p2) ? p2 : LOOK_CEILINGS;
    }
    if (raw !== void 0 && !(isObj(raw) && (raw.version === void 0 || raw.version === 1))) return LOOK_CEILINGS;
    const v1 = { ...DEFAULT_POLICY, ...raw };
    const n = BigInt(v1.maxTxPerDay);
    const p = {
      version: 2,
      level: "custom",
      chains: v1.chains,
      targets: v1.targets,
      selectors: v1.selectors,
      maxValuePerTx: v1.maxValuePerTx,
      maxValuePerDay: Object.fromEntries(Object.entries(v1.maxValuePerTx).map(([k, v]) => [k, (BigInt(v) * n).toString()])),
      maxTxPerDay: v1.maxTxPerDay,
      tokenBudgets: v1.allowTokenMoves ? Object.fromEntries(v1.tokenTargets.map((t) => [t === "*" ? "*:*" : `*:${t.toLowerCase()}`, { perDay: "unlimited" }])) : {},
      signing: { siweDomains: ["*"] },
      maxRelayValiditySeconds: 3600,
      allowAdmin: v1.allowAdmin,
      ...v1.x402MonthlyUSDC !== void 0 && { x402MonthlyUSDC: v1.x402MonthlyUSDC },
      ...v1.x402MaxPerPaymentUSDC !== void 0 && { x402MaxPerPaymentUSDC: v1.x402MaxPerPaymentUSDC }
    };
    return isPolicyV2(p) ? p : LOOK_CEILINGS;
  } catch {
    return LOOK_CEILINGS;
  }
}
var LEVEL_NAMES = { look: "Look", social: "Social", "ask-me": "Ask me", budget: "Budget", "own-account": "Own account", custom: "Custom" };
var WORST_CASE = {
  look: "Nothing can be moved or signed.",
  social: "Unwanted follows or a changed profile picture.",
  "ask-me": "Whatever the ticked contracts allow, if the agent goes around the skill.",
  budget: "The money in the agent's profile plus any unused allowance.",
  "own-account": "Everything in this profile, and the profile itself.",
  custom: "Set by hand: see the limits below and the key's on-chain permissions."
};
var SOCIAL_SELECTORS = ["0x4dbf27cc", "0x015a4ead", "0xcf8711c8", "0x8dd1e47e", "0x7f23690c", "0x97902421"];
var bad = (m, hint) => new UpError("BAD_ARGS", m, hint ? { hint } : void 0);
function parseTokenBudget(raw) {
  const parts = raw.trim().split(":");
  const chain = parts.length === 4 || parts.length === 3 && /^(\d+|\*)$/.test(parts[0]) && isAddress(parts[1]) ? parts.shift() : "*";
  const [token, perDay, perTx] = parts;
  if (!token || !(token === "*" || isAddress(token))) throw bad(`--token ${raw}: expected <address>:<perDay>[:<perTx>] (raw units, NFTs as items)`);
  if (!perDay || !(/^\d+$/.test(perDay) || perDay === "unlimited")) throw bad(`--token ${raw}: the per-day amount must be raw units (digits) or "unlimited"`);
  if (perTx !== void 0 && !/^\d+$/.test(perTx)) throw bad(`--token ${raw}: the per-transaction amount must be raw units (digits)`);
  return [`${chain}:${token === "*" ? "*" : token.toLowerCase()}`, { perDay: perDay === "unlimited" ? perDay : BigInt(perDay).toString(), ...perTx !== void 0 && { perTx: BigInt(perTx).toString() } }];
}
function presetPolicy(level, o = {}) {
  if (!LEVELS.includes(level)) throw bad(`unknown level "${level}"`, `use one of: ${LEVELS.join(", ")}`);
  const money = o.nativePerDay !== void 0 || o.nativePerTx !== void 0 || (o.tokens?.length ?? 0) > 0 || o.sourceProfile !== void 0 || (o.targets?.length ?? 0) > 0;
  if (money && level !== "budget" && level !== "own-account") throw bad(`level ${level} has no amounts or targets to set`, "amounts, tokens, targets and --source-profile belong to: up policy preset budget | own-account");
  const base = { ...INITIAL_POLICY, level, ...o.siweDomains?.length && { signing: { siweDomains: o.siweDomains.map((d) => d.trim().toLowerCase()) } } };
  if (level === "look" || level === "ask-me") return { ...base, maxTxPerDay: 0 };
  if (level === "social") {
    let registry;
    try {
      registry = lsp26Registry().address;
    } catch {
    }
    return { ...base, targets: [...registry ? [registry] : [], ...o.profiles ?? []], selectors: SOCIAL_SELECTORS };
  }
  const perDay = o.nativePerDay !== void 0 ? parseValue(o.nativePerDay) : 0n;
  const perTx = o.nativePerTx !== void 0 ? parseValue(o.nativePerTx) : perDay;
  const out = {
    ...base,
    maxValuePerTx: { "*": perTx.toString() },
    maxValuePerDay: { "*": perDay.toString() },
    tokenBudgets: Object.fromEntries((o.tokens ?? []).map(parseTokenBudget)),
    ...o.maxTxPerDay !== void 0 && { maxTxPerDay: o.maxTxPerDay }
  };
  if (level === "budget") {
    if (o.targets?.length) out.targets = o.targets.map((t) => t === "*" ? t : getAddress(t));
    if (o.sourceProfile !== void 0) {
      if (!isAddress(o.sourceProfile)) throw bad("--source-profile must be the human's profile address");
      out.budget = { sourceProfile: getAddress(o.sourceProfile) };
    }
  }
  if (!isPolicyV2(out)) throw bad("the preset options give an invalid policy");
  return out;
}
var V2_FIELDS = /* @__PURE__ */ new Set(["version", "level", "chains", "targets", "selectors", "maxValuePerTx", "maxValuePerDay", "maxTxPerDay", "tokenBudgets", "signing", "maxRelayValiditySeconds", "allowAdmin", "x402MonthlyUSDC", "x402MaxPerPaymentUSDC", "budget"]);
var lc = (xs) => xs.map((x) => String(x).toLowerCase());
var micro = (v) => {
  const [i, f = ""] = (v ?? "0").split(".");
  return BigInt(i) * 1000000n + BigInt((f + "000000").slice(0, 6));
};
function looseningReasons(before, after, unknown = []) {
  const out = unknown.map((k) => `unknown field ${k} (counts as loosening)`);
  const list2 = (name, b, a) => {
    const B = lc(b);
    if (B.includes("*")) return;
    const added = lc(a).filter((x) => !B.includes(x));
    if (added.length) out.push(`${name} adds ${added.join(", ")}`);
  };
  list2("chains", before.chains, after.chains);
  list2("targets", before.targets, after.targets);
  list2("selectors", before.selectors, after.selectors);
  list2("signing.siweDomains", before.signing.siweDomains, after.signing.siweDomains);
  for (const f of ["maxValuePerTx", "maxValuePerDay"]) {
    for (const k of /* @__PURE__ */ new Set(["*", ...Object.keys(before[f]), ...Object.keys(after[f])])) {
      if (perChain(after[f], k) > perChain(before[f], k)) out.push(`${f} on ${k === "*" ? "chains without their own key" : `chain ${k}`} rises from ${perChain(before[f], k)} to ${perChain(after[f], k)} wei`);
    }
  }
  for (const f of ["maxTxPerDay", "maxRelayValiditySeconds"]) if (after[f] > before[f]) out.push(`${f} rises from ${before[f]} to ${after[f]}`);
  for (const f of ["x402MaxPerPaymentUSDC", "x402MonthlyUSDC"]) if (micro(after[f]) > micro(before[f])) out.push(`${f} rises from ${before[f] ?? "0"} to ${after[f]}`);
  for (const key of new Set([...Object.keys(before.tokenBudgets), ...Object.keys(after.tokenBudgets)].map((k) => k.toLowerCase()))) {
    const [chain, token] = key.split(":");
    const b = budgetFor(before, chain, token);
    const a = budgetFor(after, chain, token);
    if (!a) continue;
    if (!b) out.push(`a new token budget for ${key}`);
    else if (a.perDay === "unlimited" && b.perDay !== "unlimited") out.push(`the token budget for ${key} becomes "unlimited"`);
    else if (a.perDay !== "unlimited" && b.perDay !== "unlimited" && BigInt(a.perDay) > BigInt(b.perDay)) out.push(`the daily token budget for ${key} rises from ${b.perDay} to ${a.perDay}`);
    else if (b.perTx !== void 0 && (a.perTx === void 0 || BigInt(a.perTx) > BigInt(b.perTx))) out.push(`the per-transaction token budget for ${key} rises or is removed`);
  }
  if (after.allowAdmin && !before.allowAdmin) out.push("allowAdmin is switched on");
  if (after.budget !== void 0 && JSON.stringify(after.budget) !== JSON.stringify(before.budget)) out.push("budget.sourceProfile is set or changed");
  return out;
}
var sha = (s) => createHash("sha256").update(s).digest("hex");
async function current(home) {
  const f = await readPolicyFile(home);
  return { policy: f.state === "damaged" ? LOOK_CEILINGS : policyFromFile(f.raw), fileSha256: f.text === void 0 ? "none" : sha(f.text), state: f.state };
}
function conversionNotes(raw, state) {
  if (state === "damaged") return ["policy.json could not be read: the Look ceilings apply (every write needs a code) until a coded policy set or policy preset writes a new file"];
  const v = raw;
  if (v && typeof v === "object" && v.version === 2) return isPolicyV2({ ...INITIAL_POLICY, ...v }) ? [] : ["policy.json is not a valid version-2 policy: the Look ceilings apply (every write needs a code)"];
  if (v !== void 0 && !(typeof v === "object" && v !== null && (v.version === void 0 || v.version === 1))) return ["policy.json has an unknown version: the Look ceilings apply (every write needs a code)"];
  const p = policyFromFile(raw);
  return [
    `${state === "none" ? "no policy.json: the 1.x defaults are used" : "policy.json is a 1.x file"}, converted in memory (the file is not rewritten until a coded policy set or policy preset)`,
    "level: custom (1.x limits; review them with up autonomy show)",
    `maxValuePerDay: maxValuePerTx × maxTxPerDay per chain key = ${JSON.stringify(p.maxValuePerDay)} wei (the 1.x daily maximum)`,
    Object.keys(p.tokenBudgets).length ? `tokenBudgets: ${Object.keys(p.tokenBudgets).join(", ")} "unlimited" (1.x allowTokenMoves: any call to these tokens, unlimited approvals included; the widest setting — narrow it with a per-day amount: up policy set with a LIMIT or action code)` : "tokenBudgets: none (1.x allowTokenMoves false: every token move needs a code, as in 1.x)",
    'signing.siweDomains: ["*"] (every EIP-4361 sign-in message passes as in 1.x; any other message to sign now needs a code)',
    "maxRelayValiditySeconds: 3600 (relay windows longer than one hour need a code)"
  ];
}
async function runPolicyShow(ctx) {
  const f = await readPolicyFile(ctx.home);
  const policy = f.state === "damaged" ? LOOK_CEILINGS : policyFromFile(f.raw);
  const converted = conversionNotes(f.raw, f.state);
  return { data: { ...policy, ...converted.length && { converted } }, text: [toJson(policy), ...converted.map((c) => `converted: ${c}`)].join("\n") };
}
async function runPolicySet(ctx, a) {
  const input = a.policy;
  if (!input || typeof input !== "object" || Array.isArray(input)) throw bad("the policy must be a JSON object");
  if ("level" in input) throw bad("policy set does not change the autonomy level", "use: up policy preset <level> (it needs the human's LEVEL code)");
  if (input.version !== void 0 && input.version !== 1 && input.version !== 2) throw bad(`unknown policy version ${JSON.stringify(input.version)} (2, or 1 for a 1.x document)`);
  const now = await current(ctx.home);
  const v1 = input.version === 1 || "allowTokenMoves" in input || "tokenTargets" in input;
  const next = v1 ? { ...policyFromFile({ ...DEFAULT_POLICY, ...input, version: 1 }), level: now.policy.level } : { ...now.policy, ...input, version: 2, level: now.policy.level };
  if (v1 && !isPolicyV2(policyFromFile({ ...DEFAULT_POLICY, ...input, version: 1 }))) throw bad("the 1.x policy document is not valid");
  for (const field of ["x402MonthlyUSDC", "x402MaxPerPaymentUSDC"]) {
    const v = next[field];
    if (v !== void 0 && (typeof v !== "string" || !/^(0|[1-9][0-9]{0,71})(\.[0-9]{1,6})?$/.test(v))) throw bad(`${field} must be a non-negative decimal string with at most six fractional digits`);
  }
  if (!isPolicyV2(next)) throw bad("the resulting policy is not valid", 'amounts are decimal wei strings, tokenBudgets {"<chainId|*>:<token|*>": {"perDay": "<units>|unlimited", "perTx"?: "<units>"}}, signing {"siweDomains": [...]}, counts are whole numbers');
  const unknown = v1 ? Object.keys(input).filter((k) => !V2_FIELDS.has(k) && k !== "allowTokenMoves" && k !== "tokenTargets") : Object.keys(input).filter((k) => !V2_FIELDS.has(k));
  const loosens = looseningReasons(now.policy, next, unknown);
  const suspended = await x402Suspension(ctx.home);
  const lifts = suspended && {
    since: suspended.at ?? "unknown",
    ...suspended.chainId && { chainId: suspended.chainId },
    ...suspended.controller && { leakedController: suspended.controller },
    note: "x402 pay resumes. Approve only after the leaked key has been replaced and removed from the profile."
  };
  const kind = loosens.length || suspended ? "LIMIT" : "action";
  const resulting = toJson(next) + "\n";
  await ctx.consent({
    verb: "policy set",
    risk: "admin",
    kind,
    summary: { newPolicy: next, ...loosens.length ? { loosens } : { onlyTightens: true }, ...lifts && { liftsX402Suspension: lifts } },
    body: { resultingPolicySha256: sha(resulting), currentPolicySha256: now.fileSha256, liftsX402Suspension: !!suspended },
    describe: `${loosens.length ? `loosen my limits (${loosens.slice(0, 3).join("; ")}${loosens.length > 3 ? "; …" : ""})` : "tighten my limits"} in policy.json as shown${lifts ? ", and lift the x402 suspension" : ""}`
  });
  if (ctx.flags.dryRun) return { data: { dryRun: true, policy: next, kind, ...loosens.length && { loosens }, ...lifts && { liftsX402Suspension: lifts } } };
  await savePolicy(ctx.home, next);
  if (!suspended) return { data: next, text: "policy saved" };
  await liftX402Suspension(ctx.home);
  return { data: { ...next, x402SuspensionLifted: true }, text: "policy saved; the x402 suspension is lifted" };
}
function presetOptions(a) {
  return {
    ...a["native-per-day"] !== void 0 && { nativePerDay: String(a["native-per-day"]) },
    ...a["native-per-tx"] !== void 0 && { nativePerTx: String(a["native-per-tx"]) },
    ...a.token?.length && { tokens: a.token },
    ...a["siwe-domain"]?.length && { siweDomains: a["siwe-domain"] },
    ...a.targets?.length && { targets: a.targets },
    ...a["source-profile"] !== void 0 && { sourceProfile: String(a["source-profile"]) },
    ...a["max-tx-per-day"] !== void 0 && { maxTxPerDay: Number(a["max-tx-per-day"]) }
  };
}
async function runPolicyPreset(ctx, a) {
  const level = String(a.level ?? "");
  if (!LEVELS.includes(level)) throw bad(`unknown level "${a.level}"`, `use one of: ${LEVELS.join(", ")}`);
  const o = presetOptions(a);
  if (level === "social") {
    try {
      o.profiles = [await ctx.profile(a.profile)];
    } catch {
    }
  }
  const next = presetPolicy(level, o);
  const now = await current(ctx.home);
  const resulting = toJson(next) + "\n";
  await ctx.consent({
    verb: "policy preset",
    risk: "admin",
    kind: "LEVEL",
    summary: { level, levelName: LEVEL_NAMES[level], worstCase: WORST_CASE[level], from: now.policy.level, newPolicy: next },
    body: { level, resultingPolicySha256: sha(resulting), currentPolicySha256: now.fileSha256 },
    describe: `set my autonomy level to ${LEVEL_NAMES[level]} (worst case: ${WORST_CASE[level]})`
  });
  if (ctx.flags.dryRun) return { data: { dryRun: true, level, worstCase: WORST_CASE[level], policy: next } };
  await savePolicy(ctx.home, next);
  return { data: { level, worstCase: WORST_CASE[level], policy: next }, text: `autonomy level ${LEVEL_NAMES[level]} saved. Worst case: ${WORST_CASE[level]}` };
}
function parseSiwe(message) {
  const lines = message.replace(/\r\n/g, "\n").split("\n");
  const head = /^(?:([a-z][a-z0-9+.-]*):\/\/)?([^\s/?#]+) wants you to sign in with your Ethereum account:$/.exec(lines[0] ?? "");
  if (!head || !/^0x[0-9a-fA-F]{40}$/.test(lines[1] ?? "") || lines[2] !== "") return void 0;
  let i = 3;
  if (lines[i] !== void 0 && !lines[i].startsWith("URI: ")) {
    if (lines[i + 1] !== "") return void 0;
    i += 2;
  }
  const field = (name) => {
    const m = new RegExp(`^${name}: (.+)$`).exec(lines[i] ?? "");
    if (m) i++;
    return m?.[1];
  };
  const uri = field("URI");
  const version = field("Version");
  const chainId = field("Chain ID");
  const nonce = field("Nonce");
  const issuedAt = field("Issued At");
  if (!uri || version !== "1" || !chainId || !/^\d+$/.test(chainId) || !nonce || !/^[a-zA-Z0-9]{8,}$/.test(nonce) || !issuedAt || Number.isNaN(Date.parse(issuedAt))) return void 0;
  for (const name of ["Expiration Time", "Not Before", "Request ID"]) field(name);
  if (lines[i] === "Resources:") {
    i++;
    while (lines[i]?.startsWith("- ")) i++;
  }
  if (lines.slice(i).some((l) => l !== "")) return void 0;
  try {
    new URL(uri);
  } catch {
    return void 0;
  }
  return { domain: head[2].toLowerCase(), address: lines[1], uri, version, chainId: Number(chainId), nonce };
}
async function signMessageRule(home, message, chainId) {
  const { policy } = await current(home);
  const text = typeof message === "string" ? message : void 0;
  const siwe = text === void 0 ? void 0 : parseSiwe(text);
  const domains = policy.signing.siweDomains.map((d) => d.toLowerCase());
  const need = "only well-formed sign-in (EIP-4361) messages for the domains in policy.signing.siweDomains are signed without the human's code";
  if (!siwe) return `this is not a sign-in (EIP-4361) message: ${need}`;
  if (domains.includes("*")) return void 0;
  if (!domains.includes(siwe.domain)) return `sign-in for ${siwe.domain}, which is not in policy.signing.siweDomains: ${need}`;
  if (chainId !== void 0 && siwe.chainId !== chainId) return `the sign-in message is for chain ${siwe.chainId}, not the signing chain ${chainId}`;
  let host = "";
  try {
    host = new URL(siwe.uri).host.toLowerCase();
  } catch {
  }
  if (host !== siwe.domain) return `the sign-in message's URI host (${host || siwe.uri}) is not its domain ${siwe.domain}`;
  return void 0;
}
var ERC20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function authorizedAmountFor(address operator, address tokenOwner) view returns (uint256)"]);
function describeLimits(p) {
  const alone = [];
  const needsCode = [];
  const widest = [];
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
async function runAutonomyShow(ctx, a) {
  const f = await readPolicyFile(ctx.home);
  const policy = f.state === "damaged" ? LOOK_CEILINGS : policyFromFile(f.raw);
  const converted = conversionNotes(f.raw, f.state);
  const limits = describeLimits(policy);
  const spend = await readJson(spendFile(ctx.home, utcDay()), null);
  const legacy = await readJson(spendFile(ctx.home, utcDay()).replace(/spend-[^/\\]+$/, "daily-counter.json"), {});
  const used = spend?.day === utcDay() ? { day: utcDay(), count: spend.count ?? 0, native: spend.native ?? {}, tokens: spend.tokens ?? {} } : { day: utcDay(), count: legacy.day === utcDay() ? legacy.count ?? 0 : 0, native: {}, tokens: {} };
  const today = {
    day: used.day,
    actionsLeft: Math.max(0, policy.maxTxPerDay - used.count),
    nativeSpent: used.native,
    tokensSpent: used.tokens
  };
  const presetDiff = policy.level === "custom" || policy.level === "budget" || policy.level === "own-account" ? [] : looseningReasons(presetPolicy(policy.level, policy.level === "social" ? { profiles: policy.targets.filter((t) => t !== "*" && isAddress(t)).map((t) => getAddress(t)) } : {}), policy);
  const flags = [...limits.widest, ...presetDiff.map((d) => `ceilings wider than the ${LEVEL_NAMES[policy.level]} preset: ${d}`)];
  let chain;
  if (!a.offline) {
    try {
      const chainId = ctx.chainId(a.chain);
      const signer = await ctx.signer(chainId).catch(() => void 0);
      const profile = await ctx.profile(a.profile, chainId);
      chain = { chainId, profile };
      if (!await hasCode(ctx, chainId, profile)) chain.deployed = "no: the profile is not deployed on this chain; the first key would control this address if anyone deployed it here";
      else {
        chain.nativeBalance = (await getBalance(ctx, chainId, profile)).toString();
        if (signer) {
          const me = await readControllerPermissions(ctx, chainId, profile, signer.address);
          const value = me.permissions.value;
          chain.agentKey = { address: signer.address, permissions: me.permissions.names, allowedCalls: me.allowedCallsDescribed, allowedDataKeys: me.allowedDataKeys };
          const tokenWide = me.allowedCalls.some((c) => /^0x(ff){20}$/i.test(c.address) && !/^0x(ff){4}$/i.test(c.standard) && (c.callTypes & 2) !== 0) || (value & (PERMISSIONS.SUPER_CALL | PERMISSIONS.SUPER_TRANSFERVALUE)) !== 0n;
          if (tokenWide && (policy.level === "look" || policy.level === "social" || policy.level === "ask-me")) flags.push(`level ${LEVEL_NAMES[policy.level]} but the agent's key has token-wide CALL or SUPER_CALL/SUPER_TRANSFERVALUE on chain ${chainId}: narrow it with a new authorize link`);
          if ((value & ADMIN_PERMISSIONS) !== 0n && policy.level !== "own-account" && policy.level !== "custom") flags.push(`level ${LEVEL_NAMES[policy.level]} but the agent's key can change controllers or ownership on chain ${chainId}`);
          if (policy.level === "look" && (value & PERMISSIONS.SIGN) !== 0n) flags.push("level Look but the agent's key has SIGN");
          const all = await readControllers(ctx, chainId, profile, { limit: 20 }).catch(() => void 0);
          if (all) chain.otherAdmins = { addresses: all.controllers.filter((c) => c.address !== signer.address && (c.permissions.value & ADMIN_PERMISSIONS) !== 0n).map((c) => c.address), note: "from the controller list (AddressPermissions[]) only: a key with permissions that is not listed is not seen (SKILL-18)" };
        }
        const tokens = Object.keys(policy.tokenBudgets).map((k) => k.split(":")).filter(([c, t]) => (c === "*" || Number(c) === chainId) && isAddress(t)).map(([, t]) => getAddress(t));
        const source = policy.budget?.sourceProfile && isAddress(policy.budget.sourceProfile) ? getAddress(policy.budget.sourceProfile) : void 0;
        chain.tokens = await Promise.all(
          tokens.map(async (t) => ({
            token: t,
            balance: (await tryRead(ctx, chainId, t, ERC20, "balanceOf", [profile]) ?? "unknown").toString(),
            ...source && { allowanceFrom: source, allowanceLeft: (await tryRead(ctx, chainId, t, ERC20, "authorizedAmountFor", [profile, source]) ?? "unknown").toString() }
          }))
        );
      }
    } catch (e) {
      chain = { error: e instanceof UpError ? `${e.code}: ${e.message}` : String(e?.message ?? e) };
    }
  }
  const data = {
    level: policy.level,
    levelName: LEVEL_NAMES[policy.level],
    worstCase: WORST_CASE[policy.level],
    alone: limits.alone,
    needsCode: limits.needsCode,
    today,
    ...flags.length && { flags },
    ...converted.length && { converted },
    ...chain && { chain },
    note: "These are the skill's own limits. On a host where the agent also has a shell, only the on-chain limits hold: the money in the profile and the permissions of the agent's key."
  };
  const text = [
    `Autonomy level: ${LEVEL_NAMES[policy.level]}. Worst case: ${WORST_CASE[policy.level]}`,
    "I do alone:",
    ...limits.alone.map((l) => `  - ${l}`),
    "Needs your code:",
    ...limits.needsCode.map((l) => `  - ${l}`),
    `Today (${today.day} UTC): ${today.actionsLeft} actions left`,
    ...flags.map((x) => `Note: ${x}`),
    ...converted.map((c) => `Converted: ${c}`),
    ...chain ? [`On chain: ${toJson(chain, false)}`] : []
  ];
  return { data, text: text.join("\n") };
}
export {
  LEVEL_NAMES,
  LOOK_CEILINGS,
  V2_FIELDS,
  WORST_CASE,
  conversionNotes,
  describeLimits,
  isPolicyV2,
  looseningReasons,
  parseSiwe,
  parseTokenBudget,
  policyFromFile,
  presetOptions,
  presetPolicy,
  runAutonomyShow,
  runPolicyPreset,
  runPolicySet,
  runPolicyShow,
  signMessageRule
};

// Universal Profile skill — policy v2, autonomy levels and presets (loaded on demand by app.mjs)
// Universal Profile Agent Skill v2.0.0 — MIT-0 — https://github.com/universal-everything/ai-universalprofile-skill
// Built from source fingerprint 07fdc42f69c9 (sha256 of the bundled src/ modules and build inputs) with `npm ci && npm run build` (esbuild, unminified). Do not edit; edit src/ instead.
import { $s11, $s12, $s13, $s17, $s26, $s27, $s29, $s32, $s35, $s36, $s37, $s43, $s45, $s49 } from "./app.mjs";
import { createRequire as __upCreateRequire } from "node:module";
const require = __upCreateRequire(import.meta.url);


// src/verbs/autonomy-run.ts
import { createHash } from "node:crypto";
import { getAddress, isAddress, parseAbi } from "./vendor-viem.mjs";
const { UpError } = $s11;
const { toJson } = $s13;
const { readJson } = $s12;
const {
  DEFAULT_POLICY,
  INITIAL_POLICY,
  LEVELS,
  budgetFor,
  levelUnchosen,
  loadApproval,
  perChain,
  readPolicyFile,
  savePolicy,
  spendFile,
  utcDay
} = $s17;
const { liftX402Suspension, x402Suspension } = $s49;
const { parseValue } = $s26;
const { lsp26Registry } = $s45;
const { tryRead, getBalance, hasCode } = $s37;
const { readControllerPermissions, readControllers } = $s36;
const { ADMIN_PERMISSIONS, CALLTYPE, DATA_KEYS, PERMISSIONS } = $s32;
const { getPreset } = $s35;
const { isWildcardAddress, normaliseAllowedCall } = $s29;
const { controllerFor } = $s43;
const { loadExplain } = $s27;
var LOOK_CEILINGS = { ...INITIAL_POLICY, level: "look", maxTxPerDay: 0 };
var UINT = /^(0|[1-9][0-9]{0,77})$/;
var isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var list = (v, item) => Array.isArray(v) && v.every(item);
var CHAIN_KEY = /^(\*|[1-9][0-9]{0,15})$/;
var TOKEN_KEY = /^(\*|[1-9][0-9]{0,15}):(\*|0x[0-9a-fA-F]{40})$/;
var units = (v) => typeof v === "string" && UINT.test(v);
var amounts = (v) => isObj(v) && Object.entries(v).every(([k, x]) => CHAIN_KEY.test(k) && units(x));
var nat = (v) => Number.isSafeInteger(v) && v >= 0;
function isPolicyV2(p) {
  if (!isObj(p) || p.version !== 2 || !LEVELS.concat("custom").includes(p.level)) return false;
  const usdc = (v) => v === void 0 || typeof v === "string" && /^(0|[1-9][0-9]{0,71})(\.[0-9]{1,6})?$/.test(v);
  return list(p.chains, (c) => c === "*" || nat(c)) && list(p.targets, (t) => typeof t === "string") && list(p.selectors, (s) => typeof s === "string") && amounts(p.maxValuePerTx) && amounts(p.maxValuePerDay) && nat(p.maxTxPerDay) && nat(p.maxRelayValiditySeconds) && typeof p.allowAdmin === "boolean" && isObj(p.tokenBudgets) && Object.entries(p.tokenBudgets).every(([k, b]) => TOKEN_KEY.test(k) && isObj(b) && (units(b.perDay) || b.perDay === "unlimited") && (b.perTx === void 0 || units(b.perTx))) && isObj(p.signing) && list(p.signing.siweDomains, (d) => typeof d === "string") && usdc(p.x402MonthlyUSDC) && usdc(p.x402MaxPerPaymentUSDC) && (p.budget === void 0 || isObj(p.budget) && typeof p.budget.sourceProfile === "string" && (p.budget.chains === void 0 || list(p.budget.chains, nat)));
}
function policyFromFile(raw) {
  if (isObj(raw) && raw.version === 2) {
    const p = { ...INITIAL_POLICY, ...raw };
    return isPolicyV2(p) ? p : LOOK_CEILINGS;
  }
  if (raw !== void 0 && !(isObj(raw) && (raw.version === void 0 || raw.version === 1))) return LOOK_CEILINGS;
  return convertV1({ ...DEFAULT_POLICY, ...raw }) ?? LOOK_CEILINGS;
}
function convertV1(v1) {
  try {
    if (typeof v1.allowTokenMoves !== "boolean" || !list(v1.tokenTargets, (t) => typeof t === "string") || !isObj(v1.maxValuePerTx)) return void 0;
    const n = BigInt(v1.maxTxPerDay);
    const perTx = Object.fromEntries(Object.entries(v1.maxValuePerTx).filter(([k]) => CHAIN_KEY.test(k)));
    const targets = v1.tokenTargets.filter((t) => t === "*" || /^0x[0-9a-fA-F]{40}$/.test(t));
    const p = {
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
      ...v1.x402MonthlyUSDC !== void 0 && { x402MonthlyUSDC: v1.x402MonthlyUSDC },
      ...v1.x402MaxPerPaymentUSDC !== void 0 && { x402MaxPerPaymentUSDC: v1.x402MaxPerPaymentUSDC }
    };
    return isPolicyV2(p) ? p : void 0;
  } catch {
    return void 0;
  }
}
var LEVEL_NAMES = { look: "Look only", social: "Social", "ask-me": "Ask me", budget: "Budget", "own-account": "Own account", custom: "Custom" };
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
function levelPreset(level, opts) {
  const P = PERMISSIONS;
  const reader = getPreset("agent-reader");
  const ticked = [...opts.allowedCalls ?? [], ...(opts.allowTargets ?? []).map((t) => ({ ...t, callTypes: t.callTypes ?? ["CALL", "VALUE"] }))];
  if ((level === "look" || level === "social") && (ticked.length || opts.allowedDataKeys?.length)) throw bad(`level ${level} is a fixed preset: leave out --allowed-calls, --allow-targets and --allowed-keys (or use --level ask-me)`);
  if (level === "ask-me") {
    const wide = ticked.some((t) => {
      try {
        const c = normaliseAllowedCall(t);
        return isWildcardAddress(c.address) && (c.callTypes & (CALLTYPE.CALL | CALLTYPE.VALUE)) !== 0;
      } catch {
        return false;
      }
    });
    if (wide) throw bad("level ask-me asks only for the contracts the human ticks: no wildcard address with CALL or VALUE", "list the exact contracts with --allow-targets");
  }
  if (level === "look") return { ...reader, name: "level look", permissions: P.STATICCALL, summary: "Look only: STATICCALL on token contracts only; no SIGN.", notes: ["Worst case: nothing can be moved or signed."] };
  if (level === "social") {
    const follow = ["0x4dbf27cc", "0x015a4ead", "0xcf8711c8", "0x8dd1e47e"].map((selector) => ({ callTypes: CALLTYPE.CALL, address: lsp26Registry().address, standard: "0xffffffff", selector }));
    return { ...reader, name: "level social", permissions: P.CALL | P.SETDATA | P.EXECUTE_RELAY_CALL, summary: "Social: follow/unfollow on the follower registry and the profile metadata key.", allowedCalls: follow, allowedDataKeys: [DATA_KEYS.LSP3Profile], notes: ["Worst case: unwanted follows or a changed profile picture."] };
  }
  if (level === "ask-me") {
    const value = (opts.allowTargets ?? []).some((t) => /VALUE/i.test(String(t.callTypes ?? "VALUE")));
    return { ...reader, name: "level ask-me", permissions: P.CALL | P.STATICCALL | P.EXECUTE_RELAY_CALL | (value ? P.TRANSFERVALUE : 0n) | (opts.allowedDataKeys?.length ? P.SETDATA : 0n), summary: "Ask me: only the contracts and data keys you tick; no token-wide CALL.", allowedCalls: [], allowedDataKeys: [], notes: ["Worst case: whatever the ticked contracts allow, if the agent goes around the skill.", "Tick contracts with --allow-targets and data keys with --allowed-keys; with none, the agent can call nothing."] };
  }
  if (level === "own-account") return { ...getPreset("agent-owner"), notes: ["Worst case: everything in this profile, and the profile itself."] };
  throw new UpError("BAD_ARGS", level === "budget" ? "level budget needs no permission on the human's profile" : `unknown level "${level}" (look, social, ask-me, budget, own-account)`, {
    hint: "Budget: the agent acts from its own profile; fund it, or give it an LSP7 allowance from your wallet (authorizeOperator); then up policy preset budget"
  });
}
var V2_FIELDS = /* @__PURE__ */ new Set(["version", "level", "chains", "targets", "selectors", "maxValuePerTx", "maxValuePerDay", "maxTxPerDay", "tokenBudgets", "signing", "maxRelayValiditySeconds", "allowAdmin", "x402MonthlyUSDC", "x402MaxPerPaymentUSDC", "budget"]);
var V1_FIELDS = /* @__PURE__ */ new Set(["version", "chains", "targets", "selectors", "maxValuePerTx", "maxTxPerDay", "allowAdmin", "allowTokenMoves", "tokenTargets", "x402MonthlyUSDC", "x402MaxPerPaymentUSDC"]);
var NESTED_FIELDS = { signing: /* @__PURE__ */ new Set(["siweDomains"]), budget: /* @__PURE__ */ new Set(["sourceProfile", "chains"]) };
function unknownFields(input, v1) {
  const out = Object.keys(input).filter((k) => !(v1 ? V1_FIELDS : V2_FIELDS).has(k));
  if (v1) return out;
  for (const [field, known] of Object.entries(NESTED_FIELDS)) if (isObj(input[field])) out.push(...Object.keys(input[field]).filter((k) => !known.has(k)).map((k) => `${field}.${k}`));
  if (isObj(input.tokenBudgets)) {
    for (const [key, b] of Object.entries(input.tokenBudgets)) if (isObj(b)) out.push(...Object.keys(b).filter((k) => k !== "perDay" && k !== "perTx").map((k) => `tokenBudgets["${key}"].${k}`));
  }
  return out;
}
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
  const keys = [...Object.keys(before.tokenBudgets), ...Object.keys(after.tokenBudgets)].map((k) => k.toLowerCase().split(":"));
  const chainsOf = /* @__PURE__ */ new Set(["*", ...keys.map((k) => k[0])]);
  const tokensOf = /* @__PURE__ */ new Set(["*", ...keys.map((k) => k[1])]);
  const pairs = [...chainsOf].flatMap((c) => [...tokensOf].map((t) => [c, t]));
  for (const [chain, token] of pairs) {
    if (chain === void 0 || token === void 0) continue;
    const key = `${chain}:${token}`;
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
  if (state === "damaged") return ["policy.json could not be read: the Look only ceilings apply (every write needs a code) until a coded policy set or policy preset writes a new file"];
  const v = raw;
  if (v && typeof v === "object" && v.version === 2) return isPolicyV2({ ...INITIAL_POLICY, ...v }) ? [] : ["policy.json is not a valid version-2 policy: the Look only ceilings apply (every write needs a code)"];
  if (v !== void 0 && !(typeof v === "object" && v !== null && (v.version === void 0 || v.version === 1))) return ["policy.json has an unknown version: the Look only ceilings apply (every write needs a code)"];
  const p = policyFromFile(raw);
  if (p === LOOK_CEILINGS) return ["policy.json is not a valid 1.x policy: the Look only ceilings apply (every write needs a code) until a coded policy set or policy preset writes a new file"];
  return [
    `${state === "none" ? "no policy.json: the 1.x defaults are used" : "policy.json is a 1.x file"}, converted in memory (the file is not rewritten until a coded policy set or policy preset)`,
    "level: custom (1.x limits; review them with up autonomy show)",
    `maxValuePerDay: maxValuePerTx × maxTxPerDay per chain key = ${JSON.stringify(p.maxValuePerDay)} wei (the 1.x daily maximum)`,
    Object.keys(p.tokenBudgets).length ? `tokenBudgets: ${Object.keys(p.tokenBudgets).join(", ")} "unlimited" (1.x allowTokenMoves: any call to these tokens, unlimited approvals included; the widest setting — narrow it with a per-day amount: up policy set with a LIMIT or action code)` : "tokenBudgets: none (1.x allowTokenMoves false: every token move needs a code, as in 1.x)",
    'signing.siweDomains: ["*"] (every EIP-4361 sign-in message passes as in 1.x; any other message to sign now needs a code)',
    "maxRelayValiditySeconds: 3600 (relay windows longer than one hour need a code)"
  ];
}
var NO_LEVEL = "not chosen yet";
async function policyCheck(home) {
  const f = await readPolicyFile(home);
  const policy = f.state === "damaged" ? LOOK_CEILINGS : policyFromFile(f.raw);
  const notes = conversionNotes(f.raw, f.state);
  const bad2 = policy === LOOK_CEILINGS;
  const widest = describeLimits(policy).widest;
  return {
    name: "policy",
    ok: !bad2,
    detail: [levelUnchosen(f.text) ? `level ${NO_LEVEL} (the first limits: no money moves without a code)` : `level ${LEVEL_NAMES[policy.level]}`, ...notes, ...widest].join("; "),
    ...bad2 ? { remedy: "every write needs the human's code until a coded up policy preset or up policy set writes a valid file" } : widest.length ? { remedy: `narrow it with up policy set (the human's code), e.g. a per-day token amount instead of "unlimited"` } : {}
  };
}
var POPUP_ON = "Pop-ups are on: for an ordinary action above my limits (sending coins, tokens or NFTs, or a contract call I can read that carries no warning), this app asks you in its own box instead of with a code. Everything else always needs a typed code: changes to who controls the profile or what its controllers may do, changes to my limits, settings, keys and backups, signatures, and anything I can't fully explain.";
async function popupState() {
  if (process.env.UP_MCP_SERVER !== "1") return { state: "not-here", say: "Pop-ups are not used here: they exist only where a chat app runs me as its own tool server and you switched them on in that app's settings. Here I ask with codes." };
  const s = (await loadApproval()).hostApprovalState();
  if (s.available) return { state: "on", say: POPUP_ON };
  if (s.enabled) return { state: "on-no-box", say: "Pop-ups are switched on, but this app can't show them, so I ask with codes." };
  return { state: "off", say: "Pop-ups are off: above my limits I ask with a code. Only you can switch them on, in this app's settings for me; I can't." };
}
async function doctorChecks(home) {
  const popup = await popupState().catch(() => void 0);
  return [await policyCheck(home), ...popup ? [{ name: "host-popup", ok: true, detail: `${popup.state}: ${popup.say}` }] : []];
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
  const converted = v1 ? convertV1({ ...DEFAULT_POLICY, ...input, version: 1 }) : void 0;
  if (v1 && !converted) throw bad("the 1.x policy document is not valid", 'allowTokenMoves is true or false, tokenTargets a list of token addresses or "*", amounts decimal wei strings, counts whole numbers');
  const next = converted ? { ...converted, level: now.policy.level } : { ...now.policy, ...input, version: 2, level: now.policy.level };
  for (const field of ["x402MonthlyUSDC", "x402MaxPerPaymentUSDC"]) {
    const v = next[field];
    if (v !== void 0 && (typeof v !== "string" || !/^(0|[1-9][0-9]{0,71})(\.[0-9]{1,6})?$/.test(v))) throw bad(`${field} must be a non-negative decimal string with at most six fractional digits`);
  }
  if (!isPolicyV2(next)) throw bad("the resulting policy is not valid", 'amounts are decimal wei strings, tokenBudgets {"<chainId|*>:<token|*>": {"perDay": "<units>|unlimited", "perTx"?: "<units>"}}, signing {"siweDomains": [...]}, counts are whole numbers');
  const unknown = unknownFields(input, v1);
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
  const changes = await loadExplain().then(async (x) => x.limitChangesInWords(now.policy, next, await x.wordsFor(ctx, await x.cachedTokenFacts(ctx, next)))).catch(() => void 0);
  const changed = !changes ? "the new limits are in the confirmation" : changes.length ? changes.slice(0, 6).join("; ") + (changes.length > 6 ? `; and ${changes.length - 6} more` : "") : "nothing that changes what I may do";
  await ctx.consent({
    verb: "policy set",
    risk: "admin",
    kind,
    summary: { newPolicy: next, ...loosens.length ? { loosens } : { onlyTightens: true }, ...lifts && { liftsX402Suspension: lifts }, ...changes && { changes } },
    body: { resultingPolicySha256: sha(resulting), currentPolicySha256: now.fileSha256, liftsX402Suspension: !!suspended },
    describe: `${loosens.length ? "change my limits" : "lower my limits"}: ${changed}${lifts ? ". This also lets me pay for web content again; it was stopped because my key showed up in something I paid for, so only approve once that key has been replaced" : ""}`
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
  const describe = await loadExplain().then(async (x) => x.levelSentence(level, next, await x.wordsFor(ctx, await x.cachedTokenFacts(ctx, next)))).catch(() => `switch to ${LEVEL_NAMES[level]}. Worst case if I make a mistake: ${WORST_CASE[level]}`);
  await ctx.consent({
    verb: "policy preset",
    risk: "admin",
    kind: "LEVEL",
    summary: { level, levelName: LEVEL_NAMES[level], worstCase: WORST_CASE[level], from: now.policy.level, newPolicy: next },
    body: { level, resultingPolicySha256: sha(resulting), currentPolicySha256: now.fileSha256 },
    describe
  });
  if (ctx.flags.dryRun) return { data: { dryRun: true, level, worstCase: WORST_CASE[level], policy: next } };
  await savePolicy(ctx.home, next);
  return { data: { level, worstCase: WORST_CASE[level], policy: next }, text: `autonomy level ${LEVEL_NAMES[level]} saved. Worst case: ${WORST_CASE[level]}` };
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
  let profiles = [];
  if (policy.level === "social") {
    try {
      profiles = [await ctx.profile(a.profile)];
    } catch {
    }
  }
  const presetDiff = policy.level === "custom" || policy.level === "budget" || policy.level === "own-account" ? [] : looseningReasons(presetPolicy(policy.level, { profiles }), policy);
  const flags = [...limits.widest, ...presetDiff.map((d) => `ceilings wider than the ${LEVEL_NAMES[policy.level]} preset: ${d}`)];
  let chain;
  if (!a.offline) {
    try {
      const chainId = ctx.chainId(a.chain);
      const signer = controllerFor(await ctx.config(), chainId) ?? await ctx.signer(chainId).catch(() => void 0);
      const profile = await ctx.profile(a.profile, chainId);
      chain = { chainId, profile };
      if (!await hasCode(ctx, chainId, profile)) chain.deployed = "no: the profile is not deployed on this chain; the first key would control this address if anyone deployed it here";
      else {
        chain.nativeBalance = (await getBalance(ctx, chainId, profile)).toString();
        if (signer) {
          const me = await readControllerPermissions(ctx, chainId, profile, signer.address);
          const value = me.permissions.value;
          chain.agentKey = { address: signer.address, permissions: me.permissions.names, allowedCalls: me.allowedCallsDescribed, allowedDataKeys: me.allowedDataKeys };
          const P = PERMISSIONS;
          const tokenWide = me.allowedCalls.some((c) => /^0x(ff){20}$/i.test(c.address) && (c.callTypes & (CALLTYPE.CALL | CALLTYPE.VALUE)) !== 0) || (value & (P.SUPER_CALL | P.SUPER_TRANSFERVALUE)) !== 0n;
          if (tokenWide && policy.level !== "own-account" && policy.level !== "budget") flags.push(`level ${LEVEL_NAMES[policy.level]} but the agent's key has token-wide CALL or SUPER_CALL/SUPER_TRANSFERVALUE on chain ${chainId} (it can move every token in the profile if it goes around the skill): narrow it with a new link, up permissions authorize-link --level ask-me`);
          if ((value & ADMIN_PERMISSIONS) !== 0n && policy.level !== "own-account" && policy.level !== "custom") flags.push(`level ${LEVEL_NAMES[policy.level]} but the agent's key can change controllers or ownership on chain ${chainId}`);
          const beyond = policy.level === "look" ? P.CALL | P.TRANSFERVALUE | P.SETDATA | P.DEPLOY | P.SUPER_SETDATA | P.SIGN : policy.level === "social" ? P.TRANSFERVALUE | P.DEPLOY | P.SUPER_SETDATA | P.SIGN : 0n;
          const extra = Object.keys(P).filter((n) => (beyond & P[n] & value) !== 0n);
          if (extra.length) flags.push(`level ${LEVEL_NAMES[policy.level]} but the agent's key has ${extra.join(", ")} on chain ${chainId}`);
          if (policy.level === "social") {
            let registry = "";
            try {
              registry = lsp26Registry().address.toLowerCase();
            } catch {
            }
            const others = me.allowedCalls.filter((c) => (c.callTypes & (CALLTYPE.CALL | CALLTYPE.VALUE)) !== 0 && c.address.toLowerCase() !== registry && !/^0x(ff){20}$/i.test(c.address));
            if (others.length) flags.push(`level Social but the agent's key may call ${others.map((c) => c.address).join(", ")} on chain ${chainId} (beyond the follower registry)`);
          }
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
  const x = await loadExplain().catch(() => void 0);
  let role = "unknown";
  try {
    const word = x ? await x.profileWord(ctx, await ctx.identity(a.profile)) : "the";
    role = word === "my" ? "own" : word === "your" ? "joined" : "unknown";
  } catch {
  }
  const unchosen = levelUnchosen(f.text);
  if (unchosen && role === "joined") flags.push("no level is chosen yet and this profile belongs to the human: offer the levels once, one line each with its worst case (references/permissions.md), and set the one they pick with up policy preset and their LEVEL code");
  if (role === "joined" && policy.level === "own-account") flags.push("the level is Own account, but this profile belongs to the human: offer Ask me (or Budget when they give you money to spend) with up policy preset and their LEVEL code");
  const agentKey = chain?.agentKey?.permissions;
  const levelName = unchosen ? NO_LEVEL : LEVEL_NAMES[policy.level];
  const worstCase = unchosen ? "What the profile holds and what the agent's key is allowed to do there." : WORST_CASE[policy.level];
  let say = `Autonomy level: ${levelName}. Worst case: ${worstCase}`;
  try {
    if (x) say = x.autonomySay(policy, today, await x.wordsFor(ctx, await x.cachedTokenFacts(ctx, policy)), role, agentKey?.length ? [x.permissionWords(agentKey)] : void 0, unchosen);
  } catch {
  }
  const popup = await popupState().catch(() => void 0);
  if (popup && (popup.state === "on" || popup.state === "on-no-box")) say += ` ${popup.say}`;
  const data = {
    say,
    profileRole: role,
    level: policy.level,
    levelChosen: !unchosen,
    levelName,
    worstCase,
    ...popup && { popup },
    alone: limits.alone,
    needsCode: limits.needsCode,
    today,
    ...flags.length && { flags },
    ...converted.length && { converted },
    ...chain && { chain },
    note: "These are the skill's own limits. On a host where the agent also has a shell, only the on-chain limits hold: the money in the profile and the permissions of the agent's key."
  };
  const text = [
    say,
    "",
    `Autonomy level: ${levelName}. Worst case: ${worstCase}`,
    ...popup ? [popup.say] : [],
    "I do alone:",
    ...limits.alone.map((l) => `  - ${l}`),
    "Needs your code:",
    ...limits.needsCode.map((l) => `  - ${l}`),
    `Today (${today.day} UTC): ${today.actionsLeft} actions left`,
    ...flags.map((x2) => `Note: ${x2}`),
    ...converted.map((c) => `Converted: ${c}`),
    // no chain given is not an error to show: the line is left out (M7)
    ...chain && !chain.error ? [`On chain: ${toJson(chain, false)}`] : chain && !/no chain given/.test(String(chain.error)) ? [`On chain: could not be read (${chain.error})`] : []
  ];
  return { data, text: text.join("\n") };
}
export {
  LEVEL_NAMES,
  LOOK_CEILINGS,
  POPUP_ON,
  V2_FIELDS,
  WORST_CASE,
  conversionNotes,
  convertV1,
  describeLimits,
  doctorChecks,
  isPolicyV2,
  levelPreset,
  looseningReasons,
  parseTokenBudget,
  policyCheck,
  policyFromFile,
  popupState,
  presetOptions,
  presetPolicy,
  runAutonomyShow,
  runPolicyPreset,
  runPolicySet,
  runPolicyShow,
  unknownFields
};

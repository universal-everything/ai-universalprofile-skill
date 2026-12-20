// Universal Profile skill — approval codes (loaded on demand by app.mjs)
// Universal Profile Agent Skill v2.0.0 — MIT-0 — https://github.com/universal-everything/ai-universalprofile-skill
// Built from source fingerprint 07fdc42f69c9 (sha256 of the bundled src/ modules and build inputs) with `npm ci && npm run build` (esbuild, unminified). Do not edit; edit src/ instead.
import { $s6, $s7, $s10, $s11, $s12, $s13, $s14, $s17, $s20, $s27, $s49 } from "./app.mjs";
import { createRequire as __upCreateRequire } from "node:module";
const require = __upCreateRequire(import.meta.url);


// src/core/approval.ts
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { appendFile } from "node:fs/promises";
const { ALWAYS_HUMAN_VERBS, loadPolicy } = $s17;
const { ensureDir, paths: paths2 } = $s12;
const { toJson } = $s13;
const { UpError: UpError3 } = $s11;
const { writeFileAtomic, isJsonObject } = $s12;
const { withLock: withLock2 } = $s14;
const { releaseKeys } = $s13;
const { assertNothingSecretToWrite, registerSecret, registerSecretAfterOutput } = $s20;
const { x402Suspension } = $s49;

// src/core/policy-eval.ts
import { readdir, unlink } from "node:fs/promises";
import { decodeFunctionData, parseAbi as parseAbi2, toFunctionSelector as toFunctionSelector2 } from "./vendor-viem.mjs";
const { DEFAULT_USEROP_FEE_CEILING, budgetFor: budgetFor2, perChain, spendFile, utcDay } = $s17;
const { paths, readJson, writeJson } = $s12;
const { UpError: UpError2 } = $s11;
const { withLock } = $s14;

// src/core/token-guard.ts
import { encodeFunctionData, parseAbi, toFunctionSelector } from "./vendor-viem.mjs";
const { budgetFor } = $s17;
const { UpError } = $s11;
var TOKEN_SAFE_SELECTORS = new Set(
  [
    "function revokeOperator(address,address,bool,bytes)",
    // LSP7
    "function revokeOperator(address,bytes32,bool,bytes)",
    // LSP8
    "function decreaseAllowance(address,address,uint256,bytes)",
    // LSP7
    "function decreaseAllowance(address,uint256)",
    // ERC-20 (OZ)
    "function setData(bytes32,bytes)",
    // LSP4 metadata (issuer)
    "function setDataBatch(bytes32[],bytes[])",
    "function setDataForTokenId(bytes32,bytes32,bytes)",
    "function setDataBatchForTokenIds(bytes32[],bytes32[],bytes[])",
    // read-only functions (harmless even when executed as a transaction)
    "function balanceOf(address)",
    "function totalSupply()",
    "function decimals()",
    "function name()",
    "function symbol()",
    "function owner()",
    "function allowance(address,address)",
    "function authorizedAmountFor(address,address)",
    "function getOperatorsOf(address)",
    "function getOperatorsOf(bytes32)",
    "function isOperatorFor(address,bytes32)",
    "function tokenOwnerOf(bytes32)",
    "function tokenIdsOf(address)",
    "function getData(bytes32)",
    "function getDataBatch(bytes32[])",
    "function getDataForTokenId(bytes32,bytes32)",
    "function supportsInterface(bytes4)",
    "function ownerOf(uint256)",
    "function isApprovedForAll(address,address)",
    "function getApproved(uint256)"
  ].map((s) => toFunctionSelector(s).toLowerCase())
);
var LSP7_IDS = ["0xc52d6008", "0xb3c4928f", "0xdaa746b7"];
var LSP8_IDS = ["0x3a271706", "0xecad9f75", "0x30dc5278"];
var NFT_IDS = ["0x80ac58cd", "0xd9b67a26"];
var probeAbi = parseAbi(["function supportsInterface(bytes4) view returns (bool)", "function totalSupply() view returns (uint256)", "function balanceOf(address) view returns (uint256)"]);
var cache = /* @__PURE__ */ new Map();
function isRevert(e) {
  const code = e?.code;
  if (code === 3) return true;
  return /revert|invalid opcode|vm execution error|execution error/i.test(String(e?.message ?? ""));
}
var TokenCheckUnavailable = class extends Error {
};
async function call(ctx, chainId, to, data) {
  try {
    const r = await ctx.rpc.request(chainId, "eth_call", [{ to, data }, "latest"]);
    return typeof r === "string" ? r : void 0;
  } catch (e) {
    if (isRevert(e)) return void 0;
    throw new TokenCheckUnavailable(String(e?.message ?? e));
  }
}
async function isTokenContract(ctx, chainId, target) {
  const key = `${chainId}:${target.toLowerCase()}`;
  if (cache.has(key)) return cache.get(key);
  let code;
  try {
    code = await ctx.rpc.request(chainId, "eth_getCode", [target, "latest"]);
  } catch (e) {
    throw new TokenCheckUnavailable(String(e?.message ?? e));
  }
  let token = false;
  if (code && code !== "0x") {
    for (const id of [...LSP7_IDS, ...LSP8_IDS, ...NFT_IDS]) {
      const r = await call(ctx, chainId, target, encodeFunctionData({ abi: probeAbi, functionName: "supportsInterface", args: [id] }));
      if (r && r.length >= 66 && BigInt(r.slice(0, 66)) === 1n) {
        token = true;
        break;
      }
    }
    if (!token) {
      const ts = await call(ctx, chainId, target, encodeFunctionData({ abi: probeAbi, functionName: "totalSupply" }));
      const bal = await call(ctx, chainId, target, encodeFunctionData({ abi: probeAbi, functionName: "balanceOf", args: [target] }));
      token = Boolean(ts && ts.length === 66 && bal && bal.length === 66);
    }
  }
  cache.set(key, token);
  return token;
}
async function isErc721(ctx, chainId, target) {
  const r = await call(ctx, chainId, target, encodeFunctionData({ abi: probeAbi, functionName: "supportsInterface", args: [NFT_IDS[0]] }));
  return Boolean(r && r.length >= 66 && BigInt(r.slice(0, 66)) === 1n);
}
function delegated(policy, chainId, target) {
  const b = budgetFor(policy, chainId, target);
  return b?.perDay === "unlimited" && b.perTx === void 0;
}
async function guardTokenMoves(ctx, policy, req) {
  if (req.chainId === void 0) return;
  const calls = req.calls?.length ? req.calls.map((c) => ({ target: c.to, selector: c.data.length >= 10 ? c.data.slice(0, 10) : "0x", value: c.value })) : req.target ? [{ target: req.target, selector: req.selector, value: req.value }] : [];
  for (const c of calls) {
    const sel = (c.selector ?? "0x").toLowerCase();
    if (sel === "0x" || TOKEN_SAFE_SELECTORS.has(sel)) continue;
    if (delegated(policy, req.chainId, c.target)) continue;
    let token;
    try {
      token = await isTokenContract(ctx, req.chainId, c.target);
    } catch (e) {
      if (!(e instanceof TokenCheckUnavailable)) throw e;
      throw new UpError("POLICY_DENIED", `outside the delegated policy: could not check whether ${c.target} is a token contract (RPC error: ${e.message.slice(0, 160)}), so function ${sel} may move assets`, {
        hint: "retry when the RPC works again, or show the human details.approval.say and pass the code from their reply with --approval",
        details: { confirmation: { action: req.verb, chainId: req.chainId, ...req.summary }, target: c.target, selector: sel, reason: "token-check-unavailable" }
      });
    }
    if (token) {
      throw new UpError("POLICY_DENIED", `outside the delegated policy: ${c.target} is a token contract and function ${sel} may move assets or grant spending rights (no "unlimited" budget for it in policy.tokenBudgets)`, {
        hint: "show the human details.approval.say and pass the code from their reply with --approval, or to delegate this token via up policy set (LIMIT code)",
        details: { confirmation: { action: req.verb, chainId: req.chainId, ...req.summary }, target: c.target, selector: sel }
      });
    }
  }
}

// src/core/policy-eval.ts
var VALUE_MOVING_SIGNATURES = [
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
  "function setPreSignature(bytes,bool)"
];
var VALUE_MOVING_SELECTORS = new Set(VALUE_MOVING_SIGNATURES.map((s) => toFunctionSelector2(s).toLowerCase()));
var selectorOf = (data) => data && data.length >= 10 ? data.slice(0, 10).toLowerCase() : "0x";
var inList = (list, v) => list.includes("*") || list.some((x) => String(x).toLowerCase() === v.toLowerCase());
function policyAllows(p, req) {
  if (req.outside) return { ok: false, reason: req.outside };
  if (req.chainId !== void 0 && !inList(p.chains, String(req.chainId))) return { ok: false, reason: `chain ${req.chainId} is not in policy.chains`, plain: { code: "chain", chainId: req.chainId } };
  if (req.target && !inList(p.targets, req.target)) return { ok: false, reason: `target ${req.target} is not in policy.targets`, plain: { code: "target", chainId: req.chainId } };
  if (req.selector !== void 0 && !inList(p.selectors, req.selector)) return { ok: false, reason: `selector ${req.selector} is not in policy.selectors`, plain: { code: "function", chainId: req.chainId } };
  if (req.value !== void 0 && req.value > 0n) {
    const cap = perChain(p.maxValuePerTx, req.chainId ?? "*");
    if (req.value > cap) return { ok: false, reason: `value ${req.value} wei exceeds policy.maxValuePerTx (${cap} wei) on chain ${req.chainId}`, plain: nativeCap(p, req.chainId, req.value, cap) };
  }
  return { ok: true };
}
function nativeCap(p, chainId, amount, cap) {
  const day = perChain(p.maxValuePerDay, chainId ?? "*");
  return day === 0n ? { code: "native-per-day", chainId, amount: amount.toString(), cap: "0" } : { code: "native-per-tx", chainId, amount: amount.toString(), cap: cap.toString() };
}
var MAX_NESTING = 3;
var NEST_ABI = parseAbi2([
  "function execute(uint256,address,uint256,bytes)",
  // ERC725X (profile, vault)
  "function executeBatch(uint256[],address[],uint256[],bytes[])",
  "function execute(bytes)",
  // LSP6 Key Manager
  "function executeBatch(uint256[],bytes[])",
  "function batchCalls(bytes[])"
  // LSP0 / LSP9 / LSP7 / LSP8: each payload is a call of the contract to itself
]);
var NEST = Object.fromEntries(NEST_ABI.map((f) => [toFunctionSelector2(f).toLowerCase(), f.inputs.length]));
var BATCH_CALLS = toFunctionSelector2("function batchCalls(bytes[])").toLowerCase();
var RELAY_SELECTORS = new Set(["function executeRelayCall(bytes,uint256,uint256,bytes)", "function executeRelayCallBatch(bytes[],uint256[],uint256[],uint256[],bytes[])"].map((s) => toFunctionSelector2(s).toLowerCase()));
function innerCalls(c) {
  const sel = selectorOf(c.data);
  if (RELAY_SELECTORS.has(sel)) return { reason: "a signed relay call made from inside a call is not checked on its own" };
  if (!(sel in NEST)) return void 0;
  let d;
  try {
    d = decodeFunctionData({ abi: NEST_ABI, data: c.data });
  } catch {
    return { reason: `function ${sel} looks like execute but its calls could not be decoded` };
  }
  const a = d.args;
  const checkedOps = (calls) => calls.some((x) => x.operation === 4) ? { reason: "a nested DELEGATECALL is not checked on its own" } : { calls };
  if (sel === BATCH_CALLS) return { calls: a[0].map((data) => ({ to: c.to, value: 0n, data })) };
  if (a.length === 4 && !Array.isArray(a[0])) return checkedOps([{ operation: Number(a[0]), to: a[1], value: BigInt(a[2]), data: a[3] }]);
  if (a.length === 4) {
    const [ops, tos, values, datas] = a;
    if (ops.length !== tos.length || tos.length !== values.length || values.length !== datas.length) return { reason: "executeBatch with lists of different lengths" };
    return checkedOps(ops.map((op, i) => ({ operation: Number(op), to: tos[i], value: BigInt(values[i]), data: datas[i] })));
  }
  const payloads = a.length === 1 ? [a[0]] : a[1];
  const out = [];
  for (const payload of payloads) {
    const r = innerCalls({ to: c.to, value: 0n, data: payload });
    if (!r || "reason" in r || NEST[selectorOf(payload)] !== 4) return { reason: "a Key Manager call whose payload is not an execute/executeBatch is not checked on its own" };
    out.push(...r.calls);
  }
  return { calls: out };
}
function expandCalls(calls, depth = 0) {
  const out = [];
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
function nativeOf(calls, depth = 0) {
  let total = 0n;
  for (const c of calls) {
    const inner = depth < MAX_NESTING ? innerCalls(c) : void 0;
    const nested = inner && "calls" in inner ? nativeOf(inner.calls, depth + 1) : 0n;
    total += c.value > nested ? c.value : nested;
  }
  return total;
}
var sum = (xs) => xs.reduce((t, x) => t + BigInt(x), 0n);
var AMOUNT_RULES = [
  ["function transfer(address,address,uint256,bool,bytes)", (a) => ({ amount: a[2] })],
  // LSP7
  ["function transferBatch(address[],address[],uint256[],bool[],bytes[])", (a) => ({ amount: sum(a[2]) })],
  ["function authorizeOperator(address,uint256,bytes)", (a) => ({ amount: a[1], grant: true })],
  ["function increaseAllowance(address,uint256,bytes)", (a) => ({ amount: a[1], grant: true })],
  ["function transfer(address,address,bytes32,bool,bytes)", () => ({ amount: 1n })],
  // LSP8
  ["function transferBatch(address[],address[],bytes32[],bool[],bytes[])", (a) => ({ amount: BigInt(a[2].length) })],
  ["function authorizeOperator(address,bytes32,bytes)", () => ({ amount: 1n })],
  ["function transfer(address,uint256)", (a) => ({ amount: a[1] })],
  // ERC-20
  ["function transferFrom(address,address,uint256)", async (a, nft) => await nft() ? { amount: 1n } : { amount: a[2] }],
  // ERC-20 or ERC-721
  ["function approve(address,uint256)", async (a, nft) => await nft() ? { amount: 1n } : { amount: a[1], grant: true }],
  ["function increaseAllowance(address,uint256)", (a) => ({ amount: a[1], grant: true })],
  ["function safeTransferFrom(address,address,uint256)", () => ({ amount: 1n })],
  // ERC-721
  ["function safeTransferFrom(address,address,uint256,bytes)", () => ({ amount: 1n })],
  ["function safeTransferFrom(address,address,uint256,uint256,bytes)", (a) => ({ amount: a[3] })],
  // ERC-1155
  ["function safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)", (a) => ({ amount: sum(a[3]) })]
];
var AMOUNT_ABI = parseAbi2(AMOUNT_RULES.map(([s]) => s));
var RULE_BY_SELECTOR = new Map(AMOUNT_RULES.map(([s, r]) => [toFunctionSelector2(s).toLowerCase(), r]));
var UNLIMITED_GRANT = 2n ** 255n;
var tokenKey = (chainId, token) => `${chainId}:${token.toLowerCase()}`;
var COUNTER_LOCK = "counter";
var legacyCounter = (home) => paths.cache(home, "daily-counter.json");
async function readSpend(home, day = utcDay()) {
  const s = await readJson(spendFile(home, day), null);
  if (s && s.day === day) return { day, count: Number(s.count) || 0, native: { ...s.native }, tokens: { ...s.tokens } };
  const old = await readJson(legacyCounter(home), {});
  return { day, count: old.day === day ? Number(old.count) || 0 : 0, native: {}, tokens: {} };
}
async function analyse(ctx, policy, req) {
  const usage = { native: 0n, tokens: /* @__PURE__ */ new Map() };
  let reason;
  let plain;
  const why = (r, p) => {
    if (reason === void 0) plain = p;
    return reason ??= r;
  };
  const top = policyAllows(policy, req);
  if (!top.ok) why(top.reason, top.plain);
  if (req.feeCeiling !== void 0 && req.feeCeiling > DEFAULT_USEROP_FEE_CEILING) why(`fee ceiling ${req.feeCeiling} wei is above the default ${DEFAULT_USEROP_FEE_CEILING} wei (0.01 native)`, { code: "fee-ceiling", chainId: req.chainId, amount: req.feeCeiling.toString(), cap: DEFAULT_USEROP_FEE_CEILING.toString() });
  if (req.relayValidity !== void 0) {
    const w = req.relayValidity === "unlimited" ? void 0 : BigInt(req.relayValidity);
    if (w === void 0) why("the relay call would be valid without end (no validity limit)", { code: "relay-unlimited" });
    else if (w > BigInt(policy.maxRelayValiditySeconds)) why(`the relay call would stay valid for ${w} s, longer than policy.maxRelayValiditySeconds (${policy.maxRelayValiditySeconds} s)`, { code: "relay-window", amount: w.toString(), cap: String(policy.maxRelayValiditySeconds) });
  }
  const expanded = expandCalls(req.calls ?? []);
  if (expanded.reason) why(expanded.reason, { code: "uncounted" });
  for (const c of expanded.calls) {
    const v = policyAllows(policy, { ...req, calls: void 0, outside: void 0, target: c.to, selector: selectorOf(c.data), value: c.value });
    if (!v.ok) why(`call to ${c.to}: ${v.reason}`, v.plain);
  }
  const callsNative = nativeOf(req.calls ?? []);
  usage.native = (req.value ?? 0n) > callsNative ? req.value ?? 0n : callsNative;
  if (usage.native > 0n) {
    const cap = perChain(policy.maxValuePerTx, req.chainId ?? "*");
    if (usage.native > cap) why(`the transaction sends ${usage.native} wei in total, above policy.maxValuePerTx (${cap} wei) on chain ${req.chainId}`, nativeCap(policy, req.chainId, usage.native, cap));
  }
  const chainId = req.chainId;
  if ((req.risk === "write" || req.risk === "admin") && chainId !== void 0) {
    const spend = await readSpend(ctx.home);
    const checked = req.calls?.length ? expanded.calls : req.target && req.selector ? [{ to: req.target, value: req.value ?? 0n, data: req.selector }] : [];
    for (const c of checked) {
      const sel = selectorOf(c.data);
      if (sel === "0x" || TOKEN_SAFE_SELECTORS.has(sel) || sel in NEST && sel !== BATCH_CALLS) continue;
      const rule = RULE_BY_SELECTOR.get(sel);
      const budget = budgetFor2(policy, chainId, c.to);
      if (budget?.perDay === "unlimited" && budget.perTx === void 0) continue;
      if (rule) {
        let a;
        let unknown;
        try {
          const d = decodeFunctionData({ abi: AMOUNT_ABI, data: c.data });
          a = await rule([...d.args ?? []], () => isErc721(ctx, chainId, c.to));
        } catch (e) {
          unknown = e instanceof TokenCheckUnavailable ? `could not check whether ${c.to} is an ERC-721 token (RPC error), so the amount of function ${sel} is unknown` : `function ${sel} on ${c.to}: its amount could not be decoded`;
        }
        const key = tokenKey(chainId, c.to);
        const total = (usage.tokens.get(key) ?? 0n) + BigInt(a?.amount ?? 0n);
        if (a) usage.tokens.set(key, total);
        if (!budget) why(`token ${c.to}: function ${sel} moves assets or grants spending rights and policy.tokenBudgets has no budget for this token`, { code: "token-no-budget", chainId, token: c.to });
        else if (!a) why(unknown, { code: "uncounted", chainId, token: c.to });
        else if (a.grant && BigInt(a.amount) >= UNLIMITED_GRANT && budget.perDay !== "unlimited") why(`token ${c.to}: an unlimited approval or operator grant needs the human's code (its budget is not "unlimited")`, { code: "unlimited-grant", chainId, token: c.to });
        else if (budget.perTx !== void 0 && total > BigInt(budget.perTx)) why(`token ${c.to}: ${total} in this transaction is above its per-transaction budget (${budget.perTx})`, { code: "token-per-tx", chainId, token: c.to, amount: total.toString(), cap: budget.perTx });
        else if (budget.perDay !== "unlimited" && BigInt(spend.tokens[key] ?? "0") + total > BigInt(budget.perDay)) why(`token ${c.to}: ${a.amount} would bring today's total to ${BigInt(spend.tokens[key] ?? "0") + total}, above its daily budget (${budget.perDay}) on chain ${chainId}`, { code: "token-per-day", chainId, token: c.to, amount: total.toString(), cap: budget.perDay, used: spend.tokens[key] ?? "0" });
        continue;
      }
      if (delegated(policy, chainId, c.to)) continue;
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
        if (e instanceof UpError2 && e.code === "POLICY_DENIED") why(e.message.replace(/^outside the delegated policy: /, ""), { code: "token-no-budget", chainId, token: c.to });
        else throw e;
      }
    }
  }
  if (usage.native > 0n && chainId !== void 0) {
    const spend = await readSpend(ctx.home);
    const cap = perChain(policy.maxValuePerDay, chainId);
    const after = BigInt(spend.native[String(chainId)] ?? "0") + usage.native;
    if (after > cap) why(`value ${usage.native} wei would bring today's native total on chain ${chainId} to ${after} wei, above policy.maxValuePerDay (${cap} wei)`, { code: "native-per-day", chainId, amount: usage.native.toString(), cap: cap.toString(), used: spend.native[String(chainId)] ?? "0" });
  }
  return { reason, plain, usage };
}
var analysed = /* @__PURE__ */ new WeakMap();
async function evaluatePolicy(ctx, policy, req) {
  const { reason, plain, usage } = await analyse(ctx, policy, req);
  analysed.set(req, usage);
  if (plain) plainReasons.set(req, plain);
  if (reason) return reason;
  const spend = await readSpend(ctx.home);
  if (spend.count >= policy.maxTxPerDay) {
    plainReasons.set(req, { code: "actions-per-day", cap: String(policy.maxTxPerDay), used: String(spend.count) });
    return `daily limit of ${policy.maxTxPerDay} autonomous actions reached`;
  }
  return void 0;
}
var plainReasons = /* @__PURE__ */ new WeakMap();
var limitReasonOf = (req) => plainReasons.get(req);
var add = (m, k, v) => {
  const n = BigInt(m[k] ?? "0") + v;
  if (n > 0n) m[k] = n.toString();
  else delete m[k];
};
async function prune(home, day) {
  const cutoff = new Date(Date.parse(day) - 31 * 864e5).toISOString().slice(0, 10);
  try {
    for (const n of await readdir(paths.cache(home))) {
      const m = /^spend-(\d{4}-\d{2}-\d{2})\.json$/.exec(n);
      if (m && m[1] < cutoff) await unlink(paths.cache(home, n)).catch(() => {
      });
    }
  } catch {
  }
}
async function recordAction(ctx, policy, req, _via) {
  const home = ctx.home;
  let usage = analysed.get(req);
  if (!usage) usage = await analyse(ctx, policy, req).then((r) => r.usage, () => ({ native: 0n, tokens: /* @__PURE__ */ new Map() }));
  const u = usage;
  const chain = req.chainId === void 0 ? void 0 : String(req.chainId);
  const apply = (s, sign) => {
    s.count = Math.max(0, s.count + Number(sign));
    if (chain !== void 0 && u.native > 0n) add(s.native, chain, sign * u.native);
    for (const [k, v] of u.tokens) add(s.tokens, k, sign * v);
  };
  const day = await withLock(home, COUNTER_LOCK, async () => {
    const s = await readSpend(home);
    const fresh = !await readJson(spendFile(home, s.day), null);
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

// src/core/approval.ts
const { generatePassword } = $s6;

// src/core/approval-kinds.ts
var VERB_APPROVAL_KINDS = {
  // action: a write or admin above the limits
  "account 4337 deploy-entrypoint": "action",
  "account 4337 deploy-extension": "action",
  "account 4337 deposit": "action",
  "account 4337 disable": "action",
  "account 4337 enable": "action",
  "account 4337 withdraw": "action",
  "account data set": "action",
  "account deploy": "action",
  "account extensions add": "action",
  "account extensions remove": "action",
  "account manifest export": "action",
  "account urd set": "action",
  "allowed-calls set": "action",
  "allowed-keys set": "action",
  "contract call": "action",
  "controller add": "action",
  "controller edit": "action",
  "controller remove": "action",
  "exec batch": "action",
  "exec relay": "action",
  "exec send": "action",
  "exec userop": "action",
  follow: "action",
  "follow batch": "action",
  "nonce channel create": "action",
  "ownership accept": "action",
  "ownership renounce": "action",
  "ownership transfer": "action",
  "profile metadata set": "action",
  "relayer execute": "action",
  "sign message": "action",
  "sign typed-data": "action",
  "token approve": "action",
  "token transfer": "action",
  unfollow: "action",
  "x402 pay": "action",
  // LIMIT: policy set (loosening; until session B's loosening rule every policy set, fail closed)
  "policy set": "LIMIT",
  // LEVEL: policy preset (session B)
  "policy preset": "LEVEL",
  // CONFIG: whom the skill trusts or acts for
  "bundler set": "CONFIG",
  "chains rpc set": "CONFIG",
  "config set": "CONFIG",
  "relayer add": "CONFIG",
  "relayer remove": "CONFIG",
  "profile link": "CONFIG",
  "profile join": "CONFIG",
  // KEYSTORE: key store choices and key lifecycle
  "backup import": "KEYSTORE",
  "key activate": "KEYSTORE",
  "key new-candidate": "KEYSTORE",
  "key rebind": "KEYSTORE",
  // TODO(session C, WP4 F5): `init --backend <not auto>` and `start --backend/--host` need a KEYSTORE code;
  // `auto` stays free. Until then both create the first key without consent, as in 1.x.
  init: "KEYSTORE",
  start: "KEYSTORE",
  // EXPORT: every file that carries keys
  "backup export": "EXPORT",
  "key backup": "EXPORT",
  // none: state-changing by the MCP hints, but no consent by design (caches, an index, a link file, a quota login)
  "backup list": "none",
  "chains add": "none",
  "chains refresh": "none",
  "chains rpc find": "none",
  "permissions authorize-link": "none",
  "relayer quota": "none"
};

// src/core/approval.ts
const { createRegistry } = $s7;
const { readConfigFile } = $s10;
const { loadExplain } = $s27;
var CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
var CODE_LENGTH = 6;
var CODE_TTL_MS = 5 * 6e4;
var MAX_ATTEMPTS_PER_CODE = 3;
var MAX_WRONG_WINDOW = 10;
var WRONG_WINDOW_MS = 10 * 6e4;
var MAX_PENDING = 20;
var HISTORY_MS = 30 * 6e4;
var SENSITIVE = ["LIMIT", "LEVEL", "CONFIG", "KEYSTORE", "EXPORT"];
var KIND_WORDS = SENSITIVE;
var clock = () => Date.now();
function setApprovalClock(fn) {
  clock = fn ?? (() => Date.now());
}
function resolveKind(req) {
  if (req.kind) return req.kind;
  const listed = VERB_APPROVAL_KINDS[req.verb] ?? VERB_APPROVAL_KINDS[req.verb.replace(/ \([^)]*\)$/, "")];
  if (listed && listed !== "none") return listed;
  if (req.risk === "config") return "CONFIG";
  if (req.risk === "secret") return "KEYSTORE";
  return "action";
}
var isSensitive = (k) => k !== "action";
function newCode() {
  let c = "";
  for (let i = 0; i < CODE_LENGTH; i++) c += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return c;
}
var showCode = (c) => `${c.slice(0, 3)}-${c.slice(3)}`;
function parseApproval(input) {
  if (input === void 0) return void 0;
  if (String(input).trim() === "") return void 0;
  const raw = String(input).trim().replace(/^[`'"“”‘’\s]+|[`'"“”‘’\s.!]+$/g, "");
  const m = /^(?:([A-Za-z]+)[\s:]+)?([A-Za-z0-9][A-Za-z0-9\s-]*)$/.exec(raw);
  let word;
  let rest = raw;
  if (m && m[1] && KIND_WORDS.includes(m[1].toUpperCase())) {
    word = m[1].toUpperCase();
    rest = m[2];
  }
  const code = rest.replace(/[\s-]+/g, "").toUpperCase();
  if (code.length !== CODE_LENGTH || [...code].some((ch) => !CODE_ALPHABET.includes(ch))) {
    throw new UpError3("APPROVAL_CODE_REQUIRED", "--approval takes the one-time code the human replied with (like K7M-4QX), not words: in 2.0.0 free text never approves anything", {
      hint: "run the same command without --approval: the refusal (or a --dry-run preview) carries details.approval with a code and a sentence to show the human. Pass a code only when it appears in the human's own message; never type, guess or reuse one",
      details: { reason: "not-a-code" }
    });
  }
  return { code, ...word ? { word } : {} };
}
function canonical(v) {
  if (typeof v === "bigint") return JSON.stringify(v.toString());
  if (v instanceof Uint8Array) return JSON.stringify("0x" + Buffer.from(v).toString("hex"));
  if (Array.isArray(v)) return `[${v.map((x) => x === void 0 ? "null" : canonical(x)).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v;
    return `{${Object.keys(o).filter((k) => o[k] !== void 0 && typeof o[k] !== "function").sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}
var lowerHex = (s) => typeof s === "string" && /^0x[0-9a-fA-F]*$/.test(s) ? s.toLowerCase() : s;
function digestBody(req) {
  const calls = req.calls?.map((c) => ({ to: lowerHex(c.to), value: c.value, data: lowerHex(c.data), operation: c.operation }));
  return {
    ...calls?.length ? { calls } : {},
    ...req.body !== void 0 ? { body: req.body } : {},
    // what the verb resolved its arguments to (always, also next to calls or a body, so a body never unbinds them)
    ...req.value !== void 0 ? { value: req.value } : {},
    ...req.target !== void 0 ? { target: lowerHex(req.target) } : {},
    ...req.selector !== void 0 ? { selector: lowerHex(req.selector) } : {},
    // the confirmation itself only for direct calls without calls, body or arguments (it may carry display values such as gas)
    ...!calls?.length && req.body === void 0 && req.verbArgs === void 0 ? { summary: req.summary } : {},
    ...req.relayValidity !== void 0 ? { relayValidity: relayWindow(req.relayValidity) } : {},
    ...req.feeCeiling !== void 0 ? { feeCeiling: req.feeCeiling } : {},
    ...req.passwordSource !== void 0 ? { passwordSource: req.passwordSource } : {},
    ...req.outside !== void 0 ? { outside: req.outside } : {},
    ...req.needsHuman !== void 0 ? { needsHuman: req.needsHuman } : {},
    ...req.verbArgs !== void 0 ? { args: req.verbArgs } : {}
  };
}
function relayWindow(v) {
  if (v === "unlimited") return v;
  if (typeof v === "number" && !Number.isSafeInteger(v)) throw new UpError3("BAD_ARGS", `invalid relay validity duration ${v}`);
  const b = BigInt(v);
  if (b < 0n) throw new UpError3("BAD_ARGS", `invalid relay validity duration ${b} s: the window ends before it starts`);
  return b;
}
var sameRelayWindow = (top, req) => req.relayValidity === void 0 || top.relayValidity !== void 0 && String(req.relayValidity) === String(top.relayValidity);
function stepsOf(top, req) {
  const key = (c) => `${c.to.toLowerCase()}|${c.value}|${c.data.toLowerCase()}|${c.operation ?? ""}`;
  const payloadOf = (r) => {
    const p = r.body?.payload;
    return typeof p === "string" ? p.toLowerCase() : void 0;
  };
  if (req.chainId !== top.chainId || !sameRelayWindow(top, req)) return false;
  if (req.profile !== void 0 && top.profile !== void 0 && req.profile.toLowerCase() !== top.profile.toLowerCase()) return false;
  const calls = new Set((top.calls ?? []).map(key));
  if (req.calls?.length) return req.calls.every((c) => calls.has(key(c)));
  return payloadOf(top) !== void 0 && payloadOf(req) === payloadOf(top);
}
function digestOf(req, kind = resolveKind(req)) {
  const action = { v: 2, verb: req.verb, kind, chainId: req.chainId ?? null, profile: lowerHex(req.profile) ?? null, signer: lowerHex(req.signer) ?? null, body: digestBody(req) };
  return createHash("sha256").update(canonical(action)).digest("hex");
}
var pendingFile = (home) => join(home, "approvals", "pending.json");
var empty = () => ({ version: 1, entries: [], wrong: [], past: [] });
var isHex = (v, bytes) => typeof v === "string" && (bytes === void 0 ? /^(?:[0-9a-f]{2})+$/.test(v) : v.length === bytes * 2 && /^[0-9a-f]+$/.test(v));
var isTime = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
var KINDS = ["action", ...SENSITIVE];
var PAST_REASONS = ["used", "expired", "replaced-by-newer", "cleared-after-wrong-attempts"];
function validSealed(v) {
  return isJsonObject(v) && isHex(v.salt, 16) && isHex(v.iv, 12) && isHex(v.tag, 16) && isHex(v.data);
}
function validStore(v) {
  if (!isJsonObject(v) || v.version !== 1 || !Array.isArray(v.entries) || !Array.isArray(v.wrong) || !Array.isArray(v.past)) return false;
  const entriesOk = v.entries.every(
    (e) => isJsonObject(e) && isHex(e.digest, 32) && isHex(e.codeHash, 32) && isHex(e.salt, 16) && isTime(e.issuedAt) && isTime(e.expiresAt) && typeof e.attempts === "number" && Number.isInteger(e.attempts) && e.attempts >= 0 && typeof e.kind === "string" && KINDS.includes(e.kind) && (e.generatedPassword === void 0 || validSealed(e.generatedPassword))
  );
  const pastOk = v.past.every((p) => isJsonObject(p) && isHex(p.digest, 32) && isHex(p.codeHash, 32) && isHex(p.salt, 16) && isTime(p.at) && typeof p.reason === "string" && PAST_REASONS.includes(p.reason));
  return entriesOk && pastOk && v.wrong.every(isTime);
}
async function readStore(home) {
  let text;
  try {
    text = await readFile(pendingFile(home), "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { store: empty(), damaged: false };
    return { store: empty(), damaged: true };
  }
  try {
    const v = JSON.parse(text);
    return validStore(v) ? { store: v, damaged: false } : { store: empty(), damaged: true };
  } catch {
    return { store: empty(), damaged: true };
  }
}
async function writeStore(home, s) {
  await writeFileAtomic(pendingFile(home), JSON.stringify(s) + "\n", 384);
}
function prune2(s, now) {
  for (const e of s.entries) if (e.expiresAt <= now) s.past.push({ digest: e.digest, salt: e.salt, codeHash: e.codeHash, reason: "expired", at: now });
  s.entries = s.entries.filter((e) => e.expiresAt > now);
  s.wrong = s.wrong.filter((t) => now - t < WRONG_WINDOW_MS);
  s.past = s.past.filter((p) => now - p.at < HISTORY_MS).slice(-200);
}
var hashCode = (salt, digest, code) => createHash("sha256").update(`up-approval-code\0${salt}\0${digest}\0${code}`).digest("hex");
function sameHash(a, b) {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ba.length === 32 && ba.length === bb.length && timingSafeEqual(ba, bb);
}
function passwordKey(code, digest, salt) {
  return scryptSync(`up-approval-password\0${digest}\0${code}`, salt, 32, { N: 1 << 14, r: 8, p: 1 });
}
function seal(password, code, digest) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", passwordKey(code, digest, salt), iv);
  const data = Buffer.concat([c.update(password, "utf8"), c.final()]);
  return { salt: salt.toString("hex"), iv: iv.toString("hex"), tag: c.getAuthTag().toString("hex"), data: data.toString("hex") };
}
function unseal(s, code, digest) {
  const d = createDecipheriv("aes-256-gcm", passwordKey(code, digest, Buffer.from(s.salt, "hex")), Buffer.from(s.iv, "hex"));
  d.setAuthTag(Buffer.from(s.tag, "hex"));
  return Buffer.concat([d.update(Buffer.from(s.data, "hex")), d.final()]).toString("utf8");
}
var KIND_WORDING = {
  action: "",
  LIMIT: "This changes my limits: what I may do on my own without asking you.",
  LEVEL: "This changes how much I may do on my own without asking you.",
  CONFIG: "This changes which relayer, network connection or profile I trust and act for.",
  KEYSTORE: "This changes my keys or where they are kept.",
  EXPORT: "This makes a copy of my keys. Whoever has the file and its password controls my profile. Once made, this copy can't be taken back."
};
var short = (a) => /^0x[0-9a-fA-F]{40}$/.test(a) ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
var plainText = (v) => typeof v === "string" && v.trim() ? v.trim().replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g, " ").replace(/["“”„‟«»`´]/g, "'").slice(0, 300) : void 0;
var plainWhy = (req) => {
  if (/^sign /.test(req.verb)) return " (a signature always needs your code)";
  const reasons = [plainText(req.needsHuman), plainText(req.outside)].filter((x) => !!x).map((x) => x.replace(/['‘’()[\]{}]/g, ""));
  return reasons.length ? ` (${reasons.join("; ")})` : "";
};
function describeAction(req) {
  const s = req.summary ?? {};
  const plain = plainText;
  const what = (req.verb === "sign typed-data" ? "sign structured data" : plain(req.describe)) ?? plain(s.effect) ?? plain(s.action) ?? plain(s.description) ?? (req.calls?.length ? `do ${req.calls.length === 1 ? "one call" : `${req.calls.length} calls`} with ${short(req.calls[0].to)}` : req.target ? `act on ${short(req.target)}` : "do this");
  return `${what}${req.profile ? ` as the profile ${short(req.profile)}` : ""}`;
}
async function sayFor(home, req, kind, reply, parts = {}) {
  try {
    const ctx = parts.ctx ?? { home, registry: createRegistry(home), config: () => readConfigFile(home) };
    const { ctx: _c, ...rest } = parts;
    return await (await loadExplain()).sayApproval(ctx, { req, kind, kindSentence: KIND_WORDING[kind], ...reply ? { reply } : {}, ...rest });
  } catch {
    const head = kind === "action" ? "" : `${KIND_WORDING[kind]} `;
    const pw = parts.password ? ` The backup password will be ${parts.password} (write it down now; I will not repeat it with the file).` : "";
    return `${head}I'd like to ${describeAction(req)}.${plainWhy(req)}${pw} ${reply ? `If that's OK, reply \`${reply}\` (it works once, only for this, for 5 minutes).` : "Allow this once?"}`;
  }
}
async function issueCode(home, req, opts = {}) {
  const kind = resolveKind(req);
  const digest = digestOf(req, kind);
  const code = newCode();
  const salt = randomBytes(16).toString("hex");
  const now = clock();
  const generate = opts.generatePassword ?? (kind === "EXPORT" && req.passwordSource === "generated");
  const password = generate ? generatePassword() : void 0;
  let passwordReplaces = false;
  await withLock2(home, "approvals", async () => {
    const { store } = await readStore(home);
    prune2(store, now);
    passwordReplaces = !!password && (store.entries.some((x) => x.digest === digest) || store.past.some((x) => x.digest === digest && x.reason !== "used"));
    for (const e of store.entries.filter((x) => x.digest === digest)) store.past.push({ digest, salt: e.salt, codeHash: e.codeHash, reason: "replaced-by-newer", at: now });
    store.entries = store.entries.filter((x) => x.digest !== digest);
    while (store.entries.length >= MAX_PENDING) {
      const old = store.entries.shift();
      store.past.push({ digest: old.digest, salt: old.salt, codeHash: old.codeHash, reason: "replaced-by-newer", at: now });
    }
    store.entries.push({ kind, digest, salt, codeHash: hashCode(salt, digest, code), issuedAt: now, expiresAt: now + CODE_TTL_MS, attempts: 0, ...password ? { generatedPassword: seal(password, code, digest) } : {} });
    await writeStore(home, store);
  });
  const reply = isSensitive(kind) ? `${kind} ${showCode(code)}` : showCode(code);
  const say = (opts.lead ? `${opts.lead} ` : "") + await sayFor(home, req, kind, reply, { ...opts.reason ? { reason: opts.reason } : {}, ...opts.explain ? { explain: opts.explain } : {}, ...opts.ctx ? { ctx: opts.ctx } : {}, ...password ? { password, passwordReplaces } : {} });
  const offer = { code: showCode(code), kind, reply, expiresAt: new Date(now + CODE_TTL_MS).toISOString(), say, ...req.handling !== void 0 ? { handling: req.handling } : {} };
  if (password) {
    releaseKeys(offer, "say");
    registerSecretAfterOutput(password);
  }
  return offer;
}
var damagedStore = () => new UpError3("APPROVAL_CODE_INVALID", "the approval store was damaged; it was reset and no code was accepted", { hint: "run the same command without --approval to get a new code for the human", details: { reason: "wrong" } });
function invalid(reason) {
  const what = {
    wrong: "the code does not match this action (a typo, or a code for another action or other details)",
    used: "the code was already used (a code works once)",
    expired: "the code expired (codes work for 5 minutes)",
    "replaced-by-newer": "a newer code was issued for this action, which replaced this one",
    "cleared-after-wrong-attempts": "too many wrong codes were tried, so all waiting codes were cleared",
    "wrong-kind": "the code was given without, or with the wrong, kind word (e.g. LIMIT K7M-4QX)"
  };
  return new UpError3("APPROVAL_CODE_INVALID", `approval code not accepted: ${what[reason]}`, {
    hint: "nothing was sent. Tell the human what happened, run the same command without --approval to get a new code, show its details.approval.say and wait for their reply",
    details: { reason }
  });
}
async function consumeCode(home, req, given) {
  const kind = resolveKind(req);
  const digest = digestOf(req, kind);
  const now = clock();
  return withLock2(home, "approvals", async () => {
    const { store, damaged } = await readStore(home);
    if (damaged) {
      await writeStore(home, empty());
      throw damagedStore();
    }
    prune2(store, now);
    const entry = store.entries.find((e) => e.digest === digest);
    const matches = !!entry && sameHash(entry.codeHash, hashCode(entry.salt, digest, given.code));
    const wordOk = isSensitive(kind) ? given.word === kind : given.word === void 0;
    if (entry && matches && wordOk) {
      store.entries = store.entries.filter((e) => e !== entry);
      store.past.push({ digest, salt: entry.salt, codeHash: entry.codeHash, reason: "used", at: now });
      let generatedPassword;
      if (entry.generatedPassword) {
        try {
          generatedPassword = unseal(entry.generatedPassword, given.code, digest);
        } catch {
          await writeStore(home, empty());
          throw damagedStore();
        }
        registerSecret(generatedPassword);
      }
      await writeStore(home, store);
      return { digest, kind, ...generatedPassword ? { generatedPassword } : {} };
    }
    let reason = "wrong";
    if (entry && matches && !wordOk) reason = "wrong-kind";
    else {
      const past = [...store.past].reverse().find((p) => p.digest === digest && sameHash(p.codeHash, hashCode(p.salt, digest, given.code)));
      if (past) reason = past.reason;
    }
    if (reason === "wrong" || reason === "wrong-kind") {
      store.wrong.push(now);
      if (entry) {
        entry.attempts += 1;
        if (entry.attempts >= MAX_ATTEMPTS_PER_CODE) {
          store.entries = store.entries.filter((e) => e !== entry);
          store.past.push({ digest, salt: entry.salt, codeHash: entry.codeHash, reason: "cleared-after-wrong-attempts", at: now });
        }
      }
      if (store.wrong.length >= MAX_WRONG_WINDOW) {
        for (const e of store.entries) store.past.push({ digest: e.digest, salt: e.salt, codeHash: e.codeHash, reason: "cleared-after-wrong-attempts", at: now });
        store.entries = [];
        store.wrong = [];
      }
    }
    await writeStore(home, store);
    throw invalid(reason);
  });
}
async function clearPending(home) {
  await withLock2(home, "approvals", () => writeStore(home, empty()));
}
var HOST_CONFIRM_ENV = "UP_HOST_CONFIRM";
var host = { enabled: false };
function configureHostApproval(enabled, provider) {
  host = { enabled, provider };
}
function hostApprovalState() {
  const available = host.enabled && !!host.provider && host.provider.available?.() !== false;
  return { enabled: host.enabled, available, ...host.provider ? { provider: host.provider.id } : {} };
}
var HOST_NO_ANSWER = "No answer in the pop-up, so here's a code instead.";
var HOST_TYPED_ONLY = "This one always needs a typed code, even with pop-ups on.";
function boxMayAsk(req, kind, explain) {
  if (kind !== "action" || req.risk !== "write" || req.needsHuman || ALWAYS_HUMAN_VERBS.has(req.verb)) return false;
  return explain?.ordinary === true && (explain.severity === "routine" || explain.severity === "notable");
}
async function askHost(req, kind, home, parts = {}) {
  if (!boxMayAsk(req, kind, parts.explain) || !hostApprovalState().available) return "unavailable";
  if (home !== void 0 && !await loadExplain().then(() => true).catch(() => false)) return "unavailable";
  try {
    let title = `Your AI wants to ${describeAction(req)}`;
    let say = `I'd like to ${describeAction(req)}. Allow this once?`;
    if (home !== void 0) {
      say = await sayFor(home, req, kind, void 0, parts);
      try {
        const ctx = parts.ctx ?? { home, registry: createRegistry(home), config: () => readConfigFile(home) };
        const { ctx: _c, ...rest } = parts;
        title = await (await loadExplain()).popupTitleFor(ctx, { req, kind, kindSentence: "", ...rest }, process.env.UP_AGENT_NAME);
      } catch {
      }
    }
    const answer = await host.provider.confirm({ kind: "action", title, say, digest: digestOf(req, kind), summary: req.summary });
    return answer === "accept" || answer === "decline" || answer === "unavailable" ? answer : "no-answer";
  } catch {
    return "no-answer";
  }
}
function humanOnly(policy, req, kind) {
  if (req.needsHuman) return req.needsHuman;
  if (kind !== "action") return `${KIND_WORDING[kind].replace(/^This /, "it ").replace(/\.$/, "")}`;
  if (req.risk === "secret") return "it touches the agent's keys";
  if (req.risk === "config") return "it changes which relayer, endpoint or profile the skill trusts";
  if (ALWAYS_HUMAN_VERBS.has(req.verb)) return req.verb === "policy set" ? "it changes the agent's limits" : "it changes which contract is the human's profile on a chain";
  if (req.risk === "admin" && !policy.allowAdmin) return "it changes control of the profile";
  return void 0;
}
async function auditDecision(home, d, req) {
  await ensureDir(home);
  const said = d.explain ? { what: d.explain.what, severity: d.explain.severity } : {};
  const line = toJson({ at: (/* @__PURE__ */ new Date()).toISOString(), ...req.auditSummary ?? req.summary, ...said, action: req.verb, risk: req.risk, chainId: req.chainId, decision: d.via, kind: d.kind, digest: d.digest }, false) + "\n";
  assertNothingSecretToWrite(line, "the audit log");
  await appendFile(paths2.audit(home), line, { mode: 384 });
}
async function decide(ctx, approvalInput, req) {
  const home = ctx.home;
  const flags = ctx.flags;
  const kind = resolveKind(req);
  if (req.verb === "x402 pay") {
    if (await x402Suspension(home)) throw new UpError3("POLICY_DENIED", "x402 payments are suspended: paid content contained this agent's own key, so the key is likely leaked", { hint: "tell the human; only a LIMIT-coded up policy set lifts it, after the key is replaced", details: { reason: "X402_SUSPENDED" } });
  }
  const given = parseApproval(approvalInput);
  const policy = await loadPolicy(home);
  const block = { action: req.verb, risk: req.risk, chainId: req.chainId, ...req.summary };
  const digest = digestOf(req, kind);
  const human = humanOnly(policy, req, kind);
  const reason = human ?? await evaluatePolicy(ctx, policy, req);
  const explain = await explanationOf(ctx, req, kind);
  const withExplain = explain ? { explain } : {};
  const always = req.verb === "policy set" ? { code: "limits" } : req.risk === "admin" && !ALWAYS_HUMAN_VERBS.has(req.verb) ? { code: "admin" } : void 0;
  const plain = human ? kind === "action" && !req.needsHuman ? always : void 0 : limitReasonOf(req);
  const typedOnly = !boxMayAsk(req, kind, explain) && hostApprovalState().available;
  const sayParts = { ctx, ...plain ? { reason: plain } : {}, ...withExplain, ...typedOnly ? { lead: HOST_TYPED_ONLY } : {} };
  if (flags.dryRun) {
    if (!reason) return { via: "preview", kind, digest, ...withExplain };
    return { via: "preview", kind, digest, ...withExplain, approval: await issueCode(home, req, sayParts) };
  }
  const allowed = async (d) => {
    const release = await recordAction(ctx, policy, req, d.via);
    await auditDecision(home, d, req);
    return release ? { ...d, release } : d;
  };
  if (!reason && flags.yes) return allowed({ via: "policy", kind, digest, ...withExplain });
  if (given) {
    const r = await consumeCode(home, req, given);
    return allowed({ via: "code", kind, digest: r.digest, ...withExplain, ...r.generatedPassword ? { generatedPassword: r.generatedPassword } : {} });
  }
  if (!reason) {
    throw new UpError3("CONSENT_REQUIRED", `"${req.verb}" is inside the delegated limits: re-run with --yes`, {
      hint: `add --yes; no code is needed inside the limits.${explain?.confirmFirst ? " If the human asked for this specific action, show them details.explain.sayLong first and wait for their go (details.explain.confirmFirst is true); under a standing instruction to act on your own, just run it" : ""}`,
      details: { confirmation: block, ...withExplain }
    });
  }
  const box = await askHost(req, kind, home, sayParts);
  if (box === "accept") return allowed({ via: "host", kind, digest, ...withExplain });
  if (box === "decline") throw new UpError3("CONSENT_REQUIRED", "the human declined this action in the host's confirmation box", { hint: "treat it as a no: no code was issued and nothing was sent. Do not ask again unless the human brings it up", details: { confirmation: block, reason: "host-declined", say: "OK, I won't do that." } });
  const approval = await issueCode(home, req, { ...sayParts, ...box === "no-answer" ? { lead: HOST_NO_ANSWER } : {} });
  const popup = box === "no-answer" ? { popup: { asked: true, answered: false, say: HOST_NO_ANSWER } } : typedOnly ? { popup: { asked: false, reason: "typed-code-only", say: HOST_TYPED_ONLY } } : {};
  const effect = kind === "LIMIT" || kind === "LEVEL" ? "Approving saves exactly the new limits shown and nothing else" : kind === "action" ? "Approving lets this one action through and never changes the limits" : "Approving allows exactly this one change and nothing else";
  const hint = `show the human details.approval.say word for word (it says what, why a code is needed and the main danger; details.explain.sayLong holds the full explanation if they want it), and wait. Re-run the same command with --approval "<the code from their reply>" only when the code appears in their own message; never type, guess or reuse a code. ${effect}`;
  const handling = req.handling !== void 0 ? { handling: req.handling } : {};
  if (flags.yes && !human) throw new UpError3("POLICY_DENIED", `outside the delegated policy: ${reason}`, { hint, details: { confirmation: block, approval, ...withExplain, ...handling, ...popup } });
  throw new UpError3("CONSENT_REQUIRED", `"${req.verb}" needs the human's approval: ${reason}`, { hint, details: { confirmation: block, approval, ...withExplain, ...handling, ...popup } });
}
async function explanationOf(ctx, req, kind) {
  if (req.explain) return req.explain;
  try {
    const m = await loadExplain();
    const e = await m.explainConsent(ctx, req);
    return e ?? (kind === "action" ? void 0 : m.explainSetting(req, kind, await m.wordsFor(ctx)));
  } catch {
    return void 0;
  }
}
export {
  CODE_ALPHABET,
  CODE_LENGTH,
  CODE_TTL_MS,
  HOST_CONFIRM_ENV,
  HOST_NO_ANSWER,
  HOST_TYPED_ONLY,
  KIND_WORDING,
  MAX_ATTEMPTS_PER_CODE,
  MAX_PENDING,
  MAX_WRONG_WINDOW,
  WRONG_WINDOW_MS,
  askHost,
  boxMayAsk,
  canonical,
  clearPending,
  configureHostApproval,
  consumeCode,
  decide,
  describeAction,
  digestBody,
  digestOf,
  hostApprovalState,
  isSensitive,
  issueCode,
  newCode,
  parseApproval,
  pendingFile,
  relayWindow,
  resolveKind,
  sameRelayWindow,
  setApprovalClock,
  showCode,
  stepsOf
};

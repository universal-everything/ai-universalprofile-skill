// "Explain before you act" (2.0.0 session D1): the lazy chunk lib/explain.mjs. Load it only through
// src/explain/load.ts (loadExplain), never with a static import.
//
// This file is the part that reads: names and token facts for the sentences, the state before a permission change,
// the simulation, the receipt after a send, the audit log for the activity summary. Everything it calls to judge an
// action (explain.ts, risk.ts, changes.ts, signature.ts, say.ts) is pure. Nothing here signs or sends.
import { appendFile, readFile } from "node:fs/promises";
import { decodeFunctionData, getAddress, type Address, type Hex } from "viem";
import type { ApprovalKind, ConsentRequest, VerbContext, VerbResult } from "../core/types.ts";
import { configKeys } from "../core/context.ts";
import { ensureDir, paths, readJson, writeJson } from "../core/home.ts";
import { toJson } from "../core/json.ts";
import { UpError } from "../core/errors.ts";
import { readProfileRecord } from "../core/profile-record.ts";
import { assertNothingSecretToWrite } from "../core/secret-guard.ts";
import { decodeCalldata } from "../exec/common.ts";
import { UP_ABI } from "../lsp/abis.ts";
import { DATA_KEYS, allowedCallsKey, allowedDataKeysKey, permissionsArrayIndexKey, permissionsKey } from "../lsp/constants.ts";
import { verifyManifest, type DeploymentManifest } from "../lsp/lsp23.ts";
import { getDataBatch } from "../lsp/profile.ts";
import { getCode, tryRead } from "../lsp/read.ts";
import { classifyDataKey } from "../lsp/schemas.ts";
import { resolveAsset } from "../tokens/assets.ts";
import { parseAbi } from "viem";
import type { PermissionName } from "../lsp/constants.ts";
import { PERMISSION_COPY } from "./copy.ts";
import { joinAnd } from "./format.ts";
import { buildActivity, parseSince, type AuditLine } from "./activity.ts";
import { tokensInLogs } from "./changes.ts";
import { KM_EXECUTE_SELECTOR, explainAction, isTokenCall, type ActionInput, type PlannedCall } from "./explain.ts";
import { REPAIR_PERMISSIONS, type Snapshot, type SnapshotController } from "./risk.ts";
import { approvalSay, failureSay, popupTitle, whatInWords, type LimitReason, type Words, whyInWords } from "./say.ts";
import { explainSignature, type SignatureInput } from "./signature.ts";
import { runSimulation, simulationPlan } from "./simulate.ts";
import { SEVERITY_EMOJI, type Explanation, type Lookup, type RawLog, type SignatureRequest, type TokenFacts } from "./types.ts";

export { explainAction } from "./explain.ts";
export { explainSignature, parseSiwe } from "./signature.ts";
export { assessPermissionsChange, buildChange } from "./risk.ts";
export { stateChangesFromLogs } from "./changes.ts";
export { describeDataKey } from "./keys.ts";
export { approvalSay, autonomySay, failureSay, levelSentence, limitChangesInWords, limitsInWords, whyInWords, LEVEL_WORDS } from "./say.ts";
export { runSimulation, simulationPlan } from "./simulate.ts";
export type { Explanation } from "./types.ts";
export type { LimitReason, Words } from "./say.ts";

// ---------------------------------------------------------------------------
// Names and units
// ---------------------------------------------------------------------------

/** Network names and coin symbols for the sentences (never a bare chain id where the registry knows the network). */
export async function wordsFor(ctx: Pick<VerbContext, "registry" | "config">, tokens: Record<string, TokenFacts> = {}): Promise<Words> {
  const cfg = await ctx.config().catch(() => undefined);
  // amounts without their own network are shown in the default network's coin (else the first network chosen)
  const main = cfg?.defaultChain ?? cfg?.chains?.[0];
  const info = (id: number | string) => {
    try {
      return ctx.registry.chain(id === "*" ? (main ?? "*") : id);
    } catch {
      return undefined;
    }
  };
  return { chain: (id) => info(id)?.name ?? `network ${id}`, symbol: (id) => info(id)?.nativeSymbol ?? "coins", ...(main !== undefined ? { defaultChain: main } : {}), tokens };
}

const tokenCache = (home: string, chainId: number) => paths.cache(home, `token-facts-${chainId}.json`);

/** What tokens say about themselves (symbol, decimals, standard), cached per network: these do not change. */
export async function tokenFacts(ctx: VerbContext, chainId: number, addresses: readonly string[]): Promise<Record<string, TokenFacts>> {
  const want = [...new Set(addresses.map((a) => a.toLowerCase()))];
  if (!want.length) return {};
  type Cached = TokenFacts & { notToken?: number };
  const cache = await readJson<Record<string, Cached>>(tokenCache(ctx.home, chainId), {}).catch(() => ({}) as Record<string, Cached>);
  const out: Record<string, TokenFacts> = {};
  let changed = false;
  await Promise.all(
    want.map(async (a) => {
      const known = cache[a];
      // "not a token" is remembered for a day, so a contract that is none is not asked again on every action
      if (known?.notToken !== undefined && Date.now() - known.notToken < 86_400_000) return;
      if (known && known.notToken === undefined) {
        out[a] = known;
        return;
      }
      try {
        const info = await resolveAsset(ctx, chainId, getAddress(a));
        out[a] = { ...(info.symbol ? { symbol: info.symbol } : {}), ...(info.name ? { name: info.name } : {}), ...(info.decimals !== undefined ? { decimals: info.decimals } : {}), standard: info.standard };
        cache[a] = out[a];
        changed = true;
      } catch (e) {
        // not a token (remembered), or the network did not answer (asked again next time): amounts are then said in
        // base units, never guessed
        if (e instanceof UpError && e.code === "BAD_ARGS") {
          cache[a] = { notToken: Date.now() };
          changed = true;
        }
      }
    }),
  );
  if (changed) await writeJson(tokenCache(ctx.home, chainId), cache).catch(() => {});
  return out;
}

/** Token facts for the tokens a policy has budgets for, from the cache only (no network: limits are shown offline too). */
export async function cachedTokenFacts(ctx: Pick<VerbContext, "home" | "config">, policy: { tokenBudgets: Record<string, unknown> }): Promise<Record<string, TokenFacts>> {
  const out: Record<string, TokenFacts> = {};
  const cfg = await ctx.config().catch(() => undefined);
  for (const key of Object.keys(policy.tokenBudgets ?? {})) {
    const [chain, token] = key.split(":");
    const chainId = chain === "*" ? cfg?.defaultChain : Number(chain);
    if (chainId === undefined || !/^0x[0-9a-fA-F]{40}$/.test(token ?? "")) continue;
    const cache = await readJson<Record<string, TokenFacts & { notToken?: number }>>(tokenCache(ctx.home, chainId), {}).catch(() => ({}) as Record<string, TokenFacts & { notToken?: number }>);
    const hit = cache[token.toLowerCase()];
    if (hit && hit.notToken === undefined) out[token.toLowerCase()] = hit;
  }
  return out;
}

/** Permission names as a human reads them ("Call, Sign and Profile data"), from the risk model's names. */
export function permissionWords(names: readonly string[], cur = "coins"): string {
  const known = names.filter((n): n is PermissionName => n in PERMISSION_COPY).map((n) => PERMISSION_COPY[n].name.replace("{cur}", cur));
  return joinAnd(known.length ? known : [...names]);
}

/** The token contracts a call names by calling a token function on them (also inside one execute of the profile). */
function tokenTargets(c: PlannedCall, profile: Address | undefined, depth = 0): Address[] {
  if (isTokenCall(c.data)) return [c.to];
  if (depth > 2 || !profile || c.to.toLowerCase() !== profile.toLowerCase()) return [];
  try {
    const d = decodeFunctionData({ abi: UP_ABI, data: c.data });
    const a = (d.args ?? []) as unknown as any[];
    if (d.functionName === "execute") return tokenTargets({ to: getAddress(a[1]), value: 0n, data: a[3] }, profile, depth + 1);
    if (d.functionName === "executeBatch") return (a[1] as string[]).flatMap((to, i) => tokenTargets({ to: getAddress(to), value: 0n, data: a[3][i] }, profile, depth + 1));
  } catch {}
  return [];
}

/** Whose profile it is, from the records this state folder wrote: deployed here ("my") or joined ("your"). */
export async function profileWord(ctx: Pick<VerbContext, "home">, profile: Address | undefined): Promise<"my" | "your" | "the"> {
  if (!profile) return "the";
  try {
    const r = await readProfileRecord(ctx.home, profile);
    if (r.deployment) return "my";
    if (r.joined) return "your";
  } catch {}
  return "the";
}

export async function lookupFor(ctx: Pick<VerbContext, "registry" | "config">, chainId: number, profile: Address | undefined, signer: Address | undefined, tokens: Record<string, TokenFacts> = {}): Promise<Lookup> {
  const names: Record<string, string> = {};
  const cfg = await ctx.config().catch(() => undefined);
  for (const [name, a] of Object.entries(cfg?.aliases ?? {})) names[String(a).toLowerCase()] = name;
  for (const k of cfg ? configKeys(cfg) : []) names[k.address.toLowerCase()] ??= "one of my keys";
  if (cfg?.defaultProfile && (!profile || cfg.defaultProfile.toLowerCase() !== profile.toLowerCase())) names[cfg.defaultProfile.toLowerCase()] ??= "my default profile";
  try {
    for (const [name, v] of Object.entries(ctx.registry.contracts() as Record<string, any>)) {
      const a = typeof v === "string" ? v : typeof v?.address === "string" ? v.address : undefined;
      if (a && /^0x[0-9a-fA-F]{40}$/.test(a)) names[a.toLowerCase()] ??= name.replace(/([a-z])([A-Z])/g, "$1 $2");
    }
  } catch {}
  for (const [a, t] of Object.entries(tokens)) if (t.symbol) names[a] ??= `${t.symbol} token`;
  let chainName = `network ${chainId}`;
  let nativeSymbol = "coins";
  try {
    const c = ctx.registry.chain(chainId);
    chainName = c.name;
    nativeSymbol = c.nativeSymbol;
  } catch {}
  return { chainId, chainName, nativeSymbol, ...(profile ? { profile } : {}), ...(signer ? { signer } : {}), names, tokens };
}

/** The known-function registry: the bundled selector table (assets/abis/selectors.json), through exec/common.ts. */
export const functionName = (selector: string): string | undefined => {
  const d = decodeCalldata(selector as Hex);
  return d.source === "bundled-selector" || d.source === "abi" ? d.function : knownName(selector);
};
function knownName(selector: string): string | undefined {
  // decodeCalldata needs full calldata to name a function with arguments; the table itself is keyed by selector
  try {
    const d = decodeCalldata((selector + "00".repeat(32 * 8)) as Hex);
    return d.source === "bundled-selector" ? d.function : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// The state before a permission change (mobile §4: a fresh read; any failure → unavailable, fail closed)
// ---------------------------------------------------------------------------

const ERC165 = parseAbi(["function supportsInterface(bytes4) view returns (bool)", "function target() view returns (address)"]);
const LSP11_INTERFACE = "0x23a45ef0";
const MAX_LIST = 512;

export async function readSnapshot(ctx: VerbContext, chainId: number, profile: Address, touched: Address[], otherKeys: Hex[]): Promise<Snapshot> {
  try {
    const head = [DATA_KEYS["AddressPermissions[]"], DATA_KEYS.LSP1UniversalReceiverDelegate, ...otherKeys];
    const first = await getDataBatch(ctx, chainId, profile, head);
    const length = first[0] && first[0] !== "0x" ? Number(BigInt(first[0])) : 0;
    if (!Number.isSafeInteger(length) || length > MAX_LIST) return { state: "unavailable", list: [], controllers: {}, data: {} };
    const elements = length ? await getDataBatch(ctx, chainId, profile, Array.from({ length }, (_x, i) => permissionsArrayIndexKey(i))) : [];
    const list = elements.filter((v) => /^0x[0-9a-fA-F]{40}$/.test(v)).map((v) => getAddress(v));
    const all = [...new Set([...list, ...touched].map((a) => a.toLowerCase()))];
    const values = all.length ? await getDataBatch(ctx, chainId, profile, all.flatMap((a) => [permissionsKey(a), allowedCallsKey(a), allowedDataKeysKey(a)])) : [];
    const controllers: Record<string, SnapshotController> = {};
    all.forEach((a, i) => (controllers[a] = { permissions: values[i * 3] ?? "0x", allowedCalls: values[i * 3 + 1] ?? "0x", allowedData: values[i * 3 + 2] ?? "0x" }));
    // what each admin is: a key (no code), an LSP11 recovery contract, or another contract (named, not counted).
    // Also for every controller the action touches: one that only gets its admin rights now must not count as a key
    // when it is a contract.
    const touchedSet = new Set(touched.map((a) => a.toLowerCase()));
    await Promise.all(
      all.map(async (a) => {
        const p = controllers[a].permissions;
        if (!touchedSet.has(a) && (p.length !== 66 || (BigInt(p) & REPAIR_PERMISSIONS) === 0n)) return;
        const code = await getCode(ctx, chainId, getAddress(a));
        if (!code || code === "0x") controllers[a].kind = "key";
        else controllers[a].kind = (await tryRead<boolean>(ctx, chainId, getAddress(a), ERC165, "supportsInterface", [LSP11_INTERFACE])) === true ? "recovery" : "contract";
      }),
    );
    const data: Record<string, Hex> = {};
    otherKeys.forEach((k, i) => (data[k.toLowerCase()] = first[2 + i] ?? "0x"));
    data[DATA_KEYS.LSP1UniversalReceiverDelegate.toLowerCase()] = first[1] ?? "0x";
    const urd = first[1] && /^0x[0-9a-fA-F]{40}$/.test(first[1]) ? getAddress(first[1]) : undefined;
    return { state: "fresh", list, controllers, data, ...(urd ? { universalReceiver: urd } : {}) };
  } catch {
    return { state: "unavailable", list: [], controllers: {}, data: {} };
  }
}

/** The admin keys (permissions, lists, receiver, extensions) an action writes on the profile, from its calls and from the simulation. */
function adminWrites(profile: Address, calls: PlannedCall[], logs: readonly RawLog[]): { controllers: Address[]; other: Hex[] } {
  const keys = new Set<string>();
  const visit = (data: Hex, depth: number) => {
    try {
      const d = decodeFunctionData({ abi: UP_ABI, data });
      const a = (d.args ?? []) as unknown as any[];
      if (d.functionName === "setData") keys.add(String(a[0]).toLowerCase());
      else if (d.functionName === "setDataBatch") for (const k of a[0] as string[]) keys.add(k.toLowerCase());
      else if (d.functionName === "execute" && depth < 3 && String(a[1]).toLowerCase() === profile.toLowerCase()) visit(a[3], depth + 1);
      else if (d.functionName === "executeBatch" && depth < 3) (a[1] as string[]).forEach((to, i) => to.toLowerCase() === profile.toLowerCase() && visit(a[3][i], depth + 1));
    } catch {}
  };
  for (const c of calls) if (c.to.toLowerCase() === profile.toLowerCase()) visit(c.data, 0);
  const DATA_CHANGED = "0xece574603820d07bc9b91f2a932baadf4628aabcb8afba49776529c14a6104b2";
  for (const l of logs) if (l.address.toLowerCase() === profile.toLowerCase() && l.topics[0]?.toLowerCase() === DATA_CHANGED && l.topics[1]) keys.add(l.topics[1].toLowerCase());
  const controllers = new Set<string>();
  const other: Hex[] = [];
  for (const k of keys) {
    const c = classifyDataKey(k as Hex);
    if (!c.admin) continue;
    if (c.class === "controller-permissions" || c.class === "allowed-calls" || c.class === "allowed-data-keys") controllers.add(`0x${k.slice(26)}`);
    else if (c.class === "urd" || c.class === "extension") other.push(k as Hex);
  }
  return { controllers: [...controllers].map((a) => getAddress(a)), other };
}

// ---------------------------------------------------------------------------
// Explaining a consent request (called by approval.ts decide for every write and admin action)
// ---------------------------------------------------------------------------

/** What an explanation was made from, so the same action can be told again as done (with the receipt's logs). */
const inputs = new WeakMap<Explanation, { action?: ActionInput; signature?: SignatureInput }>();

/**
 * The explanation of an action about to be decided: decode, simulate (read-only), read the state before a permission
 * change, explain. Never throws and never blocks an action: undefined when there is nothing to explain or it failed.
 */
export async function explainConsent(ctx: VerbContext, req: ConsentRequest): Promise<Explanation | undefined> {
  if (req.explain) return req.explain as Explanation;
  if (req.chainId === undefined || (req.risk !== "write" && req.risk !== "admin")) return undefined;
  const rawPayload = (req.body as { payload?: unknown } | undefined)?.payload;
  const calls: PlannedCall[] = (req.calls ?? []).map((c) => ({ to: getAddress(c.to), value: c.value, data: c.data, ...(c.operation !== undefined ? { operation: c.operation } : {}) }));
  // a request can carry calls AND a profile payload (account 4337 enable --deposit, disable --withdraw): both are read
  const payload = typeof rawPayload === "string" && /^0x([0-9a-fA-F]{2}){4,}$/.test(rawPayload) ? (rawPayload as Hex) : undefined;
  if (!calls.length && !payload) return undefined;
  try {
    const chainId = req.chainId;
    const profile = req.profile ? getAddress(req.profile) : undefined;
    const s = req.summary ?? {};
    const signer = req.signer ?? (typeof s.signer === "string" && /^0x[0-9a-fA-F]{40}$/.test(s.signer) ? getAddress(s.signer) : undefined);
    const plan = simulationPlan(req);
    // the execution transports run their own eth_call before they ask (summary.path): the fallback does not repeat it
    const simulation = plan ? await runSimulation(ctx, chainId, plan, typeof s.path === "string") : undefined;
    const all: PlannedCall[] = [...calls, ...(payload && profile ? [{ to: profile, value: 0n, data: payload, operation: 0 } as PlannedCall] : [])];
    // token facts only where a token is involved: the target of a token function, or a contract the simulation saw move tokens
    const targets = all.flatMap((c) => tokenTargets(c, profile));
    const tokens = await tokenFacts(ctx, chainId, [...targets, ...(simulation ? tokensInLogs(simulation.logs) : [])]);
    const lookup = await lookupFor(ctx, chainId, profile, signer, tokens);
    let snapshot: Snapshot | undefined;
    const facts: ActionInput["facts"] = {};
    if (profile) {
      const w = adminWrites(profile, all, simulation?.logs ?? []);
      if (w.controllers.length || w.other.length) snapshot = await readSnapshot(ctx, chainId, profile, w.controllers, w.other);
      // a new owner whose target() is this profile is a Key Manager for it (a Key Manager upgrade)
      for (const c of all) {
        if (c.to.toLowerCase() !== profile.toLowerCase() || !c.data.startsWith("0xf2fde38b")) continue;
        const newOwner = getAddress(`0x${c.data.slice(34, 74)}`);
        const target = await tryRead<Address>(ctx, chainId, newOwner, ERC165, "target").catch(() => undefined);
        facts.newOwnerIsKeyManager = !!target && target.toLowerCase() === profile.toLowerCase();
      }
      // A call through another contract's execute(bytes) is read as a call on the profile only when the PROFILE
      // names that contract: as its owner() (its Key Manager), or as its pendingOwner() (the Key Manager that may
      // accept ownership, and nothing else). What the called contract says about itself is never enough: anyone can
      // deploy a contract whose target() is this profile. Its target() is only asked on top, so an owner that is
      // no Key Manager is not read as one.
      const through = all.filter((c) => c.to.toLowerCase() !== profile.toLowerCase() && c.data.slice(0, 10).toLowerCase() === KM_EXECUTE_SELECTOR);
      if (through.length) {
        const [owner, pending] = await Promise.all((["owner", "pendingOwner"] as const).map((fn) => tryRead<Address>(ctx, chainId, profile, UP_ABI, fn).catch(() => undefined)));
        const same = (a: string | undefined, b: string) => !!a && a.toLowerCase() === b.toLowerCase();
        for (const c of through) {
          const named = same(owner, c.to) ? "owner" : same(pending, c.to) ? "pending" : undefined;
          if (!named || !same(await tryRead<Address>(ctx, chainId, c.to, ERC165, "target").catch(() => undefined), profile)) continue;
          if (named === "owner") (facts.keyManagers ??= []).push(c.to);
          else facts.pendingKeyManager = c.to;
        }
      }
    }
    const input: ActionInput = { verb: req.verb, lookup, profileWord: await profileWord(ctx, profile), calls, ...(payload ? { payload } : {}), ...(snapshot ? { snapshot } : {}), ...(simulation ? { simulation } : {}), functionName, facts };
    const e = explainAction(input);
    inputs.set(e, { action: input });
    return e;
  } catch (e) {
    // the preview failed for a reason nobody foresaw: the explanation is then what the calls themselves say, with a
    // note that nothing was previewed (never silently nothing)
    ctx.log(`preview skipped: ${(e as Error)?.message ?? e}`);
    return readOffline(ctx, req, true);
  }
}

/**
 * What a request's calls say they do, without the network: no simulation, no token facts (amounts in base units).
 * `previewFailed`: it stands in for an explanation whose preview failed, and says so.
 */
async function readOffline(ctx: Pick<VerbContext, "registry" | "config" | "home">, req: ConsentRequest, previewFailed = false): Promise<Explanation | undefined> {
  if (req.chainId === undefined) return undefined;
  const rawPayload = (req.body as { payload?: unknown } | undefined)?.payload;
  const calls: PlannedCall[] = (req.calls ?? []).map((c) => ({ to: getAddress(c.to), value: c.value, data: c.data, ...(c.operation !== undefined ? { operation: c.operation } : {}) }));
  const payload = typeof rawPayload === "string" && /^0x([0-9a-fA-F]{2}){4,}$/.test(rawPayload) ? (rawPayload as Hex) : undefined;
  if (!calls.length && !payload) return undefined;
  try {
    const profile = req.profile ? getAddress(req.profile) : undefined;
    const lookup = await lookupFor(ctx, req.chainId, profile, req.signer, await cachedFacts(ctx.home, req.chainId, calls.map((c) => c.to)));
    const simulation = previewFailed ? { simulation: { report: { method: "none" as const, exact: true, incomplete: "The effects of this action could not be previewed.", caveats: ["I can only tell you what the call says, not what it really does."] }, logs: [] } } : {};
    const input: ActionInput = { verb: req.verb, lookup, profileWord: await profileWord(ctx, profile), calls, ...(payload ? { payload } : {}), ...simulation, functionName };
    const e = explainAction(input);
    inputs.set(e, { action: input }); // so the result can tell the same action as done
    return e;
  } catch {
    return undefined;
  }
}

async function cachedFacts(home: string, chainId: number, addresses: readonly string[]): Promise<Record<string, TokenFacts>> {
  const cache = await readJson<Record<string, TokenFacts & { notToken?: number }>>(tokenCache(home, chainId), {}).catch(() => ({}) as Record<string, TokenFacts & { notToken?: number }>);
  return Object.fromEntries(addresses.map((a) => a.toLowerCase()).filter((a) => cache[a] && cache[a].notToken === undefined).map((a) => [a, cache[a]]));
}

/** The explanation of a signature request (sign message, sign typed-data, x402 pay), for the signing verbs. */
export async function explainSigning(ctx: VerbContext, o: { chainId?: number; profile?: Address; signer?: Address; as?: "profile" | "controller"; request: SignatureRequest; payFor?: string }): Promise<Explanation | undefined> {
  try {
    const chainId = o.chainId ?? ctx.chainId();
    const domain = o.request.type === "typed-data" ? o.request.domain : undefined;
    const m = o.request.type === "typed-data" ? o.request.message : undefined;
    const candidates = [domain?.verifyingContract, (m?.details as any)?.token, (m?.permitted as any)?.token, ...((Array.isArray(m?.details) ? (m!.details as any[]) : []).map((d) => d?.token)), ...((Array.isArray(m?.permitted) ? (m!.permitted as any[]) : []).map((d) => d?.token))].filter((x): x is string => typeof x === "string" && /^0x[0-9a-fA-F]{40}$/.test(x));
    const tokens = o.request.type === "typed-data" ? await tokenFacts(ctx, Number(domain?.chainId ?? chainId), candidates) : {};
    const lookup = await lookupFor(ctx, chainId, o.profile, o.signer, tokens);
    const input: SignatureInput = { request: o.request, lookup, signerLabel: o.as === "controller" ? "my key" : "my profile", ...(o.payFor ? { payFor: o.payFor } : {}) };
    const e = explainSignature(input);
    inputs.set(e, { signature: input });
    return e;
  } catch (e) {
    ctx.log(`explanation skipped: ${(e as Error)?.message ?? e}`);
    return undefined;
  }
}

/** A settings, key or backup change has no simulation: its explanation is the sentence of what changes. */
export function explainSetting(req: ConsentRequest, kind: ApprovalKind, words: Words): Explanation | undefined {
  const own = whatInWords(req, words);
  if (!own) return undefined;
  const chain = req.chainId !== undefined ? words.chain(req.chainId) : undefined;
  const sayShort = `I'd like to ${own.what}.${own.note ? ` ${own.note}` : ""}`;
  const noUndo = kind === "EXPORT";
  return {
    severity: "caution", emoji: SEVERITY_EMOJI.caution, headline: `${own.what[0].toUpperCase()}${own.what.slice(1)}`, what: own.what, effects: own.note ? [own.note] : [], dangers: [],
    reversible: noUndo ? "no" : "yes", reversibleNote: noUndo ? "A copy that exists can't be taken back." : "It can be changed back later, with your code again.",
    sayShort, sayLong: sayShort, confirmFirst: true, confirmReason: `it changes a setting${chain ? ` on ${chain}` : ""} and always needs your code`,
    simulation: { method: "none", exact: true, caveats: [] }, stateChanges: [], done: false,
  };
}

/** The approval sentence (approval.ts sayFor): the plain reason of the limit, the explanation's phrase and dangers. */
export async function sayApproval(
  ctx: Pick<VerbContext, "registry" | "config" | "home"> & Partial<Pick<VerbContext, "rpc">>,
  o: { req: ConsentRequest; kind: ApprovalKind; kindSentence: string; reply?: string; reason?: LimitReason; explain?: Explanation; password?: string; passwordReplaces?: boolean },
): Promise<string> {
  const tokens = o.reason?.token && o.req.chainId !== undefined && ctx.rpc ? await tokenFacts(ctx as VerbContext, o.req.chainId, [o.reason.token]).catch(() => ({})) : {};
  const words = await wordsFor(ctx, tokens);
  // without an explanation from the decision (a code issued directly): what the calls themselves say, read offline
  const explain = o.explain ?? (await readOffline(ctx, o.req)) ?? (o.kind === "action" ? undefined : explainSetting(o.req, o.kind, words));
  return approvalSay({ req: o.req, kind: o.kind, kindSentence: o.kindSentence, ...(o.reply ? { reply: o.reply } : {}), words, ...(o.reason ? { why: whyInWords(o.reason, words) } : {}), ...(explain ? { explain } : {}), ...(o.password ? { password: o.password, passwordReplaces: o.passwordReplaces === true } : {}) });
}

/** The first line of the host's own box for a request (plan WP3): "<name> wants to <what>", from the same parts as the sentence. */
export async function popupTitleFor(
  ctx: Pick<VerbContext, "registry" | "config" | "home"> & Partial<Pick<VerbContext, "rpc">>,
  o: { req: ConsentRequest; kind: ApprovalKind; kindSentence: string; explain?: Explanation },
  name?: string,
): Promise<string> {
  const words = await wordsFor(ctx, {});
  const explain = o.explain ?? (await readOffline(ctx, o.req));
  return popupTitle({ req: o.req, kind: o.kind, kindSentence: "", words, ...(explain ? { explain } : {}) }, name);
}

// ---------------------------------------------------------------------------
// After the verb ran: data.explain (the output layer calls these)
// ---------------------------------------------------------------------------

export interface Explained {
  /** Every decision of this run that carries an explanation, in order (the first is the action itself). */
  decisions: { explain: Explanation; verb: string; digest: string; chainId?: number; via: string }[];
  /** Receipts of what was sent in this run. */
  receipts: { chainId: number; receipt: { logs?: readonly RawLog[]; transactionHash?: string; status?: unknown } }[];
}

async function audit(home: string, line: Record<string, unknown>): Promise<void> {
  try {
    await ensureDir(home);
    const text = toJson({ at: new Date().toISOString(), ...line }, false) + "\n";
    assertNothingSecretToWrite(text, "the audit log");
    await appendFile(paths.audit(home), text, { mode: 0o600 });
  } catch {}
}

/**
 * Adds `data.explain` to a result. A preview (--dry-run) carries the explanation of what would happen; a finished
 * action carries what happened, from the receipt's logs decoded the same way, and its result is noted in the audit
 * log (so the activity summary can tell done from started).
 */
export async function finishResult(ctx: VerbContext, r: VerbResult, x: Explained): Promise<VerbResult> {
  const d = x.decisions[0];
  if (!d) return r;
  let e = d.explain;
  const preview = d.via === "preview";
  if (!preview) {
    const made = inputs.get(e);
    const logs = x.receipts.flatMap((p) => [...(p.receipt.logs ?? [])]);
    const hash = x.receipts.map((p) => p.receipt.transactionHash).find((h) => typeof h === "string");
    if (made?.action) {
      const report = x.receipts.length ? { method: "receipt" as const, exact: true, caveats: [] } : { ...e.simulation, caveats: [] };
      e = explainAction({ ...made.action, done: true, simulation: { report, logs: x.receipts.length ? logs : [] } });
    } else if (made?.signature) e = explainSignature({ ...made.signature, done: true });
    else e = { ...e, done: true, confirmFirst: false, sayShort: e.sayShort.replace(/^I'd like to /, "Done: I was allowed to ") };
    await audit(ctx.home, { action: d.verb, event: "done", digest: d.digest, ...(d.chainId !== undefined ? { chainId: d.chainId } : {}), ...(hash ? { txHash: hash } : {}) });
  }
  const data: Record<string, unknown> = r.data && typeof r.data === "object" && !Array.isArray(r.data) ? { ...(r.data as Record<string, unknown>) } : { result: r.data };
  if (data.explain === undefined) data.explain = e;
  const say = preview ? e.sayLong : e.sayShort;
  return { ...r, data, text: r.text ? `${r.text}\n\n${say}` : r.text };
}

/** A failure after an action was allowed is noted in the audit log; a failure with a plain sentence gets details.say. */
export async function finishError(ctx: VerbContext, err: UpError, x: Explained | undefined): Promise<UpError> {
  const d = x?.decisions.find((y) => y.via !== "preview");
  if (d) await audit(ctx.home, { action: d.verb, event: "failed", digest: d.digest, ...(d.chainId !== undefined ? { chainId: d.chainId } : {}), code: err.code });
  const details = err.details && typeof err.details === "object" && !Array.isArray(err.details) ? (err.details as Record<string, unknown>) : undefined;
  if (details?.say !== undefined) return err;
  const say = failureSay(err.code, details, await wordsFor(ctx));
  if (!say) return err;
  return new UpError(err.code, err.message, { hint: err.hint, details: { ...(details ?? (err.details !== undefined ? { details: err.details } : {})), say }, cause: err.cause });
}

// ---------------------------------------------------------------------------
// up activity
// ---------------------------------------------------------------------------

const MAX_ACTIVITY_ITEMS = 1000;
const MAX_ACTIVITY_EVENTS = 100;

export async function runActivity(ctx: VerbContext, a: Record<string, any>): Promise<VerbResult> {
  let period;
  try {
    period = parseSince(a.day ?? a.since);
  } catch (e) {
    throw new UpError("BAD_ARGS", (e as Error).message);
  }
  let text = "";
  try {
    text = await readFile(paths.audit(ctx.home), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new UpError("INTERNAL", `cannot read the audit log (${(e as NodeJS.ErrnoException).code ?? "error"})`);
  }
  const lines: AuditLine[] = [];
  let unreadable = 0;
  for (const l of text.split("\n")) {
    if (!l.trim()) continue;
    try {
      const v = JSON.parse(l);
      if (v && typeof v === "object") lines.push(v as AuditLine);
    } catch {
      unreadable++;
    }
  }
  const report = buildActivity(lines, period, await wordsFor(ctx));
  // the answer stays a size an agent can read: at most 1000 items (200 unless asked) and the 100 latest notes
  const limit = Math.min(Number.isSafeInteger(a.limit) && a.limit > 0 ? (a.limit as number) : 200, MAX_ACTIVITY_ITEMS);
  const warnings = [
    ...(unreadable ? [`${unreadable} line(s) of the audit log could not be read and are left out`] : []),
    ...(report.items.length > limit ? [`${report.items.length - limit} earlier item(s) are left out of the list (the counts and totals include them); ask for a shorter period to see them`] : []),
    ...(report.events.length > MAX_ACTIVITY_EVENTS ? [`${report.events.length - MAX_ACTIVITY_EVENTS} earlier note(s) are left out`] : []),
  ];
  return { data: { ...report, items: report.items.slice(-limit), events: report.events.slice(-MAX_ACTIVITY_EVENTS) }, text: report.say, ...(warnings.length ? { warnings } : {}) };
}

// ---------------------------------------------------------------------------
// The agent's own freshly deployed profile (default profile without a CONFIG code)
// ---------------------------------------------------------------------------

/**
 * True when `address` is a profile this state folder deployed itself, on the network in use, and it is there:
 *  - its record holds the deployment manifest that `account deploy` saved, for this address, and the manifest is
 *    consistent (lsp23.ts verifyManifest: the addresses follow from its own deployment call);
 *  - the manifest's first controller is the key this folder signs with now (not a replaced one);
 *  - on the network in use (the --chain of the call, else the default network) the record holds a finished
 *    deployment with a real transaction hash, sent by a key of this folder;
 *  - on that network the profile exists and its owner is the manifest's Key Manager (read now).
 * The proof is local state written at deploy time plus one read of the network; nothing the agent passes in can
 * make it true. Any doubt (no network, no record, a damaged file) is "no": the CONFIG code is asked.
 */
export async function ownDeployedProfile(ctx: VerbContext, address: Address): Promise<boolean> {
  try {
    const record = await readProfileRecord(ctx.home, address);
    const m = record.deployment as (DeploymentManifest & { controller?: string }) | undefined;
    if (!m || typeof m.profile !== "string" || m.profile.toLowerCase() !== address.toLowerCase() || typeof m.controller !== "string" || typeof m.keyManager !== "string") return false;
    if (!verifyManifest(m).ok) return false;
    const cfg = await ctx.config();
    const all = configKeys(cfg);
    const keys = new Set(all.map((k) => k.address.toLowerCase()));
    // the key in use, and the keys this folder holds for single networks; a key that was replaced proves nothing
    const current = new Set([cfg.controller?.address, ...Object.values(cfg.chainControllers ?? {}).map((k) => (k as { address?: string } | undefined)?.address)].filter((a): a is string => typeof a === "string").map((a) => a.toLowerCase()));
    if (!current.has(m.controller.toLowerCase())) return false;
    let chainId: number;
    try {
      chainId = ctx.chainId();
    } catch {
      return false;
    }
    const d = (m.deployments ?? {})[String(chainId)] as { status?: string; deployer?: string; txHash?: string } | undefined;
    if (!d || d.status !== "deployed" || typeof d.txHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(d.txHash) || typeof d.deployer !== "string" || !keys.has(d.deployer.toLowerCase())) return false;
    const owner = await tryRead<Address>(ctx, chainId, getAddress(address), UP_ABI, "owner");
    return typeof owner === "string" && owner.toLowerCase() === m.keyManager.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * `config set default-profile` without a CONFIG code (owner decision 2026-12-19): only for the agent's own, freshly
 * deployed profile (ownDeployedProfile), and only when it does not replace a default that is already set: a default
 * the human chose (or approved) is never changed without their code. Returns undefined ("ask for the code"), or the
 * function the verb calls once the setting is saved: it writes the audit line a coded change would have left.
 */
export async function ownDefaultProfile(ctx: VerbContext, address: Address, previous: string | undefined): Promise<(() => Promise<void>) | undefined> {
  if (previous && previous.toLowerCase() !== address.toLowerCase()) return undefined;
  if (!(await ownDeployedProfile(ctx, address))) return undefined;
  return () => audit(ctx.home, { key: "default-profile", value: address, what: `make ${address.slice(0, 6)}…${address.slice(-4)}, the profile I created myself, the profile I act for by default`, severity: "notable", action: "config set", risk: "config", decision: "policy", kind: "CONFIG", ownProfile: true, local: true });
}

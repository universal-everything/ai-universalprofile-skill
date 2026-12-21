// The LSP6 risk model of the Universal Profile mobile app, ported as one pure function ("Risk model and copy" v3:
// §8 is authoritative; rules R1–R24, warnings W…). From the writes of an action and the state read before it:
// which controllers change and how, what level that is, which warnings apply, and whether it locks the profile.
//
// What it reuses from the skill: the permission bits and names (lsp/constants.ts), the AllowedCalls and
// AllowedERC725YDataKeys codecs (lsp/allowed.ts: strict, as the Key Manager checks them) and the key routing
// (lsp/schemas.ts classifyDataKey). The existing lock guard of `controller edit/remove` (lsp/controllers.ts
// wouldLockProfile → the human's code) stays as it is; this is its extension to every write set, with the app's
// rule (R23: no key or recovery contract with ADDCONTROLLER or EDITPERMISSIONS is left).
import { getAddress, toFunctionSelector, type Address, type Hex } from "viem";
import { CALLTYPE, DATA_KEYS, INTERFACE_IDS, PERMISSIONS, PERMISSION_NAMES, WILDCARD_BYTES4, KNOWN_EXTENSION_SELECTORS, type PermissionName } from "../lsp/constants.ts";
import { decodeAllowedCalls, decodeAllowedDataKeys, isWildcardAddress, type AllowedCall } from "../lsp/allowed.ts";
import { classifyDataKey } from "../lsp/schemas.ts";
import { PERMISSION_COPY, SUPER_PAIRS, WARNING, fill, type Level } from "./copy.ts";
import { describeDataKey } from "./keys.ts";
import type { Danger, Severity } from "./types.ts";

const P = PERMISSIONS;
/** Admin (can repair access, R23/Q20): ADDCONTROLLER or EDITPERMISSIONS. */
export const REPAIR_PERMISSIONS = P.ADDCONTROLLER | P.EDITPERMISSIONS;
const KNOWN_BITS = PERMISSION_NAMES.reduce((m, n) => m | P[n], 0n);
const L = (h: string) => h.toLowerCase().replace(/^0x/, "");
const lower = (a: string) => a.toLowerCase();

export interface ControllerState {
  permissions: bigint;
  allowedCalls: AllowedCall[] | "invalid";
  allowedData: Hex[] | "invalid";
  listed: boolean;
}

export interface ValidityIssue {
  id: "W25a" | "W25b" | "W25c" | "W25d" | "W25e" | "W25f";
  length?: number;
}

export interface ControllerDelta {
  address: Address;
  /** null = unknown (the state before could not be read): everything in `after` counts as added (R13). */
  before: ControllerState | null;
  after: ControllerState;
  writes: { permissions: boolean; allowedCalls: boolean; allowedData: boolean; listChange: "added" | "removed" | "none" };
  issues: ValidityIssue[];
}

export type ModuleChange =
  | { kind: "ownership"; fn: "transferOwnership" | "acceptOwnership" | "renounceOwnership"; contract: Address; onProfile: boolean; newOwner?: Address; newOwnerIsKeyManager?: boolean; renounceFinal?: boolean }
  | { kind: "extension"; selector: Hex; before?: Address | null; after: Address | null; forwardsValue: boolean; issue?: ValidityIssue }
  | { kind: "receiver"; typeId?: Hex; before?: Address | null; after: Address | null; issue?: ValidityIssue };

export interface ChangeInput {
  /** approval: before it runs. activity: it already ran (R14: no approval warnings, only validity). */
  context: "approval" | "activity";
  snapshot: "fresh" | "unavailable";
  /** The agent's own key ("this device" of the app, R10). */
  agentKey?: Address;
  /** The profile's main Universal Receiver delegate before the change (W24). */
  universalReceiver?: Address;
  controllers: ControllerDelta[];
  /** Keys and recovery contracts with ADDCONTROLLER or EDITPERMISSIONS once the action stands (R23). */
  adminCapableAfter: Address[];
  /** Other contracts with admin rights after the action: named, not counted (Q25). */
  contractAdminsAfter?: Address[];
  modules: ModuleChange[];
  /** Problems of the write set that belong to no controller (a controller key the Key Manager does not recognise). */
  issues?: ValidityIssue[];
}

export type BlockAction = "add" | "edit" | "remove" | "remove-self";
export type EditKind = "grant" | "revoke" | "mixed" | "restrictions" | "noop";

export interface ControllerBlock {
  address: Address;
  isAgentKey: boolean;
  action: BlockAction;
  edit?: EditKind;
  /** Permissions added and removed, SUPER_ pairs collapsed (R17). */
  added: PermissionName[];
  removed: PermissionName[];
  /** The full set once the action stands (context, R7). */
  final: PermissionName[];
  unknownBits: boolean;
  level: Level;
  /** New allowed-list entries in plain words, and the ones taken away. */
  scopeAdded: string[];
  scopeRemoved: string[];
  warnings: Danger[];
}

export interface Assessment {
  /** The strongest level the action adds (R5). */
  level: Level;
  severity: Severity;
  /** The window tag of the app (T1–T14), as words. */
  tag: string;
  blocks: ControllerBlock[];
  modules: { kind: ModuleChange["kind"]; text: string }[];
  /** Ordered: validity, lock-out, the agent's own key, level high to low, removal, snapshot, info (§5.4). */
  warnings: Danger[];
  /** No key or recovery contract can repair access after this (W20, W23). */
  lockout: boolean;
  /** The Key Manager would reject it (R12). */
  invalid: boolean;
  /** The app's slider: `double` is its two-slide confirmation (R20). In chat: say it and wait for a clear go. */
  confirm: "single" | "double";
  permissionWrite: boolean;
  /** It writes a controller key the skill cannot read (W25f): never "no change", never routine. */
  unreadable?: boolean;
}

// ---------------------------------------------------------------------------
// Scope (R4)
// ---------------------------------------------------------------------------

const TYPE_BIT: [number, PermissionName, PermissionName | undefined, string][] = [
  [CALLTYPE.CALL, "CALL", "SUPER_CALL", "Call"],
  [CALLTYPE.VALUE, "TRANSFERVALUE", "SUPER_TRANSFERVALUE", "Transfer"],
  [CALLTYPE.STATICCALL, "STATICCALL", "SUPER_STATICCALL", "Static call"],
  [CALLTYPE.DELEGATECALL, "DELEGATECALL", undefined, "Delegate call"],
];

/** The call types of an allowed-calls entry that are in use: the matching bit is held without its SUPER_ override. */
export function activeMask(permissions: bigint): number {
  let m = 0;
  for (const [type, bit, sup] of TYPE_BIT) if ((permissions & P[bit]) !== 0n && !(sup && (permissions & P[sup]) !== 0n)) m |= type;
  return m;
}

const entryKey = (c: AllowedCall) => `${lower(c.address)}|${lower(c.standard)}|${lower(c.selector)}`;
const anyStandard = (c: AllowedCall) => lower(c.standard) === WILDCARD_BYTES4;
const anySelector = (c: AllowedCall) => lower(c.selector) === WILDCARD_BYTES4;
export const isFullWildcard = (c: AllowedCall) => isWildcardAddress(c.address) && anyStandard(c) && anySelector(c);

const STANDARD_NAMES: Record<string, string> = Object.fromEntries(
  Object.entries(INTERFACE_IDS).map(([name, id]) => [id.toLowerCase(), name.replace(/_v0_\d+$/, "").replace(/^(LSP\d+|ERC\d+).*$/, "$1")]),
);
/** "LSP7", "LSP8", "ERC721" … for an interface id the skill knows. */
export const standardName = (id: string): string | undefined => STANDARD_NAMES[id.toLowerCase()];

/** Selectors the skill can phrase in an allowed list (the wider known-function registry names the rest). */
const SCOPE_PHRASES: Record<string, string> = Object.fromEntries(
  (
    [
      ["function transfer(address,address,uint256,bool,bytes)", "send tokens with"],
      ["function transfer(address,address,bytes32,bool,bytes)", "send NFTs of"],
      ["function transfer(address,uint256)", "send tokens with"],
      ["function transferFrom(address,address,uint256)", "move tokens or NFTs of"],
      ["function approve(address,uint256)", "let others spend"],
      ["function authorizeOperator(address,uint256,bytes)", "let others spend"],
      ["function authorizeOperator(address,bytes32,bytes)", "let others move NFTs of"],
      ["function follow(address)", "follow profiles on"],
      ["function unfollow(address)", "unfollow profiles on"],
      ["function setData(bytes32,bytes)", "change data on"],
      ["function setDataBatch(bytes32[],bytes[])", "change data on"],
    ] as const
  ).map(([sig, phrase]) => [toFunctionSelector(sig).toLowerCase(), phrase]),
);

export interface ScopeNames {
  /** A name for an address ("0x12…78 (LYX token)"). */
  who(address: string): string;
  /** A name for a function selector from the known-function registry, if it has one. */
  fn?(selector: string): string | undefined;
}

/**
 * One AllowedCalls entry in plain words (owner, 2026-12-12: "Can only use these"; one action and a named target):
 * "may only send tokens with 0x12…78 (LYX token)", "may use anything on 0x12…78", "may use any LSP7 token".
 */
export function describeAllowedEntry(c: AllowedCall, names: ScopeNames): string {
  const types: string[] = [];
  if (c.callTypes & CALLTYPE.CALL) types.push("call");
  if (c.callTypes & CALLTYPE.VALUE) types.push("send coins");
  if (c.callTypes & CALLTYPE.STATICCALL) types.push("read");
  if (c.callTypes & CALLTYPE.DELEGATECALL) types.push("run code inside the profile (delegate call)");
  const std = anyStandard(c) ? undefined : standardName(c.standard) ?? `contracts of the standard ${c.standard}`;
  const target = isWildcardAddress(c.address) ? (std ? `any ${std} contract` : "any contract") : `${names.who(c.address)}${std ? ` (${std})` : ""}`;
  const onlyRead = c.callTypes === CALLTYPE.STATICCALL;
  const onlyValue = c.callTypes === CALLTYPE.VALUE;
  let action: string;
  if (anySelector(c)) action = onlyRead ? "read from" : onlyValue ? "send coins to" : "use anything on";
  else {
    const sel = lower(c.selector);
    const phrase = SCOPE_PHRASES[sel];
    const known = names.fn?.(sel);
    action = phrase ?? (known ? `call ${known.replace(/\(.*$/, "")} on` : `call one function (${c.selector}, which I can't name) on`);
    if (onlyRead) action = `read (${known?.replace(/\(.*$/, "") ?? c.selector}) from`;
  }
  const extra = !onlyRead && !onlyValue && types.length > 1 ? ` (allowed: ${types.join(", ")})` : "";
  return `${action} ${target}${extra}`;
}

// ---------------------------------------------------------------------------
// The change model: writes applied in order to the state before (mobile §4)
// ---------------------------------------------------------------------------

export interface SnapshotController {
  permissions: Hex;
  allowedCalls: Hex;
  allowedData: Hex;
  /** key: no code. recovery: an LSP11 recovery contract. contract: any other contract. */
  kind?: "key" | "recovery" | "contract";
}

export interface Snapshot {
  state: "fresh" | "unavailable";
  /** AddressPermissions[] before, in order (entries that are not addresses are left out). */
  list: Address[];
  /** Every listed controller and every controller the action touches, lowercase address → its three values. */
  controllers: Record<string, SnapshotController>;
  /** The values before of the other keys the action writes (LSP1 delegate, LSP17 extensions). */
  data: Record<string, Hex>;
  universalReceiver?: Address;
}

export const EMPTY_SNAPSHOT: Snapshot = { state: "unavailable", list: [], controllers: {}, data: {} };

function parseState(c: SnapshotController | undefined, listed: boolean): ControllerState {
  const state: ControllerState = { permissions: 0n, allowedCalls: [], allowedData: [], listed };
  if (!c) return state;
  // reads treat any other length as "no permissions" (F13)
  if (L(c.permissions).length === 64) state.permissions = BigInt(c.permissions);
  try {
    state.allowedCalls = decodeAllowedCalls(c.allowedCalls);
  } catch {
    state.allowedCalls = "invalid";
  }
  try {
    state.allowedData = decodeAllowedDataKeys(c.allowedData);
  } catch {
    state.allowedData = "invalid";
  }
  return state;
}

const addressOfKey = (key: string) => getAddress(`0x${L(key).slice(24)}`);
const byteLength = (v: string) => L(v).length / 2;
const asAddress = (v: string): Address | null | "invalid" => (v === "0x" || v === "" ? null : byteLength(v) === 20 ? getAddress(v) : "invalid");

/** Selectors an extension must never answer (the app's extension gate, 7 December): transfers, approvals, ownership. */
const GATED_EXTENSION_SELECTORS: ReadonlySet<string> = new Set(
  [
    "function transfer(address,address,uint256,bool,bytes)", "function transfer(address,address,bytes32,bool,bytes)",
    "function transferBatch(address[],address[],uint256[],bool[],bytes[])", "function transferBatch(address[],address[],bytes32[],bool[],bytes[])",
    "function authorizeOperator(address,uint256,bytes)", "function authorizeOperator(address,bytes32,bytes)", "function increaseAllowance(address,uint256,bytes)",
    "function transfer(address,uint256)", "function transferFrom(address,address,uint256)", "function approve(address,uint256)", "function increaseAllowance(address,uint256)",
    "function safeTransferFrom(address,address,uint256)", "function safeTransferFrom(address,address,uint256,bytes)", "function safeTransferFrom(address,address,uint256,uint256,bytes)",
    "function safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)", "function setApprovalForAll(address,bool)", "function permit(address,address,uint256,uint256,uint8,bytes32,bytes32)",
    "function transferOwnership(address)",
  ].map((s) => toFunctionSelector(s).toLowerCase()),
);
export const isGatedExtensionSelector = (selector: string) => GATED_EXTENSION_SELECTORS.has(selector.toLowerCase());

/**
 * Applies the writes of an action, in order, to the state before (the last write per key wins; AddressPermissions[]
 * writes are applied to the list, so "listed after" is exact) and returns the input of the assessment. Validity is
 * checked on every write, the way the Key Manager checks each pair (R12).
 */
export function buildChange(snapshot: Snapshot, writes: { key: Hex; value: Hex }[], opts: { agentKey?: Address; context?: "approval" | "activity"; modules?: ModuleChange[] } = {}): ChangeInput {
  const fresh = snapshot.state === "fresh";
  const listBefore = new Set(snapshot.list.map(lower));
  const list: (Address | null)[] = [...snapshot.list];
  let length = list.length;
  const touched = new Map<string, { raw: SnapshotController; writes: ControllerDelta["writes"]; issues: ValidityIssue[] }>();
  const touch = (address: string) => {
    const a = lower(address);
    if (!touched.has(a)) {
      const b = snapshot.controllers[a];
      touched.set(a, { raw: { permissions: b?.permissions ?? "0x", allowedCalls: b?.allowedCalls ?? "0x", allowedData: b?.allowedData ?? "0x", kind: b?.kind }, writes: { permissions: false, allowedCalls: false, allowedData: false, listChange: "none" }, issues: [] });
    }
    return touched.get(a)!;
  };
  const modules: ModuleChange[] = [...(opts.modules ?? [])];
  const invalidList: ValidityIssue[] = [];
  const general: ValidityIssue[] = [];

  for (const { key, value } of writes) {
    const routing = classifyDataKey(key);
    const v = (value ?? "0x").toLowerCase() as Hex;
    switch (routing.class) {
      case "controller-permissions": {
        const t = touch(addressOfKey(key));
        t.writes.permissions = true;
        t.raw.permissions = v;
        if (v !== "0x" && byteLength(v) !== 32) t.issues.push({ id: "W25a", length: byteLength(v) });
        break;
      }
      case "allowed-calls": {
        const t = touch(addressOfKey(key));
        t.writes.allowedCalls = true;
        t.raw.allowedCalls = v;
        try {
          decodeAllowedCalls(v);
        } catch (e) {
          const m = /element length (\d+)/.exec(String((e as Error).message));
          t.issues.push(m ? { id: "W25b", length: Number(m[1]) } : { id: "W25c" });
        }
        break;
      }
      case "allowed-data-keys": {
        const t = touch(addressOfKey(key));
        t.writes.allowedData = true;
        t.raw.allowedData = v;
        try {
          decodeAllowedDataKeys(v);
        } catch (e) {
          const m = /element length (\d+)/.exec(String((e as Error).message));
          t.issues.push({ id: "W25d", ...(m ? { length: Number(m[1]) } : {}) });
        }
        break;
      }
      case "permissions-array": {
        if (L(key) === L(DATA_KEYS["AddressPermissions[]"])) {
          const n = v === "0x" ? 0 : Number(BigInt(v));
          length = Number.isSafeInteger(n) ? n : length;
          list.length = Math.min(Math.max(length, 0), 4096);
        } else {
          const index = Number(BigInt(`0x${L(key).slice(32)}`));
          const a = asAddress(v);
          if (a === "invalid") invalidList.push({ id: "W25e", length: byteLength(v) });
          else if (index < 4096) list[index] = a;
        }
        break;
      }
      case "urd": {
        const a = asAddress(v);
        const before = snapshot.data[lower(key)];
        const main = L(key) === L(DATA_KEYS.LSP1UniversalReceiverDelegate);
        modules.push({ kind: "receiver", ...(main ? {} : { typeId: `0x${L(key).slice(24)}` as Hex }), ...(fresh ? { before: before && before !== "0x" && byteLength(before) === 20 ? getAddress(before) : null } : {}), after: a === "invalid" ? null : a, ...(a === "invalid" ? { issue: { id: "W25e" as const, length: byteLength(v) } } : {}) });
        break;
      }
      case "extension": {
        const before = snapshot.data[lower(key)];
        const len = byteLength(v);
        const ok = v === "0x" || len === 20 || len === 21;
        modules.push({
          kind: "extension", selector: `0x${L(key).slice(24, 32)}` as Hex,
          ...(fresh ? { before: before && before !== "0x" && byteLength(before) >= 20 ? getAddress(`0x${L(before).slice(0, 40)}`) : null } : {}),
          after: ok && v !== "0x" ? getAddress(`0x${L(v).slice(0, 40)}`) : null, forwardsValue: len === 21 && L(v).slice(40) === "01",
          ...(ok ? {} : { issue: { id: "W25e" as const, length: len } }),
        });
        break;
      }
      case "lsp6-unknown":
        // inside the controller key space, but none of its three kinds: the Key Manager rejects it
        // (NotRecognisedPermissionKey), and what it would mean under another owner cannot be read. Never "no change".
        if (!general.length) general.push({ id: "W25f" });
        break;
      default:
        break;
    }
  }

  const listAfter = new Set(list.slice(0, Math.max(length, 0)).filter((x): x is Address => !!x).map(lower));
  // a controller only moved inside the list (swap-and-pop of a removal) is not a change of its own
  for (const a of new Set([...listBefore, ...listAfter])) if (listBefore.has(a) !== listAfter.has(a)) touch(a).writes.listChange = listAfter.has(a) ? "added" : "removed";

  const controllers: ControllerDelta[] = [];
  const after = new Map<string, bigint>();
  for (const [a, t] of touched) {
    const beforeState = fresh ? parseState(snapshot.controllers[a], listBefore.has(a)) : null;
    const afterState = parseState(t.raw, listAfter.has(a));
    after.set(a, afterState.permissions);
    const w = t.writes;
    if (!w.permissions && !w.allowedCalls && !w.allowedData && w.listChange === "none") continue;
    controllers.push({ address: getAddress(a), before: beforeState, after: afterState, writes: w, issues: [...t.issues, ...(w.listChange !== "none" ? invalidList.splice(0) : [])] });
  }
  if (invalidList.length && controllers[0]) controllers[0].issues.push(...invalidList);

  // R23: who can still repair access. Unlisted controllers the action touches count; an unreadable chain counts nobody.
  const adminCapableAfter: Address[] = [];
  const contractAdminsAfter: Address[] = [];
  if (fresh) {
    for (const a of new Set([...Object.keys(snapshot.controllers), ...touched.keys()])) {
      const perms = after.has(a) ? after.get(a)! : parseState(snapshot.controllers[a], true).permissions;
      if ((perms & REPAIR_PERMISSIONS) === 0n) continue;
      const kind = touched.get(a)?.raw.kind ?? snapshot.controllers[a]?.kind ?? "key";
      (kind === "contract" ? contractAdminsAfter : adminCapableAfter).push(getAddress(a));
    }
  }
  return { context: opts.context ?? "approval", snapshot: snapshot.state, agentKey: opts.agentKey, universalReceiver: snapshot.universalReceiver, controllers, adminCapableAfter, contractAdminsAfter, modules, ...(general.length ? { issues: general } : {}) };
}

// ---------------------------------------------------------------------------
// The assessment (R1–R24)
// ---------------------------------------------------------------------------

const namesOf = (v: bigint): PermissionName[] => PERMISSION_NAMES.filter((n) => (v & P[n]) !== 0n);

/** R17: when SUPER_X is in the set, X adds nothing and is not listed on its own. */
function collapse(names: PermissionName[], held: bigint): PermissionName[] {
  return names.filter((n) => !SUPER_PAIRS.some(([sup, reg]) => reg === n && (held & P[sup]) !== 0n));
}

export interface AssessText {
  /** Whose profile: "my", "your" or "the". */
  P: string;
  /** The native coin. */
  cur: string;
  names: ScopeNames;
}

const max = (a: Level, b: Level): Level => (a > b ? a : b);

export function assessPermissionsChange(input: ChangeInput, text: AssessText): Assessment {
  const approval = input.context === "approval";
  const vars = (c?: string, more: Record<string, string | number | undefined> = {}) => ({ c, P: text.P, cur: text.cur, ...more });
  const warn = (id: string, c?: string, more: Record<string, string | number | undefined> = {}, key = id): Danger => ({ id, tone: WARNING[key].tone, text: fill(WARNING[key].text, vars(c, more)) });
  const blocks: ControllerBlock[] = [];
  const validity: Danger[] = [];
  const selfWarnings: Danger[] = [];
  const levelWarnings: [Level, Danger][] = [];
  const removal: Danger[] = [];
  const info: Danger[] = [];
  let level: Level = 0;
  let double = false;
  let reduces = false;
  // reductions that can cost the profile its last admin (R23). With the state before known: every reduction, judged
  // against who keeps admin rights. With it unknown: a permissions write that leaves that controller no admin rights
  // (it may have been the last admin: the worst case counts).
  let lockRisk = false;
  let removesSelf = false;
  for (const i of input.issues ?? []) validity.push(warn(i.id, undefined, { length: i.length }));

  for (const d of input.controllers) {
    const c = text.names.who(d.address);
    const isAgentKey = !!input.agentKey && lower(input.agentKey) === lower(d.address);
    const before = d.before ?? { permissions: 0n, allowedCalls: [], allowedData: [], listed: false };
    const b = before.permissions;
    const a = d.after.permissions;
    const addedBits = a & ~b;
    const removedBits = b & ~a;
    const unknownBits = (addedBits & ~KNOWN_BITS) !== 0n;
    const warnings: Danger[] = [];
    let blockLevel: Level = 0;

    // R12 validity: the Key Manager would reject it
    for (const i of d.issues) validity.push(warn(i.id, c, { length: i.length }));

    // R4 scope
    // several entries for the same (address, standard, selector) add up: their call types are joined
    const joined = (list: AllowedCall[]): AllowedCall[] => {
      const m = new Map<string, AllowedCall>();
      for (const e of list) m.set(entryKey(e), m.has(entryKey(e)) ? { ...e, callTypes: m.get(entryKey(e))!.callTypes | e.callTypes } : e);
      return [...m.values()];
    };
    const afterCalls = d.after.allowedCalls === "invalid" ? [] : joined(d.after.allowedCalls);
    const beforeCalls = before.allowedCalls === "invalid" ? [] : joined(before.allowedCalls);
    const afterData = d.after.allowedData === "invalid" ? [] : d.after.allowedData;
    const beforeData = before.allowedData === "invalid" ? [] : before.allowedData;
    const maskAfter = activeMask(a);
    const maskBefore = activeMask(b);
    const beforeActive = new Map(beforeCalls.map((e) => [entryKey(e), e.callTypes & maskBefore]));
    const beforeKeys = new Set(beforeCalls.map(entryKey));
    const afterKeys = new Set(afterCalls.map(entryKey));
    const scopeAdded: string[] = [];
    const scopeRemoved: string[] = [];
    let scopeGranted = false;
    let scopeLost = false;
    for (const e of afterCalls) {
      const activeNow = e.callTypes & maskAfter;
      const newlyActive = activeNow & ~(beforeActive.get(entryKey(e)) ?? 0);
      const isNew = !beforeKeys.has(entryKey(e));
      if (!newlyActive && !isNew) continue;
      const phrase = describeAllowedEntry(e, text.names);
      const std = anyStandard(e) ? "smart" : standardName(e.standard) ?? e.standard;
      if (isFullWildcard(e)) {
        // R4c: rejected when used; not a widening
        scopeAdded.push(`${phrase} (rejected: this entry won't work)`);
        info.push(warn("W10", c));
        continue;
      }
      if ((e.callTypes & CALLTYPE.DELEGATECALL) !== 0 && (a & P.DELEGATECALL) === 0n) info.push(warn("W10b", c));
      const wide = isWildcardAddress(e.address);
      if (newlyActive) {
        scopeGranted = true;
        if ((newlyActive & CALLTYPE.DELEGATECALL) !== 0) blockLevel = max(blockLevel, 3);
        if (wide && (newlyActive & (CALLTYPE.CALL | CALLTYPE.VALUE)) !== 0) {
          // R4b: any address with CALL or TRANSFERVALUE in use
          blockLevel = max(blockLevel, 2);
          const nft = /LSP8|ERC721/.test(std);
          if (approval) levelWarnings.push([2, warn(nft ? "W8a" : "W8", c, { standard: std })]);
          scopeAdded.push(`${phrase} (wide)`);
        } else {
          if ((newlyActive & (CALLTYPE.CALL | CALLTYPE.VALUE)) !== 0) blockLevel = max(blockLevel, 1);
          scopeAdded.push(wide ? `${phrase} (wide)` : phrase);
        }
      } else {
        // dormant: written without the matching bit
        const dormantFor = TYPE_BIT.filter(([type]) => (e.callTypes & type) !== 0).map(([, , , name]) => name);
        scopeAdded.push(`${phrase} (not in use yet)`);
        if (wide && (e.callTypes & (CALLTYPE.CALL | CALLTYPE.VALUE)) !== 0) {
          blockLevel = max(blockLevel, 1);
          if (approval) levelWarnings.push([1, warn("W8d", c, { standard: std, permission: dormantFor[0] ?? "Call" })]);
        } else info.push(warn("W11d", c, { permission: dormantFor[0] ?? "Call" }));
      }
    }
    for (const e of beforeCalls) {
      const was = e.callTypes & maskBefore;
      const now = afterKeys.has(entryKey(e)) ? (afterCalls.find((x) => entryKey(x) === entryKey(e))!.callTypes & maskAfter) : 0;
      if (!afterKeys.has(entryKey(e)) || (was & ~now) !== 0) {
        scopeRemoved.push(describeAllowedEntry(e, text.names));
        if (was & ~now) scopeLost = true;
      }
    }
    // R4f: a list is ignored while the matching SUPER_ bit is held
    if (d.writes.allowedCalls && afterCalls.length && (a & P.SUPER_CALL) !== 0n) info.push(warn("W11a", c));
    if (d.writes.allowedData && afterData.length && (a & P.SUPER_SETDATA) !== 0n) info.push(warn("W11b", c));

    // data scope (SETDATA in use without SUPER_SETDATA)
    const dataActiveAfter = (a & P.SETDATA) !== 0n && (a & P.SUPER_SETDATA) === 0n;
    const dataActiveBefore = (b & P.SETDATA) !== 0n && (b & P.SUPER_SETDATA) === 0n;
    const beforeDataSet = new Set(beforeData.map(lower));
    const afterDataSet = new Set(afterData.map(lower));
    for (const k of afterData) {
      const isNew = !beforeDataSet.has(lower(k));
      if (!isNew && !(dataActiveAfter && !dataActiveBefore)) continue;
      const info0 = describeDataKey(k);
      const notes = [info0.needsOwnPermission ? "no effect: these keys need their own permission" : "", info0.wide ? "wide" : "", !dataActiveAfter && (a & P.SUPER_SETDATA) === 0n ? "not in use yet" : "", L(DATA_KEYS.LSP3Profile).startsWith(L(k)) && !info0.needsOwnPermission ? "can change the name and picture" : ""].filter(Boolean);
      scopeAdded.push(`change ${info0.label}${notes.length ? ` (${notes.join("; ")})` : ""}`);
      if (dataActiveAfter && !info0.needsOwnPermission) scopeGranted = true;
    }
    for (const k of beforeData) {
      if (afterDataSet.has(lower(k)) && (!dataActiveBefore || dataActiveAfter)) continue;
      scopeRemoved.push(`change ${describeDataKey(k).label}`);
      if (dataActiveBefore) scopeLost = true;
    }

    // R3 bit levels with R4a (a restricted bit without entries allows nothing) and R17 (SUPER_ pairs)
    const added = collapse(namesOf(addedBits), a);
    const removed = namesOf(removedBits).filter((n) => !SUPER_PAIRS.some(([sup, reg]) => reg === n && (a & P[sup]) !== 0n && (b & P[sup]) !== 0n));
    const noEffectRemoved = namesOf(removedBits).filter((n) => SUPER_PAIRS.some(([sup, reg]) => reg === n && (a & P[sup]) !== 0n && (b & P[sup]) !== 0n));
    for (const n of noEffectRemoved) info.push(warn("W11c", c, { permission: fill(PERMISSION_COPY[SUPER_PAIRS.find(([, reg]) => reg === n)![0]].name, vars()) }));
    const activeCallEntries = (type: number) => afterCalls.some((e) => !isFullWildcard(e) && (e.callTypes & type) !== 0);
    for (const n of added) {
      let l = PERMISSION_COPY[n].level;
      const restricted = TYPE_BIT.find(([, bit]) => bit === n);
      if (restricted && restricted[2] && !activeCallEntries(restricted[0])) {
        l = 0; // R4a
        if (approval && !info.some((w) => w.id === "W9a")) info.push(warn("W9a", c));
      }
      if (n === "SETDATA" && !afterData.length) {
        l = 0;
        if (approval) info.push(warn("W9b", c));
      }
      blockLevel = max(blockLevel, l);
    }
    if (unknownBits) blockLevel = 3;

    // R1 action
    const hadAccess = b !== 0n;
    // R13, fail closed: without the state before, a write that empties a controller's permissions is its removal (it
    // can never be shown as "nothing changes"), and emptying one of its lists is a reduction
    const blind = d.before === null;
    const blindWipe = blind && d.writes.permissions && a === 0n;
    const blindListCleared = blind && ((d.writes.allowedCalls && !afterCalls.length) || (d.writes.allowedData && !afterData.length));
    let action: BlockAction;
    let edit: EditKind | undefined;
    if (isAgentKey && (hadAccess || blindWipe) && a === 0n && d.writes.permissions) action = "remove-self";
    else if ((hadAccess || blindWipe) && a === 0n) action = "remove";
    else if (!hadAccess && (a !== 0n || d.writes.listChange === "added")) action = "add";
    else {
      action = "edit";
      const grants = addedBits !== 0n || scopeGranted || (scopeAdded.length > 0 && !scopeRemoved.length);
      const revokes = removed.length > 0 || scopeLost || (scopeRemoved.length > 0 && !scopeAdded.length);
      edit = grants && revokes ? "mixed" : grants ? "grant" : revokes ? "revoke" : scopeAdded.length || scopeRemoved.length || d.writes.listChange !== "none" ? "restrictions" : "noop";
      if (edit === "restrictions" && scopeAdded.length && scopeRemoved.length) edit = "mixed";
      if (blindListCleared && edit !== "mixed") edit = grants ? "mixed" : "revoke";
      else if (blind && edit === "noop") edit = "restrictions";
    }

    if (approval) {
      // level warnings for what is granted (R2: the diff, never the final set)
      const l3 = added.filter((n) => PERMISSION_COPY[n].level === 3);
      if (l3.length || unknownBits) {
        const reasons = [
          added.includes("CHANGEOWNER") ? "W1a" : "", added.includes("ADDCONTROLLER") ? "W1b" : "", added.includes("EDITPERMISSIONS") ? "W1c" : "",
          added.includes("SUPER_DELEGATECALL") || added.includes("DELEGATECALL") ? "W1e" : "", added.includes("ADDEXTENSIONS") ? "W1x" : "", added.includes("CHANGEEXTENSIONS") ? "W1y" : "", unknownBits ? "W1u" : "",
        ].filter(Boolean);
        levelWarnings.push([3, { ...warn("W1", c), text: [warn("W1", c).text, ...reasons.map((r) => warn(r, c).text)].join(" ") }]);
      }
      const sc = added.includes("SUPER_CALL");
      const stv = added.includes("SUPER_TRANSFERVALUE");
      if (sc || stv) {
        const w = warn(sc && stv ? "W2c" : sc ? "W2a" : "W2b", c);
        levelWarnings.push([2, afterCalls.length ? w : { ...w, text: `${w.text} ${warn("N1", c).text}` }]);
      }
      if (added.includes("SUPER_SETDATA")) levelWarnings.push([1, { ...warn("W3v3", c), text: `${warn("W3v3", c).text} ${warn("N2", c).text}` }]);
      if (added.includes("SIGN")) levelWarnings.push([1, warn("W33", c)]);
      if (added.includes("ADDUNIVERSALRECEIVERDELEGATE") || added.includes("CHANGEUNIVERSALRECEIVERDELEGATE")) levelWarnings.push([1, warn("W14", c)]);
      if (added.includes("REENTRANCY")) levelWarnings.push([1, warn("W7", c)]);
      if ((b & (P.CHANGEOWNER | REPAIR_PERMISSIONS)) !== 0n && action === "edit" && edit !== "noop" && edit !== "revoke") info.push(warn("W16", c));
      // R11: permissions without a list entry
      if (a !== 0n && !d.after.listed && (action === "add" || d.writes.listChange === "removed")) warnings.push(warn("W13", c));
      // R6 removals (amber; red only for a lock-out, added below)
      if (action === "remove") {
        removal.push(warn("W18", c));
        if (d.after.listed) removal.push(warn("W18a", c));
        if (input.universalReceiver && lower(input.universalReceiver) === lower(d.address)) removal.push(warn("W24", c));
      } else if (action === "edit" && (edit === "revoke" || edit === "mixed")) {
        if (removed.length) removal.push(warn("W17", c));
        if (d.writes.allowedCalls && !afterCalls.length && (blind || beforeCalls.some((e) => (e.callTypes & maskBefore) !== 0))) removal.push(warn("W17a", c));
        if (d.writes.allowedData && !afterData.length && (blind || (beforeData.length && dataActiveBefore))) removal.push(warn("W17b", c));
      }
      if (isAgentKey && action !== "remove-self") {
        if ((removedBits & P.ADDCONTROLLER) !== 0n) selfWarnings.push(warn("W19a", c));
        if ((removedBits & P.EDITPERMISSIONS) !== 0n) selfWarnings.push(warn("W19b", c));
      }
      if (action === "edit" && edit === "noop" && !d.issues.length && !blind) info.push(warn("W15", c));
      if (blind) info.push(warn("W26", c));
    }
    if (action === "remove-self") removesSelf = true;
    const reducing = action === "remove" || action === "remove-self" || edit === "revoke" || edit === "mixed" || (d.writes.listChange === "removed" && a !== 0n);
    if (reducing) reduces = true;
    if (blind ? d.writes.permissions && (a & REPAIR_PERMISSIONS) === 0n : reducing) lockRisk = true;
    // R20: two slides for a new controller, any admin or SUPER_ grant (not SUPER_STATICCALL), removals and reductions
    if (action === "add" || added.some((n) => PERMISSION_COPY[n].level === 3 || (n.startsWith("SUPER_") && n !== "SUPER_STATICCALL")) || unknownBits) double = true;
    level = max(level, blockLevel);
    blocks.push({ address: d.address, isAgentKey, action, edit, added, removed, final: namesOf(a), unknownBits, level: blockLevel, scopeAdded, scopeRemoved, warnings });
  }

  // modules: ownership (L3), extension and receiver writes (red, Q22)
  const moduleTexts: Assessment["modules"] = [];
  const moduleWarnings: Danger[] = [];
  for (const m of input.modules) {
    if (m.kind === "ownership") {
      const contract = text.names.who(m.contract);
      const newOwner = m.newOwner ? text.names.who(m.newOwner) : "the pending owner";
      let w: Danger;
      if (m.fn === "transferOwnership") w = m.onProfile ? warn(m.newOwnerIsKeyManager ? "OW2" : "OW1", undefined, { newOwner }) : warn("OW8", undefined, { contract, newOwner });
      else if (m.fn === "acceptOwnership") w = m.onProfile ? warn("OW9") : warn("OW7", undefined, { contract });
      // which of the two steps a renounce is isn't read here: the final step's text stands unless the caller knows (fail closed)
      else w = m.onProfile ? warn(m.renounceFinal === false ? "OW5" : "OW6") : { id: "OW6", tone: "danger", text: `This gives up ${text.P} profile's ownership of ${contract} for good. Nobody will be able to manage it again.` };
      moduleWarnings.push(w);
      moduleTexts.push({ kind: "ownership", text: w.text });
      if (m.fn !== "acceptOwnership" || m.onProfile) level = 3;
      else level = max(level, 1);
      double = true;
    } else if (m.kind === "extension") {
      // a selector nobody can name is said as that, never shown as raw hex in a sentence
      const fn = KNOWN_EXTENSION_SELECTORS[m.selector.toLowerCase()]?.replace(/ \(.*$/, "") ?? text.names.fn?.(m.selector)?.replace(/\(.*$/, "") ?? "an unknown function";
      if (m.issue) validity.push(warn(m.issue.id, undefined, { length: m.issue.length }));
      const w = m.after === null ? warn("E2", undefined, { function: fn }) : warn("E1", undefined, { function: fn, extension: text.names.who(m.after) });
      moduleWarnings.push(w);
      if (m.after !== null && isGatedExtensionSelector(m.selector)) moduleWarnings.unshift(warn("E3", undefined, { function: fn }));
      moduleTexts.push({ kind: "extension", text: `${m.after === null ? "Remove" : m.before ? "Replace" : "Add"} the extension for ${fn}${m.after ? `: ${text.names.who(m.after)}${m.forwardsValue ? ` (${text.cur} sent with these calls is forwarded to it)` : ""}` : ""}` });
      level = max(level, m.after === null ? 1 : 3);
      double = true;
    } else {
      if (m.issue) validity.push(warn(m.issue.id, undefined, { length: m.issue.length }));
      const w = m.after === null ? warn("U2") : warn("U1", undefined, { extension: text.names.who(m.after) });
      moduleWarnings.push(w);
      moduleTexts.push({ kind: "receiver", text: `${m.after === null ? "Remove" : "Change"} the asset receiver${m.typeId ? " for one kind of notification" : ""}${m.after ? `: ${text.names.who(m.after)}` : ""}` });
      level = max(level, m.after === null ? 1 : 3);
      double = true;
    }
  }

  // R23 lock-out: judged after all writes, on every removal and revocation; an unreadable chain is a lock-out
  const lockout = approval && lockRisk && input.adminCapableAfter.length === 0;
  const lock: Danger[] = [];
  if (lockout) {
    // W20u: the controllers could not be read, so nobody is known to keep admin rights: the worst case is said
    lock.push(warn(input.snapshot === "fresh" ? "W20" : "W20u"));
    if (removesSelf && input.snapshot === "fresh") lock.push(warn("W23"));
    if (input.contractAdminsAfter?.length) lock.push(warn("W20c", undefined, { list: input.contractAdminsAfter.map((x) => text.names.who(x)).join(", ") }));
  } else if (approval && reduces && input.snapshot === "fresh") {
    const n = input.adminCapableAfter.length;
    info.push(warn(removesSelf ? "W22" : "W20s", undefined, { count: `${n} ${n === 1 ? "controller" : "controllers"}` }));
  }
  if (removesSelf && approval) selfWarnings.unshift(warn("W21"));
  if (reduces || lockRisk) double = true;
  const invalid = validity.length > 0;
  if (invalid) validity.unshift(warn("W25"));

  levelWarnings.sort((x, y) => y[0] - x[0]);
  // W19 turns red only together with the lock-out (Q16, R23)
  const self = selfWarnings.map((w) => (lockout && w.id.startsWith("W19") ? { ...w, tone: "danger" as const } : w));
  const several = blocks.length > 1 && approval ? [warn("W32", undefined, { count: blocks.length })] : [];
  // Without the state before, a lock-out is certain enough to lead only when a controller is emptied; for a write
  // that leaves it some permissions (it may just be a new controller) it follows what is known for sure: the level.
  const lockLate = lockout && input.snapshot !== "fresh" && !blocks.some((b) => b.action === "remove" || b.action === "remove-self");
  const all = [...validity, ...(lockLate ? [] : lock), ...self, ...moduleWarnings, ...levelWarnings.map(([, w]) => w), ...(lockLate ? lock : []), ...removal, ...several, ...info];
  const warnings = approval ? all : validity;
  // W5i ends a red notice when the request did not come from the human (R15, in-app variant)
  if (approval && warnings.some((w) => w.tone === "danger") && !invalid) warnings.splice(warnings.findLastIndex((w) => w.tone === "danger") + 1, 0, warn("W5i"));
  const seen = new Set<string>();
  const unique = warnings.filter((w) => (seen.has(w.text) ? false : (seen.add(w.text), true)));

  const permissionWrite = blocks.length > 0 || (input.issues?.length ?? 0) > 0;
  let severity: Severity;
  if (invalid || lockout || level >= 2 || removesSelf) severity = "danger";
  else if (level === 1 || reduces) severity = "caution";
  else severity = permissionWrite || input.modules.length ? "notable" : "routine";

  const unreadable = (input.issues ?? []).some((i) => i.id === "W25f");
  return { level, severity, tag: unreadable && !blocks.length && !input.modules.length ? "Unreadable permission change" : tagOf(blocks, input.modules), blocks, modules: moduleTexts, warnings: unique, lockout, invalid, confirm: double || unreadable ? "double" : "single", permissionWrite, ...(unreadable ? { unreadable } : {}) };
}

/** The window tag of the app (T1–T14). */
function tagOf(blocks: ControllerBlock[], modules: ModuleChange[]): string {
  const own = modules.find((m) => m.kind === "ownership");
  if (own && own.kind === "ownership") return own.fn === "transferOwnership" ? "Transfer ownership" : own.fn === "acceptOwnership" ? "Accept ownership" : "Renounce ownership";
  if (!blocks.length) {
    const m = modules[0];
    if (!m) return "No change";
    if (m.kind === "extension") return m.after === null ? "Remove extension" : m.before ? "Change extension" : "Add extension";
    return m.kind === "receiver" && m.after === null ? "Remove asset receiver" : "Change asset receiver";
  }
  const many = blocks.length > 1;
  const actions = new Set(blocks.map((b) => b.action));
  if (actions.has("remove-self")) return "Remove my own key";
  if (actions.size > 1) return "Update controllers";
  const [a] = [...actions];
  if (a === "remove") return many ? "Remove controllers" : "Remove controller";
  if (a === "add") return many ? "Add controllers" : "Add controller";
  const edits = new Set(blocks.map((b) => b.edit));
  if (edits.has("mixed") || (edits.has("grant") && edits.has("revoke"))) return "Change permissions";
  if (edits.has("revoke") && edits.size === 1) return "Remove permissions";
  return "Update permissions";
}

/** The rows of a controller block in plain words: each added or removed permission with its subtext. */
export function permissionRows(names: PermissionName[], text: Pick<AssessText, "P" | "cur">, finalValue?: bigint): string[] {
  return names.map((n) => {
    const c = PERMISSION_COPY[n];
    const pair = SUPER_PAIRS.find(([sup, reg]) => sup === n && finalValue !== undefined && (finalValue & P[reg]) !== 0n);
    return `${fill(c.name, { ...text })}: ${fill(c.subtext, { ...text })}${pair ? ` Includes ${fill(PERMISSION_COPY[pair[1]].name, { ...text })}.` : ""}`;
  });
}

/** 0x7f3f7f: "All regular permissions: everything except re-entrancy and delegate calls." (no ALL_PERMISSIONS row). */
export const ALL_REGULAR_NOTE = "All regular permissions: everything except re-entrancy and delegate calls.";

// The consequence explainer: "what this does and what could go wrong", as one pure function.
//
//   explainAction(planned action + simulation + state before + names) → Explanation
//
// It reads the action twice: what the calls say they do (decoded with the skill's known-function registry and the
// ABIs below) and what the simulation shows really happens (changes.ts). Permission, ownership, extension and
// receiver changes go through the mobile app's risk model (risk.ts). Where the two readings differ, or the call
// cannot be read at all, that is a danger and it is said.
//
// Tone: the first sentence is short; details follow. Normal cases are warm and a little fun. A warning never jokes.
// sayShort holds no wei, no function selectors and no field names.
import { decodeFunctionData, getAddress, parseAbi, toFunctionSelector, type Address, type Hex } from "viem";
import { DATA_KEYS } from "../lsp/constants.ts";
import { classifyDataKey } from "../lsp/schemas.ts";
import { UP_ABI } from "../lsp/abis.ts";
import { LSP } from "../chain/registry.ts";
import { stateChangesFromLogs } from "./changes.ts";
import { cap, joinAnd, nativeAmount, plural, shortAddress, stripUnsafe, tokenAmount, tokenName, who, UNLIMITED } from "./format.ts";
import { describeDataKey } from "./keys.ts";
import { ALL_REGULAR_NOTE, EMPTY_SNAPSHOT, assessPermissionsChange, buildChange, permissionRows, type Assessment, type ModuleChange, type Snapshot } from "./risk.ts";
import { PERMISSIONS } from "../lsp/constants.ts";
import { SEVERITY_EMOJI, SEVERITY_ORDER, type Danger, type Explanation, type Lookup, type RawLog, type Severity, type SimulationReport, type StateChange } from "./types.ts";

export interface PlannedCall {
  to: Address;
  value: bigint;
  data: Hex;
  /** ERC725X operation (0 CALL, 1 CREATE, 2 CREATE2, 3 STATICCALL, 4 DELEGATECALL); undefined: a plain transaction from the agent's key. */
  operation?: number;
}

export interface ActionInput {
  verb: string;
  lookup: Lookup;
  /** "my" (the agent's own profile), "your" (the human's profile the agent was let into) or "the". */
  profileWord?: "my" | "your" | "the";
  calls: PlannedCall[];
  /**
   * Raw profile calldata (setData, setDataBatch, ownership functions). An action can carry it next to `calls`
   * (account 4337 enable --deposit, disable --withdraw): then both parts are read.
   */
  payload?: Hex;
  /** The state before, for permission changes (risk.ts Snapshot); without it everything counts as new (fail closed). */
  snapshot?: Snapshot;
  simulation?: { report: SimulationReport; logs: readonly RawLog[] };
  /** The name of a function from the known-function registry (the bundled selector table), if it has one. */
  functionName?: (selector: string) => string | undefined;
  /** Facts only the chain can tell (read by run.ts): is the new owner a Key Manager of this profile, which renounce step. */
  facts?: {
    newOwnerIsKeyManager?: boolean;
    renounceFinal?: boolean;
    /** The profile's Key Manager, as the profile itself says: its owner() (run.ts). Never a contract on its own word. */
    keyManagers?: string[];
    /** The Key Manager waiting to take the profile over, as the profile itself says: its pendingOwner(). */
    pendingKeyManager?: string;
  };
  /** true: the action ran; say what happened (the simulation holds the receipt's logs). */
  done?: boolean;
}

const ACTION_ABI = parseAbi([
  // LSP7 / LSP8
  "function transfer(address from, address to, uint256 amount, bool force, bytes data)",
  "function transfer(address from, address to, bytes32 tokenId, bool force, bytes data)",
  "function transferBatch(address[] from, address[] to, uint256[] amount, bool[] force, bytes[] data)",
  "function transferBatch(address[] from, address[] to, bytes32[] tokenId, bool[] force, bytes[] data)",
  "function authorizeOperator(address operator, uint256 amount, bytes data)",
  "function authorizeOperator(address operator, bytes32 tokenId, bytes data)",
  "function increaseAllowance(address operator, uint256 addedAmount, bytes data)",
  "function revokeOperator(address operator, address tokenOwner, bool notify, bytes data)",
  "function revokeOperator(address operator, bytes32 tokenId, bool notify, bytes data)",
  "function decreaseAllowance(address operator, address tokenOwner, uint256 subtractedAmount, bytes data)",
  // ERC-20 / ERC-721 / ERC-1155
  "function transfer(address to, uint256 amount)",
  "function transferFrom(address from, address to, uint256 amount)",
  "function approve(address spender, uint256 amount)",
  "function increaseAllowance(address spender, uint256 addedValue)",
  "function decreaseAllowance(address spender, uint256 subtractedValue)",
  "function safeTransferFrom(address from, address to, uint256 tokenId)",
  "function safeTransferFrom(address from, address to, uint256 tokenId, bytes data)",
  "function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)",
  "function setApprovalForAll(address operator, bool approved)",
  // ERC-4337 EntryPoint: the profile's gas deposit
  "function withdrawTo(address withdrawAddress, uint256 withdrawAmount)",
  "function depositTo(address account) payable",
  // LSP26
  "function follow(address addr)",
  "function unfollow(address addr)",
  "function followBatch(address[] addresses)",
  "function unfollowBatch(address[] addresses)",
  // LSP23 (the agent's own profile)
  "function deployERC1167Proxies((bytes32 salt, uint256 fundingAmount, address implementationContract, bytes initializationCalldata) primaryContractDeploymentInit, (uint256 fundingAmount, address implementationContract, bytes initializationCalldata, bool addPrimaryContractAddress, bytes extraInitializationParams) secondaryContractDeploymentInit, address postDeploymentModule, bytes postDeploymentModuleCalldata)",
]);

/** Calls of the token functions above (not follows or the profile factory): their target is a token whose units matter. */
const TOKEN_SELECTORS: ReadonlySet<string> = new Set(
  ACTION_ABI.filter((f) => f.type === "function" && !/^(follow|unfollow|followBatch|unfollowBatch|deployERC1167Proxies|withdrawTo|depositTo)$/.test(f.name)).map((f) => toFunctionSelector(f).toLowerCase()),
);
export const isTokenCall = (data: string): boolean => TOKEN_SELECTORS.has(data.slice(0, 10).toLowerCase());

type Tense = { will: string; did: string };
const t = (will: string, did: string): Tense => ({ will, did });

interface Act {
  /** What it is, for the headline ("Send 1 LYX to 0x12…78"). */
  title: string;
  line: Tense;
  severity: Severity;
  dangers: Danger[];
  reversible: Explanation["reversible"];
  reversibleNote: string;
  /** Why the human should hear about it first (set when above routine). */
  reason?: string;
  /** The planned change, when no simulation tells it. */
  change?: StateChange;
  /**
   * The coins this act names in its sentence: the amount and the account that gets them (a preview's outflow is
   * matched against it). Without `to`: the new contract this act creates.
   */
  sends?: { to?: string; amount: bigint };
  kind: "send" | "approval" | "revoke" | "social" | "data" | "admin" | "ownership" | "deploy" | "create-profile" | "known-call" | "unknown-call" | "read";
}

/**
 * The kinds of acts an ordinary action may consist of (Explanation.ordinary): a send (coins, tokens, NFTs, the gas
 * deposit), and contract calls the skill reads or can name. Not in it, on purpose: giving a right over assets
 * (approval), a function or code nobody can read (unknown-call: also a DELEGATECALL, an operation ERC725X does not
 * know and calls wrapped deeper than they are opened), a new contract made from bytecode nobody can read (deploy),
 * and every change of control (ownership; admin: a control key written on another account. Control keys of the
 * profile itself are judged by the permission assessment).
 */
const ORDINARY_ACTS: ReadonlySet<Act["kind"]> = new Set(["send", "revoke", "social", "data", "create-profile", "known-call", "read"]);

const ZERO = "0x0000000000000000000000000000000000000000";
const eq = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const sel = (data: Hex | undefined): string => (data && data.length >= 10 ? data.slice(0, 10).toLowerCase() : "0x");
const NO_UNDO_SEND = "A transfer can't be taken back. Only the recipient can send it back.";
const KM_EXECUTE = parseAbi(["function execute(bytes payload) payable returns (bytes)"]);
/** execute(bytes) of a Key Manager, and the one call a pending owner can make on the profile: acceptOwnership(). */
export const KM_EXECUTE_SELECTOR = "0x09c5eabe";
const ACCEPT_OWNERSHIP = "0x79ba5097";
/** At most this many dangers of one kind are spelled out; the rest are counted. */
const MAX_SAME_DANGER = 5;

/**
 * Reads one call. Admin writes (setData on the profile, ownership functions) are returned as writes and modules.
 * `holder` is the account that makes the call: the profile, or the account a nested execute runs on (a vault).
 */
function readCall(c: PlannedCall, input: ActionInput, depth: number, out: { acts: Act[]; writes: { key: Hex; value: Hex }[]; modules: ModuleChange[] }, holder = "my profile"): void {
  const L = input.lookup;
  const fromKey = c.operation === undefined;
  const source = fromKey ? "my key's gas money" : "my profile";
  const target = who(c.to, L);
  const valueNote = c.value > 0n ? ` and send ${nativeAmount(c.value, L)} with it` : "";
  const push = (a: Act) => out.acts.push(a);

  // An operation that is no plain call, read or new contract, at any depth. DELEGATECALL (4) runs the target's code
  // inside the calling account: it can rewrite the owner and every key without an event, so neither the call nor a
  // preview bounds it. A number ERC725X does not know, or a read that carries money, is nothing a standard account
  // does. Each is a danger and never part of an ordinary action (the kind of a call nobody can read).
  if (c.operation !== undefined && (![0, 1, 2, 3].includes(c.operation) || (c.operation === 3 && c.value > 0n))) {
    const unreadable = { kind: "unknown-call", severity: "danger", reversible: "no", reversibleNote: "Nobody can take back what this does with the account." } as const;
    if (c.operation === 4) push({
      ...unreadable, title: `Run the code of ${target} with a DELEGATECALL`, line: t(`run the code of ${target} with a DELEGATECALL${valueNote}`, `ran the code of ${target} with a DELEGATECALL`),
      dangers: [{ id: "X14", tone: "danger", text: `This is a DELEGATECALL: it runs someone else's code with full control of ${holder}. That code can take everything in it and change who owns it, and no preview can show all it does.` }],
      reason: `it runs someone else's code with full control of ${holder}`,
    });
    else push({
      ...unreadable, title: `Make a call of a kind I don't know to ${target}`, line: t(`make a call of a kind I don't know to ${target}${valueNote}`, `made a call of a kind I don't know to ${target}`),
      dangers: [{ id: "X15", tone: "danger", text: c.operation === 3 ? `This is marked as a read but carries ${nativeAmount(c.value, L)}. A standard account refuses that, so I can't say what it does with ${holder}.` : `This asks ${holder} for a kind of call I don't know (not a call, a read or a new contract), so I can't say what it does.` }],
      reason: "it is a kind of call I can't read",
    });
    return;
  }
  if (c.operation === 1 || c.operation === 2) {
    push({ kind: "deploy", title: "Create a new contract", line: t(`create a new smart contract from my profile${valueNote}`, `created a new smart contract from my profile`), severity: "notable", dangers: [], reversible: "no", reversibleNote: "A contract that exists can't be removed again.", reason: "it creates a new contract from the profile", ...(c.value > 0n ? { sends: { amount: c.value } } : {}) });
    return;
  }
  if (c.operation === 3) {
    push({ kind: "read", title: `Read from ${target}`, line: t(`read from ${target} (nothing changes)`, `read from ${target} (nothing changed)`), severity: "routine", dangers: [], reversible: "yes", reversibleNote: "Reading changes nothing." });
    return;
  }
  const s = sel(c.data);
  if (s === "0x" && c.value === 0n) {
    push({ kind: "known-call", title: `Make an empty call to ${target}`, line: t(`make an empty call to ${target} (it sends nothing)`, `made an empty call to ${target} (it sent nothing)`), severity: "notable", dangers: [], reversible: "unknown", reversibleNote: "It depends on how the receiving contract reacts.", reason: "it calls a contract without saying what for" });
    return;
  }
  if (s === "0x") {
    const amount = nativeAmount(c.value, L);
    const dangers: Danger[] = [];
    if (eq(c.to, ZERO)) dangers.push({ id: "X8", tone: "danger", text: `The recipient is the zero address: ${amount} would be destroyed, not sent to anyone.` });
    push({
      kind: "send", title: `Send ${amount} to ${target}`, line: t(`send ${amount} from ${source} to ${target}`, `sent ${amount} from ${source} to ${target}`),
      severity: dangers.length ? "danger" : "routine", dangers, reversible: "no", reversibleNote: NO_UNDO_SEND, ...(dangers.length ? { reason: "the coins would be destroyed" } : {}),
      change: { kind: "native", from: (fromKey ? L.signer : L.profile) ?? c.to, to: c.to, amount: c.value.toString(), text: `send ${amount} from ${source} to ${target}` },
      sends: { to: c.to, amount: c.value },
    });
    return;
  }

  // the profile's own functions, reached through execute (or as the raw payload): data writes, ownership, nested calls
  const onProfile = eq(c.to, L.profile);
  // Money sent along with a call that is read by what it carries (a data write, an ownership function, the calls
  // inside execute or executeBatch) is never dropped: it is named in front (at `at`), with its amount, who pays it
  // and the account that gets it, and with it the call is never routine. Not when the profile calls itself: then
  // nothing moves. Inside a call through another account that account pays, so it is not an outflow of the profile.
  const along = (at: number) => {
    const mine = fromKey || holder === "my profile";
    if (c.value === 0n || (onProfile && mine && !fromKey)) return;
    const amount = nativeAmount(c.value, L);
    const text = `send ${amount} from ${mine ? source : holder} to ${target} along with the call`;
    const burned = eq(c.to, ZERO);
    out.acts.splice(at, 0, {
      kind: "known-call", title: `Send ${amount} to ${target}`, line: t(text, text.replace("send", "sent")),
      severity: burned ? "danger" : "notable", dangers: burned ? [{ id: "X8", tone: "danger", text: `The recipient is the zero address: ${amount} would be destroyed, not sent to anyone.` }] : [],
      reversible: "no", reversibleNote: NO_UNDO_SEND, reason: `it sends ${amount} to ${target} along with a call`,
      ...(mine ? { change: { kind: "native", from: (fromKey ? L.signer : L.profile) ?? c.to, to: c.to, amount: c.value.toString(), text }, sends: { to: c.to, amount: c.value } } : {}),
    });
  };
  // A call through the profile's Key Manager, execute(bytes): what it carries runs on the profile. Only for the
  // contract the PROFILE names as its owner (facts, read from the profile in run.ts): what the called contract says
  // about itself counts for nothing, anyone can deploy one whose target() is this profile. A pending owner can only
  // accept ownership, so only that is read through it. Any other execute(bytes) is a call to a contract like any other.
  if (!onProfile && L.profile && depth < 3 && s === KM_EXECUTE_SELECTOR) {
    const owner = input.facts?.keyManagers?.some((k) => eq(k, c.to)) === true;
    const pending = eq(input.facts?.pendingKeyManager, c.to);
    let payload: Hex | undefined;
    if (owner || pending) try {
      payload = decodeFunctionData({ abi: KM_EXECUTE, data: c.data }).args[0];
    } catch {}
    if (payload !== undefined && (owner || payload.toLowerCase() === ACCEPT_OWNERSHIP)) {
      const before = out.acts.length;
      readCall({ to: L.profile, value: 0n, data: payload, operation: 0 }, input, depth + 1, out);
      // Money sent along is never dropped: it is named first, and with it the call is never routine.
      if (c.value > 0n) {
        const amount = nativeAmount(c.value, L);
        out.acts.splice(before, 0, {
          kind: "known-call", title: `Send ${amount} through the Key Manager`, line: t(`send ${amount} from ${source} along with a call through the Key Manager ${target}`, `sent ${amount} from ${source} along with a call through the Key Manager ${target}`),
          severity: "notable", dangers: [], reversible: "no", reversibleNote: NO_UNDO_SEND, reason: "it sends money along with a call through the Key Manager", sends: { to: c.to, amount: c.value },
        });
      }
      return;
    }
  }
  let up;
  try {
    up = decodeFunctionData({ abi: UP_ABI, data: c.data });
  } catch {}
  if (up) {
    const a = (up.args ?? []) as unknown as any[];
    if (up.functionName === "setData" || up.functionName === "setDataBatch") {
      const keys: Hex[] = up.functionName === "setData" ? [a[0]] : a[0];
      const values: Hex[] = up.functionName === "setData" ? [a[1]] : a[1];
      const before = out.acts.length;
      keys.forEach((key, i) => {
        const value = values[i] ?? "0x";
        const routing = classifyDataKey(key);
        if (onProfile && routing.admin) {
          out.writes.push({ key, value });
          return;
        }
        const info = describeDataKey(key);
        const where = onProfile ? "" : ` on ${target}`;
        const plain = onProfile && [DATA_KEYS.LSP3Profile].some((k) => eq(k, key));
        push({
          // a controller, permission, allowed-list, extension or receiver key of ANOTHER account (a vault, a second
          // profile): the same sentence, but a change of control there, so never part of an ordinary action
          kind: routing.admin ? "admin" : "data", title: `Change ${info.label}`, line: t(`${value === "0x" ? "clear" : "change"} ${info.label}${where}`, `${value === "0x" ? "cleared" : "changed"} ${info.label}${where}`),
          severity: plain ? "routine" : "notable", dangers: [], reversible: "yes", reversibleNote: "Data can be changed again later.",
          ...(plain ? {} : { reason: onProfile ? "it changes data stored on the profile" : `it changes data stored on ${target}` }),
          change: { kind: "data", contract: c.to, key, value, ...(info.schemaName ? { keyName: info.schemaName } : {}), label: info.label, class: routing.class, text: `change ${info.label}${where}` },
        });
      });
      along(before);
      return;
    }
    if (up.functionName === "transferOwnership" || up.functionName === "acceptOwnership" || up.functionName === "renounceOwnership") {
      out.modules.push({ kind: "ownership", fn: up.functionName, contract: c.to, onProfile, ...(up.functionName === "transferOwnership" ? { newOwner: getAddress(a[0]), newOwnerIsKeyManager: input.facts?.newOwnerIsKeyManager } : {}), ...(up.functionName === "renounceOwnership" && onProfile ? { renounceFinal: input.facts?.renounceFinal } : {}) });
      along(out.acts.length);
      return;
    }
    if (up.functionName === "batchCalls" && depth < 3 && c.value === 0n) {
      // each payload is a call of the target to itself, made by the same caller: read each one
      for (const data of a[0] as Hex[]) readCall({ ...c, data }, input, depth + 1, out, holder);
      return;
    }
    if ((up.functionName === "execute" || up.functionName === "executeBatch") && depth < 3) {
      // a call the target makes on (the profile itself, a vault, another account): read what it carries
      const inner: PlannedCall[] = up.functionName === "execute" ? [{ operation: Number(a[0]), to: getAddress(a[1]), value: BigInt(a[2]), data: a[3] }] : (a[0] as bigint[]).map((op, i) => ({ operation: Number(op), to: getAddress(a[1][i]), value: BigInt(a[2][i]), data: a[3][i] }));
      const before = out.acts.length;
      for (const x of inner) readCall(x, input, depth + 1, out, onProfile ? undefined : target);
      if (!onProfile) for (const act of out.acts.slice(before)) {
        act.line = t(`${act.line.will} (through ${target})`, `${act.line.did} (through ${target})`);
        if (act.severity === "routine") {
          act.severity = "notable";
          act.reason = `it acts through another account, ${target}`;
        }
      }
      along(before);
      return;
    }
    if (up.functionName === "execute" || up.functionName === "executeBatch" || up.functionName === "batchCalls") {
      // calls inside calls that are not opened (more than 3 layers, or money attached to a bundle): what they carry
      // is unknown, also a DELEGATECALL, so this is a danger too and never a call with a name
      push({
        kind: "unknown-call", title: `Make calls I can't open on ${target}`, line: t(`make calls on ${target} that are wrapped in a way I can't open${valueNote}`, `made calls on ${target} that were wrapped in a way I couldn't open`),
        severity: "danger", dangers: [{ id: "X16", tone: "danger", text: "These calls are wrapped in more layers than I open, so they could hide anything, also code that takes an account over." }],
        reversible: "unknown", reversibleNote: "I can't tell whether this can be undone.", reason: "its calls are wrapped in a way I can't open",
      });
      return;
    }
  }

  let d;
  try {
    d = decodeFunctionData({ abi: ACTION_ABI, data: c.data });
  } catch {}
  if (d) {
    const a = (d.args ?? []) as unknown as any[];
    const token = c.to;
    const tk = tokenName(token, L);
    const facts = L.tokens[token.toLowerCase()];
    const nftByFacts = facts?.standard === "ERC721" || facts?.standard === "LSP8";
    const bytes32 = (x: unknown) => typeof x === "string" && /^0x[0-9a-fA-F]{64}$/.test(x);
    const id = (x: unknown) => (bytes32(x) ? (BigInt(x as string) < 1_000_000_000n ? `#${BigInt(x as string)}` : `${(x as string).slice(0, 10)}…`) : `#${x}`);
    const sendAct = (from: string, to: string, what: string, change: StateChange): Act => {
      const dangers: Danger[] = [];
      if (eq(to, ZERO)) dangers.push({ id: "X8", tone: "danger", text: `The recipient is the zero address: ${what} would be destroyed, not sent to anyone.` });
      if (eq(to, token)) dangers.push({ id: "X9", tone: "danger", text: `The recipient is the token's own contract. Tokens sent there are usually lost for good.` });
      const mine = eq(from, L.profile) || eq(from, L.signer);
      if (!mine) dangers.push({ id: "X10", tone: "caution", text: `This moves ${what} that belongs to ${who(from, L)}, not to my profile, using a right it gave earlier.` });
      const line = mine ? t(`send ${what} from my profile to ${who(to, L)}`, `sent ${what} from my profile to ${who(to, L)}`) : t(`move ${what} from ${who(from, L)} to ${who(to, L)}`, `moved ${what} from ${who(from, L)} to ${who(to, L)}`);
      const severity: Severity = dangers.some((x) => x.tone === "danger") ? "danger" : dangers.length ? "caution" : "routine";
      return { kind: "send", title: `Send ${what} to ${who(to, L)}`, line, severity, dangers, reversible: "no", reversibleNote: NO_UNDO_SEND, ...(dangers[0] ? { reason: "it is not a plain transfer from my own profile" } : {}), change };
    };
    const grantAct = (spender: string, amount: bigint | undefined, tokenId?: string): Act => {
      const sp = who(spender, L);
      if (amount !== undefined && amount === 0n) return revokeAct(spender);
      const unlimited = amount !== undefined && amount >= UNLIMITED;
      const what = tokenId !== undefined ? `the NFT ${tokenId} of ${tk}` : unlimited ? `an unlimited amount of ${tk}` : `up to ${tokenAmount(token, amount!, L)}`;
      const danger: Danger = unlimited
        ? { id: "X3", tone: "danger", text: `${sp} could take everything: all ${tk} in my profile now and all that arrives later, whenever it wants, without asking again. It stays that way until the right is taken back.` }
        : { id: "X4", tone: "caution", text: `${sp} can take ${what} out of my profile whenever it wants, without asking again, until it is used up or taken back.` };
      return {
        kind: "approval", title: `Let ${sp} take ${what}`, line: t(`let ${sp} take ${what} out of my profile`, `let ${sp} take ${what} out of my profile`),
        severity: unlimited ? "danger" : "caution", dangers: [danger], reversible: "yes", reversibleNote: "The right can be taken back later; until then it stays.", reason: "it lets someone else take assets out of the profile later",
        change: { kind: "approval", token, standard: facts?.standard ?? "token", owner: L.profile ?? token, spender: getAddress(spender), ...(tokenId !== undefined ? { tokenId } : { amount: amount!.toString() }), unlimited, revoked: false, text: `${sp} may take ${what} out of my profile` },
      };
    };
    const revokeAct = (spender: string): Act => ({
      kind: "revoke", title: `Take back ${who(spender, L)}'s right over ${tk}`, line: t(`take back the right of ${who(spender, L)} to move ${tk} out of my profile`, `took back the right of ${who(spender, L)} to move ${tk} out of my profile`),
      severity: "routine", dangers: [], reversible: "yes", reversibleNote: "The right can be given again later.",
    });
    const tokenChange = (from: string, to: string, amount?: bigint, tokenId?: string): StateChange => ({ kind: "token", token, standard: facts?.standard ?? "token", from: getAddress(from), to: getAddress(to), ...(amount !== undefined ? { amount: amount.toString() } : {}), ...(tokenId !== undefined ? { tokenId } : {}), text: "" });
    const act: Act | undefined = (() => {
      switch (d.functionName) {
        case "transfer":
          if (a.length === 5) return bytes32(a[2]) ? sendAct(a[0], a[1], `the NFT ${id(a[2])} of ${tk}`, tokenChange(a[0], a[1], undefined, String(a[2]))) : sendAct(a[0], a[1], tokenAmount(token, a[2], L), tokenChange(a[0], a[1], a[2]));
          return sendAct(L.profile ?? token, a[0], tokenAmount(token, a[1], L), tokenChange(L.profile ?? token, a[0], a[1]));
        case "transferBatch": {
          const froms = a[0] as string[];
          const tos = a[1] as string[];
          const amounts = a[2] as (bigint | string)[];
          const n = Math.max(froms.length, tos.length, amounts.length);
          const nft = amounts.every(bytes32);
          const total = nft ? `${plural(tos.length, "NFT")} of ${tk}` : tokenAmount(token, (amounts as bigint[]).reduce((x, y) => x + BigInt(y), 0n), L);
          // every item is judged, not only the first: a burn, a send to the token itself or someone else's tokens at any index
          const each = Array.from({ length: n }, (_x, i) => {
            const one = amounts[i] === undefined ? "an item" : nft ? `the NFT ${id(amounts[i])} of ${tk}` : tokenAmount(token, amounts[i] as bigint, L);
            return sendAct(froms[i] ?? ZERO, tos[i] ?? ZERO, one, tokenChange(froms[i] ?? ZERO, tos[i] ?? ZERO));
          });
          const first = each[0] ?? sendAct(ZERO, ZERO, total, tokenChange(ZERO, ZERO));
          const seenText = new Set<string>();
          const all = each.flatMap((x) => x.dangers).filter((x) => (seenText.has(x.text) ? false : (seenText.add(x.text), true)));
          const dangers: Danger[] = [];
          for (const idOf of ["X8", "X9", "X10"]) {
            const same = all.filter((x) => x.id === idOf);
            dangers.push(...same.slice(0, MAX_SAME_DANGER));
            if (same.length > MAX_SAME_DANGER) dangers.push({ id: idOf, tone: same[0].tone, text: `The same goes for ${plural(same.length - MAX_SAME_DANGER, "more item")} of this batch.` });
          }
          if (froms.length !== tos.length || tos.length !== amounts.length) dangers.push({ id: "X13", tone: "caution", text: "The lists of this batch do not have the same length, so I can't match every amount to its recipient." });
          const severity: Severity = dangers.some((x) => x.tone === "danger") ? "danger" : dangers.length ? "caution" : "routine";
          const uniqueTos = [...new Set(tos.map((x) => x.toLowerCase()))];
          const allMine = froms.every((f) => eq(f, L.profile) || eq(f, L.signer));
          const where = uniqueTos.length === 1 ? who(uniqueTos[0], L) : plural(uniqueTos.length, "recipient");
          const { reason: _r, ...rest } = first;
          return {
            ...rest, severity, dangers, ...(dangers[0] ? { reason: "it is not a plain transfer from my own profile" } : {}),
            title: `Send ${total} to ${plural(uniqueTos.length, "recipient")}`,
            line: allMine ? t(`send ${total} from my profile to ${where}`, `sent ${total} from my profile to ${where}`) : t(`move ${total} to ${where}, some of it from other accounts`, `moved ${total} to ${where}, some of it from other accounts`),
          };
        }
        case "transferFrom":
        case "safeTransferFrom":
          if (a.length === 5) return sendAct(a[0], a[1], `${a[3]} ${a[3] === 1n ? "item" : "items"} of ${tk}`, tokenChange(a[0], a[1], a[3]));
          return nftByFacts || d.functionName === "safeTransferFrom" ? sendAct(a[0], a[1], `the NFT #${a[2]} of ${tk}`, tokenChange(a[0], a[1], undefined, String(a[2]))) : sendAct(a[0], a[1], tokenAmount(token, a[2], L), tokenChange(a[0], a[1], a[2]));
        case "authorizeOperator":
          return bytes32(a[1]) ? grantAct(a[0], undefined, id(a[1])) : grantAct(a[0], a[1]);
        case "approve":
          return nftByFacts ? (eq(a[0], ZERO) ? revokeAct(a[0]) : grantAct(a[0], undefined, `#${a[1]}`)) : grantAct(a[0], a[1]);
        case "increaseAllowance": {
          const g = grantAct(a[0], a[1]);
          return a[1] >= UNLIMITED ? g : { ...g, line: t(`raise by ${tokenAmount(token, a[1], L)} what ${who(a[0], L)} may take out of my profile`, `raised by ${tokenAmount(token, a[1], L)} what ${who(a[0], L)} may take out of my profile`) };
        }
        case "revokeOperator":
        case "decreaseAllowance":
          return revokeAct(a[0]);
        case "setApprovalForAll":
          if (!a[1]) return revokeAct(a[0]);
          return {
            kind: "approval", title: `Let ${who(a[0], L)} move every item of ${tk}`, line: t(`let ${who(a[0], L)} move every item of ${tk} out of my profile`, `let ${who(a[0], L)} move every item of ${tk} out of my profile`),
            severity: "danger", dangers: [{ id: "X3", tone: "danger", text: `${who(a[0], L)} could take everything: every item of ${tk} in my profile now and every one that arrives later, whenever it wants. It stays that way until the right is taken back.` }],
            reversible: "yes", reversibleNote: "The right can be taken back later; until then it stays.", reason: "it lets someone else take assets out of the profile later",
            change: { kind: "approval", token, standard: facts?.standard ?? "ERC721", owner: L.profile ?? token, spender: getAddress(a[0]), unlimited: true, revoked: false, all: true, text: `${who(a[0], L)} may move every item of ${tk} out of my profile` },
          };
        case "withdrawTo": {
          // a gas deposit is read only on the EntryPoint the skill uses: anyone can deploy a contract with a function
          // of this name, and that is a call like any other (it names its target and the money sent with it)
          if (!eq(c.to, LSP.ENTRYPOINT_V06)) return undefined;
          const amount = nativeAmount(a[1], L);
          const away = !eq(a[0], L.profile);
          return {
            kind: "send", title: `Withdraw ${amount} from the gas deposit`, line: t(`withdraw ${amount} from my profile's gas deposit to ${who(a[0], L)}`, `withdrew ${amount} from my profile's gas deposit to ${who(a[0], L)}`),
            severity: away ? "caution" : "routine", dangers: away ? [{ id: "X11", tone: "caution", text: `The money leaves my profile's gas deposit to another address, ${who(a[0], L)}, not back to my profile.` }] : [],
            reversible: "no", reversibleNote: away ? NO_UNDO_SEND : "It can be paid in again.", ...(away ? { reason: "it sends the profile's gas deposit to another address" } : {}),
          };
        }
        case "depositTo": {
          if (!eq(c.to, LSP.ENTRYPOINT_V06)) return undefined;
          // only the account named in the call can take a gas deposit out again: paid into another account's, it is gone
          const amount = nativeAmount(c.value, L);
          const away = !eq(a[0], L.profile);
          return {
            kind: "send", title: `Add ${amount} to a gas deposit`, line: t(`add ${amount} from ${source} to the gas deposit of ${who(a[0], L)}`, `added ${amount} from ${source} to the gas deposit of ${who(a[0], L)}`),
            severity: away ? "caution" : "routine", dangers: away ? [{ id: "X11", tone: "caution", text: `The money goes into the gas deposit of another account, ${who(a[0], L)}, not my profile's. Only that account can take it out again.` }] : [],
            reversible: away ? "no" : "yes", reversibleNote: away ? "Only the account that owns that gas deposit can withdraw it; my profile can't get it back." : "My profile can withdraw its gas deposit again.", ...(away ? { reason: "it pays into another account's gas deposit" } : {}),
            // "the gas deposit of X" names the profile's money only when the profile pays: paid by my key, it covers
            // no coins a preview shows leaving the profile
            ...(fromKey ? {} : { sends: { to: c.to, amount: c.value } }),
          };
        }
        case "follow":
        case "unfollow":
          return { kind: "social", title: `${cap(d.functionName)} ${who(a[0], L)}`, line: t(`${d.functionName} ${who(a[0], L)}`, `${d.functionName}ed ${who(a[0], L)}`), severity: "routine", dangers: [], reversible: "yes", reversibleNote: d.functionName === "follow" ? "A follow can be undone any time." : "You can follow again any time." };
        case "followBatch":
        case "unfollowBatch": {
          const verb = d.functionName === "followBatch" ? "follow" : "unfollow";
          return { kind: "social", title: `${cap(verb)} ${plural((a[0] as unknown[]).length, "profile")}`, line: t(`${verb} ${plural((a[0] as unknown[]).length, "profile")}`, `${verb}ed ${plural((a[0] as unknown[]).length, "profile")}`), severity: "routine", dangers: [], reversible: "yes", reversibleNote: "Follows can be changed any time." };
        }
        case "deployERC1167Proxies":
          // "create my profile" only for the call the skill itself makes: account deploy, or one of the two LSP23
          // factories it uses. Anyone can deploy a contract with a function of this name: that is a call like any other.
          if (input.verb !== "account deploy" && !eq(c.to, LSP.LSP23_FACTORY) && !eq(c.to, LSP.LSP23_FACTORY_V2)) return undefined;
          return { kind: "create-profile", title: "Create my profile", line: t("create my Universal Profile and its Key Manager", "created my Universal Profile and its Key Manager"), severity: "routine", dangers: [], reversible: "no", reversibleNote: "A profile that exists stays; it costs nothing to leave it unused." };
        default:
          return undefined;
      }
    })();
    if (act) {
      if (c.value > 0n && d.functionName !== "depositTo") {
        // money sent with a call that is read: the amount and who gets it (the contract called)
        act.line = t(`${act.line.will} and send ${nativeAmount(c.value, L)} to ${target} with it`, `${act.line.did} and sent ${nativeAmount(c.value, L)} to ${target} with it`);
        act.sends = { to: c.to, amount: c.value };
      }
      push(act);
      return;
    }
  }

  // not readable in detail: a function the registry can name, or one it cannot
  const name = input.functionName?.(s)?.replace(/\(.*$/, "");
  if (name) {
    push({
      kind: "known-call", title: `Call ${name} on ${target}`, line: t(`call "${name}" on ${target}${valueNote}`, `called "${name}" on ${target}${c.value > 0n ? ` and sent ${nativeAmount(c.value, L)} with it` : ""}`),
      severity: "notable", dangers: [], reversible: "unknown", reversibleNote: "I can't tell whether this can be undone; it depends on the contract.", reason: `I know the function's name (${name}) but can't say everything it does`,
    });
    return;
  }
  push({
    kind: "unknown-call", title: `Call an unknown function on ${target}`, line: t(`call a function I can't read on ${target}${valueNote}`, `called a function I can't read on ${target}${c.value > 0n ? ` and sent ${nativeAmount(c.value, L)} with it` : ""}`),
    severity: "caution", dangers: [{ id: "X1", tone: "caution", text: "A function I can't read can move assets or give rights away, so I can't promise what this does." }],
    reversible: "unknown", reversibleNote: "I can't tell whether this can be undone.", reason: "I can't read what this function does",
  });
}

const worst = (a: Severity, b: Severity): Severity => (SEVERITY_ORDER[a] >= SEVERITY_ORDER[b] ? a : b);
const TONE_RANK = { danger: 0, caution: 1, info: 2 } as const;

/** The explanation of a planned (or, with `done`, a finished) action. Pure: the same input gives the same output. */
export function explainAction(input: ActionInput): Explanation {
  const L = input.lookup;
  const P = input.profileWord ?? "the";
  const done = input.done === true;
  const parts = { acts: [] as Act[], writes: [] as { key: Hex; value: Hex }[], modules: [] as ModuleChange[] };
  // both parts of an action that carries calls and a profile payload are read (the payload is never dropped)
  const calls: PlannedCall[] = [...input.calls, ...(input.payload && L.profile ? [{ to: L.profile, value: 0n, data: input.payload, operation: 0 } as PlannedCall] : [])];
  for (const c of calls) readCall(c, input, 0, parts);

  const sim = input.simulation;
  const previewed = sim?.report.method === "eth_simulateV1" || sim?.report.method === "receipt";
  const allChanges = sim && previewed && !sim.report.reverted ? stateChangesFromLogs(sim.logs, L, done) : [];
  // A very long list (a large batch, a busy contract, a contract that floods the log on purpose) is cut for the
  // output only. Everything below that judges the action (admin writes, approvals, assets leaving, ownership) reads
  // ALL changes; and what is shown keeps the changes that matter first, so events nobody can read never push an
  // approval or a permission change out of the list. The profile's net changes are always kept.
  const MAX_CHANGES = 80;
  const noise = (c: StateChange) => c.kind === "plumbing" || c.kind === "unknown";
  const listed = allChanges.filter((c) => c.kind !== "balance");
  const cut = listed.length > MAX_CHANGES ? listed.length - MAX_CHANGES : 0;
  const kept = cut ? new Set([...listed.filter((c) => !noise(c)), ...listed.filter(noise)].slice(0, MAX_CHANGES)) : undefined;
  const simChanges = kept ? [...listed.filter((c) => kept.has(c)), ...allChanges.filter((c) => c.kind === "balance")] : allChanges;
  const cutUnread = kept ? listed.filter((c) => !kept.has(c) && c.kind === "unknown").length : 0;

  // admin writes: what the simulation shows the profile's data really becomes, else what the call says it writes
  const simWrites = allChanges.filter((c): c is Extract<StateChange, { kind: "data" }> => c.kind === "data" && eq(c.contract, L.profile) && classifyDataKey(c.key).admin).map((c) => ({ key: c.key, value: c.value ?? ("0x" as Hex) }));
  // A profile's DataChanged event carries at most the first 256 bytes of a value. For a longer one (a long allowed
  // list) the simulation proves the key and its beginning; the rest is taken from the call's own write when that
  // write starts with exactly what the event shows, so a long list is not misread as cut off.
  for (const w of simWrites) {
    if (w.value.length !== 2 + 512) continue;
    const planned = parts.writes.findLast((p) => eq(p.key, w.key));
    if (planned && planned.value.length > w.value.length && planned.value.toLowerCase().startsWith(w.value.toLowerCase())) w.value = planned.value;
  }
  const writes = simWrites.length ? simWrites : parts.writes;
  const undeclared = simWrites.length > 0 && parts.writes.length === 0;
  let assessment: Assessment | undefined;
  if (writes.length || parts.modules.length) {
    const change = buildChange(input.snapshot ?? EMPTY_SNAPSHOT, writes, { agentKey: L.signer, context: done ? "activity" : "approval", modules: parts.modules });
    assessment = assessPermissionsChange(change, { P, cur: L.nativeSymbol, names: { who: (a) => who(a, L), fn: input.functionName } });
  }

  let severity: Severity = "routine";
  // ordinary (types.ts): only sends and readable calls, and no change of control, declared or seen in the simulation
  let ordinary = parts.acts.length > 0 && parts.acts.every((a) => ORDINARY_ACTS.has(a.kind)) && !assessment && !writes.length && !parts.modules.length;
  const dangers: Danger[] = [];
  const effects: string[] = [];
  const reasons: string[] = [];
  const line = (x: Tense) => (done ? x.did : x.will);

  for (const a of parts.acts) {
    severity = worst(severity, a.severity);
    dangers.push(...a.dangers);
    if (a.reason) reasons.push(a.reason);
  }

  // what the permission change is, in rows
  if (assessment) {
    severity = worst(severity, assessment.severity);
    for (const b of assessment.blocks) {
      const c = b.isAgentKey ? (b.action === "edit" ? "my key" : "my own key") : `the controller ${who(b.address, L)}`;
      const gone = b.action === "remove" || b.action === "remove-self";
      effects.push(b.action === "add" ? `${done ? "Added" : "Add"} ${c} to ${P} profile` : gone ? `${done ? "Removed" : "Remove"} ${c} from ${P} profile` : `${done ? "Changed" : "Change"} what ${c} may do on ${P} profile`);
      const finalValue = b.final.reduce((m, n) => m | PERMISSIONS[n], 0n);
      if (b.added.length) {
        effects.push(`  It gets: ${finalValue === 0x7f3f7fn && b.action === "add" ? ALL_REGULAR_NOTE : ""}`.trimEnd());
        for (const row of permissionRows(b.added, { P, cur: L.nativeSymbol }, finalValue)) effects.push(`    - ${row}`);
      }
      if (b.removed.length && gone && b.removed.length > 3) {
        // a full removal of many permissions: their names in one line (each one's meaning matters when it is granted)
        effects.push(`  It loses all ${b.removed.length} of its permissions: ${b.removed.map((n) => permissionRows([n], { P, cur: L.nativeSymbol })[0].split(":")[0]).join(", ")}.`);
      } else if (b.removed.length) {
        effects.push("  It loses:");
        for (const row of permissionRows(b.removed, { P, cur: L.nativeSymbol })) effects.push(`    - ${row}`);
      }
      if (b.scopeAdded.length) {
        effects.push("  It may only (everything else stays blocked):");
        for (const s of b.scopeAdded) effects.push(`    - ${s}`);
      }
      if (b.scopeRemoved.length) {
        effects.push("  It may no longer:");
        for (const s of b.scopeRemoved) effects.push(`    - ${s}`);
      }
      dangers.push(...b.warnings);
    }
    for (const m of assessment.modules) if (!effects.includes(m.text)) effects.push(m.text);
    dangers.push(...assessment.warnings);
    reasons.push(assessment.lockout ? "it could lock everyone out of the profile" : assessment.invalid ? (assessment.unreadable ? "I can't read this permission change" : "the profile's Key Manager would reject it") : parts.modules.some((m) => m.kind === "ownership") ? "it changes who owns the profile" : assessment.permissionWrite ? "it changes who may act for the profile and what they may do" : "it changes code that runs for the profile");
    if (undeclared && !done) {
      severity = "danger";
      dangers.unshift({ id: "X2", tone: "danger", text: `The call does not say so, but the simulation shows it changes who controls ${P} profile. Treat it as a takeover attempt unless you started this yourself.` });
    }
  }

  // what the calls do: from the simulation when it shows the real changes, else from the calls themselves
  const shown = simChanges.filter((c) => c.kind !== "plumbing" && !(c.kind === "data" && assessment && eq(c.contract, L.profile) && classifyDataKey(c.key).admin));
  const visible = shown.filter((c) => c.kind !== "unknown" && c.kind !== "balance");
  if (visible.length) for (const c of shown) effects.push(cap(c.text));
  else {
    for (const a of parts.acts) effects.push(cap(line(a.line)));
    for (const c of shown) effects.push(cap(c.text));
  }

  if (cut) effects.push(`…and ${plural(cut, "more change")} that ${cut === 1 ? "is" : "are"} not listed here${!cutUnread ? "" : cut === 1 ? " (an event I can't read)" : ` (${cutUnread === cut ? "all" : cutUnread} of them events I can't read)`}. Everything was checked, also what is not listed.`);

  if (sim?.report.reverted && !done) {
    severity = worst(severity, "caution");
    // the reason comes from the contract: simulate.ts quotes and cleans it; here it is cleaned again and cut (defence in depth)
    dangers.unshift({ id: "X0", tone: "caution", text: `Right now it would fail (${stripUnsafe(sim.report.reverted, 260)}), and nothing would change.` });
    reasons.unshift("it would fail right now");
  }
  if (sim?.report.incomplete && !done) {
    severity = worst(severity, "caution");
    dangers.push({ id: "X12", tone: "caution", text: `${sim.report.incomplete} Something may be missing from this explanation.` });
    reasons.push("the preview was too large to read completely");
  }
  if (!done) {
    // the simulation against the calls: rights and assets the calls did not announce
    const planned = parts.acts.map((a) => a.change).filter((c): c is StateChange => !!c);
    const announced = (c: StateChange) => planned.some((p) => p.kind === c.kind && (p.kind !== "approval" || (c.kind === "approval" && eq(p.spender, c.spender) && eq(p.token, c.token))) && (p.kind !== "token" || (c.kind === "token" && eq(p.token, c.token))));
    // every change is checked, not only the ones listed (a flood of other events must not hide a right or a takeover)
    const rights: StateChange[] = [];
    const leaving: StateChange[] = [];
    let ownershipChange = false;
    // Coins leaving the profile are announced only by an act that names them with the same amount and the same
    // recipient, one move per act: that a call was read as something (a follow, a data write) says nothing about money.
    const named = parts.acts.flatMap((a) => (a.sends ? [a.sends] : []));
    const created = allChanges.flatMap((c) => (c.kind === "deploy" && eq(c.by, L.profile) ? [c.address] : []));
    for (const c of allChanges) {
      if (c.kind === "approval" && !c.revoked && eq(c.owner, L.profile) && !announced(c)) rights.push(c);
      if (c.kind === "token" && eq(c.from, L.profile) && !announced(c)) leaving.push(c);
      if (c.kind === "native" && eq(c.from, L.profile)) {
        const i = named.findIndex((n) => n.amount === BigInt(c.amount) && (n.to ? eq(n.to, c.to) : created.some((a) => eq(a, c.to))));
        if (i < 0) leaving.push(c);
        else named.splice(i, 1);
      }
      if (c.kind === "ownership" && eq(c.contract, L.profile) && !parts.modules.some((m) => m.kind === "ownership")) ownershipChange = true;
    }
    // a right over the profile's assets or assets leaving it that only the simulation shows, a new owner of any
    // contract, or a control key written on any contract (another account the profile controls): not an ordinary action
    if (rights.length || leaving.length || ownershipChange || allChanges.some((c) => c.kind === "ownership" || (c.kind === "data" && classifyDataKey(c.key).admin))) ordinary = false;
    if (rights.length) {
      const unlimited = rights.filter((c) => c.kind === "approval" && c.unlimited);
      severity = worst(severity, unlimited.length ? "danger" : "caution");
      // unlimited rights first; a long list is counted after the first few
      const ordered = [...unlimited, ...rights.filter((c) => !unlimited.includes(c))];
      for (const c of ordered.slice(0, MAX_SAME_DANGER)) {
        const u = c.kind === "approval" && c.unlimited;
        dangers.push({ id: u ? "X3" : "X4", tone: u ? "danger" : "caution", text: `The simulation shows a right the call did not announce: ${c.text}.` });
      }
      if (ordered.length > MAX_SAME_DANGER) dangers.push({ id: unlimited.length > MAX_SAME_DANGER ? "X3" : "X4", tone: unlimited.length > MAX_SAME_DANGER ? "danger" : "caution", text: `The simulation shows ${plural(ordered.length - MAX_SAME_DANGER, "more right")} like these that the call did not announce.` });
      reasons.push("it lets someone else take assets out of the profile later");
    }
    if (leaving.length) {
      severity = worst(severity, "caution");
      for (const c of leaving.slice(0, MAX_SAME_DANGER)) dangers.push({ id: "X5", tone: "caution", text: `The simulation shows assets leaving my profile that the call does not name: ${c.text}.` });
      if (leaving.length > MAX_SAME_DANGER) dangers.push({ id: "X5", tone: "caution", text: `The simulation shows ${plural(leaving.length - MAX_SAME_DANGER, "more move")} like these out of my profile that the call does not name.` });
    }
    if (ownershipChange) {
      severity = "danger";
      dangers.unshift({ id: "X2", tone: "danger", text: `The call does not say so, but the simulation shows it changes who owns ${P} profile.` });
    }
    const unread = allChanges.filter((c) => c.kind === "unknown").length;
    if (unread) dangers.push({ id: "X7", tone: "info", text: `${plural(unread, "event")} in the simulation ${unread === 1 ? "is" : "are"} of a kind I can't read, so I can't tell you everything this does.` });
    if (sim && !previewed && parts.acts.some((a) => a.kind === "unknown-call" || a.kind === "known-call")) {
      dangers.push({ id: "X6", tone: "caution", text: "The effects could not be previewed, so I can only tell you what the call says, not what it really does." });
      severity = worst(severity, "caution");
    }
  }

  // one text per danger, most serious first (the order inside a tone is kept: validity, lock-out, level …)
  const seen = new Set<string>();
  const ordered = dangers.filter((d) => (seen.has(d.text) ? false : (seen.add(d.text), true))).map((d, i) => ({ d, i })).sort((x, y) => TONE_RANK[x.d.tone] - TONE_RANK[y.d.tone] || x.i - y.i).map((x) => x.d);
  if (ordered.some((d) => d.tone === "danger")) severity = "danger";

  // headline and the short sentence
  const where = L.chainName;
  const first = parts.acts[0];
  let headline: string;
  let core: string;
  if (assessment && (assessment.permissionWrite || parts.modules.length || writes.length)) {
    headline = assessment.tag;
    const b = assessment.blocks[0];
    const ownership = parts.modules.find((m) => m.kind === "ownership");
    if (ownership && ownership.kind === "ownership") {
      const c = eq(ownership.contract, L.profile) ? `${P} profile` : who(ownership.contract, L);
      core = ownership.fn === "transferOwnership" ? `${done ? "started" : "start"} moving ownership of ${c} to ${who(ownership.newOwner ?? ZERO, L)}` : ownership.fn === "acceptOwnership" ? `${done ? "accepted" : "accept"} ownership of ${c}` : `${done ? "took" : "take"} a step to remove the owner of ${c} for good`;
    } else if (b) {
      const c = b.isAgentKey ? "my own key" : who(b.address, L);
      const many = assessment.blocks.length > 1 ? ` and ${plural(assessment.blocks.length - 1, "more controller")}` : "";
      const names = (n: string[]) => joinAnd(n.slice(0, 3).map((x) => x.split(":")[0])) + (n.length > 3 ? ` and ${n.length - 3} more` : "");
      const got = permissionRows(b.added, { P, cur: L.nativeSymbol });
      const lost = permissionRows(b.removed, { P, cur: L.nativeSymbol });
      if (b.action === "add") core = `${done ? "added" : "add"} ${c}${many} as a controller of ${P} profile${got.length ? ` with ${got.length > 8 ? "full permissions" : names(got)}` : ""}`;
      else if (b.action === "remove" || b.action === "remove-self") core = `${done ? "removed" : "remove"} ${c}${many} from ${P} profile's controllers`;
      else if (b.edit === "noop") core = `${done ? "re-wrote" : "re-write"} the permissions of ${c} without changing them`;
      else core = `${done ? "changed" : "change"} what ${c}${many} may do on ${P} profile${got.length ? `: it gets ${names(got)}` : ""}${lost.length ? `${got.length ? ";" : ":"} it loses ${names(lost)}` : ""}${!got.length && !lost.length ? " (its allowed list)" : ""}`;
    } else if (!parts.modules.length && !assessment.modules.length) core = `${done ? "wrote" : "write"} a controller key I can't read on ${P} profile`;
    else core = `${done ? "changed" : "change"} code that runs for ${P} profile (${assessment.tag.toLowerCase()})`;
    // the other part of the action is named when it is one thing (a deposit next to a permission change), else counted
    if (parts.acts.length === 1) core += `, and also ${line(parts.acts[0].line)}`;
    else if (parts.acts.length) core += `, and ${plural(parts.acts.length, "more thing")}`;
  } else if (first) {
    headline = parts.acts.length > 1 ? `${first.title}, and ${plural(parts.acts.length - 1, "more step")}` : first.title;
    core = parts.acts.length <= 2 ? joinAnd(parts.acts.map((a) => line(a.line))) : `${line(first.line)}, and ${plural(parts.acts.length - 1, "more step")}`;
  } else {
    headline = cap(input.verb);
    core = done ? `ran "${input.verb}"` : `run "${input.verb}"`;
  }

  const routine = severity === "routine";
  const top = ordered.find((d) => d.tone !== "info");
  let sayShort: string;
  if (done) sayShort = routine ? `Done ✅ I ${core} on ${where}. Off it went!` : `Done: I ${core} on ${where}.`;
  else if (routine) sayShort = `I'll ${core} on ${where}. Off it goes!`;
  else sayShort = `${SEVERITY_EMOJI[severity]} I'd ${core} on ${where}.${top ? ` ${top.text}` : ""}`.trim();

  const reversible = ((): Pick<Explanation, "reversible" | "reversibleNote"> => {
    if (assessment?.lockout) return { reversible: "no", reversibleNote: "If it locks the profile, nobody can undo it." };
    const own = parts.modules.find((m) => m.kind === "ownership");
    if (own && own.kind === "ownership") return own.fn === "renounceOwnership" ? { reversible: "no", reversibleNote: "Once the owner is removed for good, nothing can bring it back." } : { reversible: "partly", reversibleNote: "Until the new owner accepts, another transfer can replace it. After that only the new owner can give it back." };
    if (assessment?.permissionWrite || parts.modules.length) return { reversible: assessment!.level >= 3 ? "partly" : "yes", reversibleNote: assessment!.level >= 3 ? "It can be changed back, but a controller with full control could remove the others first." : "It can be changed back later by a controller with admin rights." };
    const order = { no: 0, unknown: 1, partly: 2, yes: 3 } as const;
    const a = [...parts.acts].sort((x, y) => order[x.reversible] - order[y.reversible])[0];
    return a ? { reversible: a.reversible, reversibleNote: a.reversibleNote } : { reversible: "unknown", reversibleNote: "I can't tell whether this can be undone." };
  })();

  const report: SimulationReport = sim?.report ?? { method: "none", exact: true, caveats: [] };
  const long: string[] = [sayShort];
  if (effects.length) long.push("", done ? "What happened:" : "What it does:", ...effects.map((e) => (e.startsWith(" ") ? e : `- ${e}`)));
  if (ordered.length && !done) long.push("", "What could go wrong:", ...ordered.map((d) => `- ${d.text}`));
  if (!done) long.push("", `Can it be undone? ${reversible.reversible === "yes" ? "Yes." : reversible.reversible === "partly" ? "Partly." : reversible.reversible === "no" ? "No." : "Unknown."} ${reversible.reversibleNote}`);
  if (!done && (report.note || report.caveats.length)) long.push("", ...[report.note, ...report.caveats].filter((x): x is string => !!x));

  const confirmFirst = !done && !routine;
  return {
    severity, emoji: SEVERITY_EMOJI[severity], headline, what: core, effects, dangers: ordered, ...reversible, sayShort, sayLong: long.join("\n"),
    confirmFirst, ...(confirmFirst ? { confirmReason: reasons[0] ?? top?.text ?? "it is more than a routine action" } : {}),
    simulation: report, stateChanges: simChanges.length ? simChanges : parts.acts.map((a) => a.change).filter((c): c is StateChange => !!c && c.text !== ""), done,
    ...(parts.acts.some((a) => a.kind === "unknown-call" || a.kind === "known-call") ? { unread: parts.acts.filter((a) => a.kind === "unknown-call" || a.kind === "known-call").length } : {}),
    ...(ordinary ? { ordinary: true as const } : {}),
  };
}

/** The short address list an explanation needs names for (targets, recipients, controllers), for run.ts. */
export function addressesOf(calls: PlannedCall[]): Address[] {
  const out = new Set<string>();
  for (const c of calls) {
    out.add(c.to.toLowerCase());
    for (const m of c.data.matchAll(/000000000000000000000000([0-9a-fA-F]{40})(?=(?:[0-9a-fA-F]{64})*$)/g)) out.add(`0x${m[1].toLowerCase()}`);
  }
  return [...out].filter((a) => !/^0x0{40}$/.test(a)).map((a) => getAddress(a));
}

export { shortAddress };

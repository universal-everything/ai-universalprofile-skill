// Logs → a list of state changes in human terms. The same function reads the logs of an eth_simulateV1 run (with
// traceTransfers: native coin moves appear as synthetic ERC-20 Transfer logs of the address 0xeeee…eeee) and the
// logs of a real receipt, so "what will happen" and "what happened" are told the same way. Pure.
//
// Recognised: native coin moves, LSP7 / LSP8 / ERC-20 / ERC-721 / ERC-1155 transfers, approvals and operators,
// ERC725Y DataChanged (keys by name), LSP14 ownership steps, contract creation, LSP26 follows. Plumbing events
// (Executed, PermissionsVerified, UniversalReceiver …) are listed as such. Anything else is "an event the skill
// can't read": listed, never hidden.
import { decodeEventLog, getAddress, parseAbi, toEventSelector, type Abi, type AbiEvent, type Address, type Hex } from "viem";
import { nativeAmount, shortAddress, tokenAmount, tokenName, who, UNLIMITED } from "./format.ts";
import { describeDataKey } from "./keys.ts";
import { TYPE_IDS } from "../lsp/constants.ts";
import type { Lookup, RawLog, StateChange } from "./types.ts";

/** The address eth_simulateV1 uses for the synthetic transfer logs of native coin moves (traceTransfers). */
export const NATIVE_LOG_ADDRESS = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

const EVENTS = parseAbi([
  // ERC-20 (and the synthetic native transfer) / ERC-721: same signature, the NFT indexes its third argument
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Approval(address indexed owner, address indexed spender, uint256 value)",
  "event ApprovalForAll(address indexed owner, address indexed operator, bool approved)",
  // ERC-1155
  "event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)",
  "event TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] values)",
  // ERC725Y, ERC725X
  "event DataChanged(bytes32 indexed dataKey, bytes dataValue)",
  "event Executed(uint256 indexed operationType, address indexed target, uint256 value, bytes4 indexed selector)",
  "event ContractCreated(uint256 indexed operationType, address indexed contractAddress, uint256 value, bytes32 indexed salt)",
  // LSP14
  "event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner)",
  "event OwnershipTransferred(address indexed previousOwner, address indexed newOwner)",
  "event RenounceOwnershipStarted()",
  "event OwnershipRenounced()",
  // LSP0 / LSP1 / LSP6
  "event UniversalReceiver(address indexed from, uint256 indexed value, bytes32 indexed typeId, bytes receivedData, bytes returnedValue)",
  "event PermissionsVerified(address indexed signer, uint256 indexed value, bytes4 indexed selector)",
  // LSP26
  "event Follow(address follower, address addr)",
  "event Unfollow(address unfollower, address addr)",
  // LSP23
  "event DeployedERC1167Proxies(address indexed primaryContract, address indexed secondaryContract, (bytes32 salt, uint256 fundingAmount, address implementationContract, bytes initializationCalldata) primaryContractDeploymentInit, (uint256 fundingAmount, address implementationContract, bytes initializationCalldata, bool addPrimaryContractAddress, bytes extraInitializationParams) secondaryContractDeploymentInit, address postDeploymentModule, bytes postDeploymentModuleCalldata)",
  // ERC-4337 EntryPoint v0.6, WETH
  "event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)",
  "event Deposited(address indexed account, uint256 totalDeposit)",
  "event Withdrawn(address indexed account, address withdrawAddress, uint256 amount)",
  "event BeforeExecution()",
  "event Deposit(address indexed dst, uint256 wad)",
  "event Withdrawal(address indexed src, uint256 wad)",
]);
// events whose name the first ABI already uses with other argument types (viem's parseAbi keeps one per ABI here for clarity)
const LSP7_EVENTS = parseAbi([
  "event Transfer(address indexed operator, address indexed from, address indexed to, uint256 amount, bool force, bytes data)",
  "event OperatorAuthorizationChanged(address indexed operator, address indexed tokenOwner, uint256 indexed amount, bytes operatorNotificationData)",
  "event OperatorRevoked(address indexed operator, address indexed tokenOwner, bool indexed notified, bytes operatorNotificationData)",
]);
const LSP8_EVENTS = parseAbi([
  "event Transfer(address operator, address indexed from, address indexed to, bytes32 indexed tokenId, bool force, bytes data)",
  "event OperatorAuthorizationChanged(address indexed operator, address indexed tokenOwner, bytes32 indexed tokenId, bytes operatorNotificationData)",
  "event OperatorRevoked(address indexed operator, address indexed tokenOwner, bytes32 indexed tokenId, bool notified, bytes operatorNotificationData)",
]);
const NFT_EVENTS = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
  "event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId)",
]);

type Family = "base" | "lsp7" | "lsp8" | "nft";
const BY_TOPIC = new Map<string, { abi: Abi; family: Family }[]>();
for (const [abi, family] of [[EVENTS, "base"], [LSP7_EVENTS, "lsp7"], [LSP8_EVENTS, "lsp8"], [NFT_EVENTS, "nft"]] as const) {
  for (const item of abi as readonly AbiEvent[]) {
    const t = toEventSelector(item).toLowerCase();
    BY_TOPIC.set(t, [...(BY_TOPIC.get(t) ?? []), { abi: [item] as Abi, family }]);
  }
}

const PLUMBING: Record<string, string> = {
  Executed: "the profile ran a call",
  PermissionsVerified: "the Key Manager checked the key's permissions",
  UniversalReceiver: "a receiver was notified",
  UserOperationEvent: "a gasless operation was processed",
  Deposited: "a gas deposit was topped up",
  Withdrawn: "a gas deposit was withdrawn",
  BeforeExecution: "gasless operations started",
  DeployedERC1167Proxies: "the profile factory created a profile and its Key Manager",
  Deposit: "coins were wrapped",
  Withdrawal: "coins were unwrapped",
};

const ZERO = "0x0000000000000000000000000000000000000000";
/** LSP0 typeId of "value received" (keccak256("LSP0ValueReceived")), lsp/constants.ts TYPE_IDS. */
const VALUE_RECEIVED = TYPE_IDS.LSP0ValueReceived.toLowerCase();
const eq = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** A log of the shape a node returns (the simulation checks this before; a receipt's logs are checked here). */
const wellFormed = (log: RawLog): boolean =>
  !!log && typeof log.address === "string" && Array.isArray(log.topics) && log.topics.length <= 4 && log.topics.every((t) => typeof t === "string" && /^0x[0-9a-fA-F]{64}$/.test(t)) && typeof log.data === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(log.data);

function decode(log: RawLog): { name: string; args: Record<string, any>; family: Family } | undefined {
  if (!wellFormed(log)) return undefined;
  const topic0 = log.topics[0]?.toLowerCase();
  if (!topic0) return undefined;
  for (const c of BY_TOPIC.get(topic0) ?? []) {
    try {
      // strict: the number of indexed topics tells an ERC-20 Transfer from an ERC-721 one
      const d = decodeEventLog({ abi: c.abi, data: log.data as Hex, topics: log.topics as [Hex, ...Hex[]], strict: true });
      return { name: String(d.eventName), args: (d.args ?? {}) as Record<string, any>, family: c.family };
    } catch {}
  }
  return undefined;
}

/** "sent", "received" or neutral wording for a move, from the acting profile's point of view. */
function moveText(what: string, from: string, to: string, lookup: Lookup, past: boolean): string {
  const v = (present: string, done: string) => (past ? done : present);
  if (eq(from, lookup.profile)) return `${v("send", "sent")} ${what} from my profile to ${who(to, lookup)}`;
  if (eq(to, lookup.profile)) return `my profile ${v("receives", "received")} ${what} from ${eq(from, ZERO) ? "a new mint" : who(from, lookup)}`;
  if (eq(from, lookup.signer)) return `${v("send", "sent")} ${what} from my key's gas money to ${who(to, lookup)}`;
  if (eq(from, ZERO)) return `${what} ${v("is", "was")} created for ${who(to, lookup)}`;
  if (eq(to, ZERO)) return `${what} of ${who(from, lookup)} ${v("is", "was")} burned`;
  return `${what} ${v("moves", "moved")} from ${who(from, lookup)} to ${who(to, lookup)}`;
}

/**
 * The state changes of a list of logs, in log order, followed by the acting profile's net balance change per asset.
 * `past` words them as done (a receipt) instead of planned (a simulation).
 */
export function stateChangesFromLogs(logs: readonly RawLog[], lookup: Lookup, past = false): StateChange[] {
  const out: StateChange[] = [];
  const net = new Map<string, bigint>(); // asset ("native" or token) → the profile's net change
  const bump = (asset: string, from: string, to: string, amount: bigint) => {
    if (!lookup.profile) return;
    if (eq(from, lookup.profile)) net.set(asset, (net.get(asset) ?? 0n) - amount);
    if (eq(to, lookup.profile)) net.set(asset, (net.get(asset) ?? 0n) + amount);
  };
  const v = (present: string, done: string) => (past ? done : present);
  // A receipt has no transfer logs for native coin (only a simulation with traceTransfers has): there the moves are
  // read from the accounts' own events, ERC725X Executed (value out) and LSP0 UniversalReceiver (value received).
  const traced = logs.some((l) => eq(l.address, NATIVE_LOG_ADDRESS));
  // One move can show twice: as the sender's Executed and as the receiver's "value received" notification. Each
  // pairs with one event of the other side at most, so two sends of the same amount in one batch stay two moves.
  const unpaired = new Map<string, { sent: number; received: number }>();
  const nativeMove = (from: string, to: string, amount: bigint, side: "sent" | "received") => {
    if (traced || amount === 0n) return;
    const key = `${from.toLowerCase()}|${to.toLowerCase()}|${amount}`;
    const p = unpaired.get(key) ?? { sent: 0, received: 0 };
    unpaired.set(key, p);
    const other = side === "sent" ? "received" : "sent";
    if (p[other] > 0) {
      p[other]--; // the same move, already listed from the other side
      return;
    }
    p[side]++;
    bump("native", from, to, amount);
    out.push({ kind: "native", from: getAddress(from), to: getAddress(to), amount: amount.toString(), text: moveText(nativeAmount(amount, lookup), from, to, lookup, past) });
  };

  for (const log of logs) {
    let address: Address;
    try {
      address = getAddress(log.address);
    } catch {
      // not even an address: still an event that happened and that the skill can't read (never hidden)
      out.push({ kind: "unknown", address: ZERO as Address, text: "an event the skill can't read, from a contract it can't name" });
      continue;
    }
    const d = decode(log);
    if (!d) {
      const topic0 = wellFormed(log) ? log.topics[0] : undefined;
      out.push({ kind: "unknown", address, ...(topic0 ? { topic0: topic0 as Hex } : {}), text: `an event the skill can't read, from ${who(address, lookup)}` });
      continue;
    }
    const a = d.args;
    const native = eq(address, NATIVE_LOG_ADDRESS);
    const std = (fallback: string) => lookup.tokens[address.toLowerCase()]?.standard ?? fallback;
    switch (d.name) {
      case "Transfer": {
        if (d.family === "base" && native) {
          bump("native", a.from, a.to, a.value);
          out.push({ kind: "native", from: getAddress(a.from), to: getAddress(a.to), amount: a.value.toString(), text: moveText(nativeAmount(a.value, lookup), a.from, a.to, lookup, past) });
        } else if (d.family === "base" || d.family === "lsp7") {
          const amount: bigint = d.family === "lsp7" ? a.amount : a.value;
          bump(address.toLowerCase(), a.from, a.to, amount);
          out.push({ kind: "token", token: address, standard: std(d.family === "lsp7" ? "LSP7" : "ERC20"), from: getAddress(a.from), to: getAddress(a.to), amount: amount.toString(), text: moveText(tokenAmount(address, amount, lookup), a.from, a.to, lookup, past) });
        } else {
          const id = d.family === "lsp8" ? String(a.tokenId) : (a.tokenId as bigint).toString();
          bump(address.toLowerCase(), a.from, a.to, 1n);
          out.push({ kind: "token", token: address, standard: std(d.family === "lsp8" ? "LSP8" : "ERC721"), from: getAddress(a.from), to: getAddress(a.to), tokenId: id, text: moveText(`the NFT ${shortId(id)} of ${tokenName(address, lookup)}`, a.from, a.to, lookup, past) });
        }
        break;
      }
      case "TransferSingle":
      case "TransferBatch": {
        const total: bigint = d.name === "TransferSingle" ? a.value : (a.values as bigint[]).reduce((t, x) => t + x, 0n);
        bump(address.toLowerCase(), a.from, a.to, total);
        out.push({ kind: "token", token: address, standard: "ERC1155", from: getAddress(a.from), to: getAddress(a.to), amount: total.toString(), text: moveText(`${total} ${total === 1n ? "item" : "items"} of ${tokenName(address, lookup)}`, a.from, a.to, lookup, past) });
        break;
      }
      case "Approval": {
        if (d.family === "nft") {
          const revoked = eq(a.approved, ZERO);
          out.push({ kind: "approval", token: address, standard: std("ERC721"), owner: getAddress(a.owner), spender: getAddress(a.approved), tokenId: (a.tokenId as bigint).toString(), unlimited: false, revoked, text: revoked ? `nobody else may move the NFT ${shortId(String(a.tokenId))} of ${tokenName(address, lookup)} any more` : `${who(a.approved, lookup)} ${v("may", "may now")} move the NFT ${shortId(String(a.tokenId))} of ${tokenName(address, lookup)} out of ${who(a.owner, lookup)}` });
        } else out.push(approval(address, std("ERC20"), a.owner, a.spender, a.value, lookup));
        break;
      }
      case "OperatorAuthorizationChanged": {
        if (d.family === "lsp7") out.push(approval(address, std("LSP7"), a.tokenOwner, a.operator, a.amount, lookup));
        else out.push({ kind: "approval", token: address, standard: std("LSP8"), owner: getAddress(a.tokenOwner), spender: getAddress(a.operator), tokenId: String(a.tokenId), unlimited: false, revoked: false, text: `${who(a.operator, lookup)} may move the NFT ${shortId(String(a.tokenId))} of ${tokenName(address, lookup)} out of ${who(a.tokenOwner, lookup)}` });
        break;
      }
      case "OperatorRevoked":
        out.push({ kind: "approval", token: address, standard: std(d.family === "lsp8" ? "LSP8" : "LSP7"), owner: getAddress(a.tokenOwner), spender: getAddress(a.operator), ...(d.family === "lsp8" ? { tokenId: String(a.tokenId) } : { amount: "0" }), unlimited: false, revoked: true, text: `${who(a.operator, lookup)} may no longer move ${d.family === "lsp8" ? `the NFT ${shortId(String(a.tokenId))} of ` : ""}${tokenName(address, lookup)} out of ${who(a.tokenOwner, lookup)}` });
        break;
      case "ApprovalForAll":
        out.push({ kind: "approval", token: address, standard: std("ERC721"), owner: getAddress(a.owner), spender: getAddress(a.operator), unlimited: !!a.approved, revoked: !a.approved, all: true, text: a.approved ? `${who(a.operator, lookup)} may move EVERY item of ${tokenName(address, lookup)} out of ${who(a.owner, lookup)}, now and later, until it is taken back` : `${who(a.operator, lookup)} may no longer move items of ${tokenName(address, lookup)} out of ${who(a.owner, lookup)}` });
        break;
      case "DataChanged": {
        const info = describeDataKey(a.dataKey);
        const value = a.dataValue as Hex;
        const cleared = !value || value === "0x";
        const on = eq(address, lookup.profile) ? "" : ` on ${who(address, lookup)}`;
        out.push({ kind: "data", contract: address, key: a.dataKey, value, ...(info.schemaName ? { keyName: info.schemaName } : {}), label: info.label, class: info.class, text: `${cleared ? v("clear", "cleared") : v("change", "changed")} ${info.label}${on}` });
        break;
      }
      case "OwnershipTransferStarted":
        out.push({ kind: "ownership", contract: address, step: "transfer-started", from: getAddress(a.previousOwner), to: getAddress(a.newOwner), text: `ownership of ${who(address, lookup)} ${v("starts", "started")} moving to ${who(a.newOwner, lookup)} (it becomes the owner once it accepts)` });
        break;
      case "OwnershipTransferred":
        out.push({ kind: "ownership", contract: address, step: "transferred", from: getAddress(a.previousOwner), to: getAddress(a.newOwner), text: eq(a.previousOwner, ZERO) ? `${who(address, lookup)} ${v("gets", "got")} its first owner, ${who(a.newOwner, lookup)}` : `${who(a.newOwner, lookup)} ${v("becomes", "became")} the owner of ${who(address, lookup)}` });
        break;
      case "RenounceOwnershipStarted":
        out.push({ kind: "ownership", contract: address, step: "renounce-started", text: `the countdown to remove the owner of ${who(address, lookup)} ${v("starts", "started")}` });
        break;
      case "OwnershipRenounced":
        out.push({ kind: "ownership", contract: address, step: "renounced", text: `${who(address, lookup)} ${v("loses", "lost")} its owner for good` });
        break;
      case "ContractCreated":
        out.push({ kind: "deploy", address: getAddress(a.contractAddress), by: address, text: `a new contract ${v("is", "was")} created at ${shortAddress(getAddress(a.contractAddress))}` });
        break;
      case "DeployedERC1167Proxies":
        out.push({ kind: "deploy", address: getAddress(a.primaryContract), by: address, text: `a new profile ${v("is", "was")} created at ${shortAddress(getAddress(a.primaryContract))}, with its Key Manager at ${shortAddress(getAddress(a.secondaryContract))}` });
        break;
      case "Follow":
      case "Unfollow": {
        const follower = d.name === "Follow" ? a.follower : a.unfollower;
        out.push({ kind: "social", action: d.name === "Follow" ? "follow" : "unfollow", who: getAddress(follower), target: getAddress(a.addr), text: `${who(follower, lookup)} ${d.name === "Follow" ? v("follows", "followed") : v("unfollows", "unfollowed")} ${who(a.addr, lookup)}` });
        break;
      }
      default:
        // CALL (0) with value: the account sent coins to the target; a value-received notification: it got them
        if (d.name === "Executed" && a.operationType === 0n) nativeMove(address, a.target, a.value, "sent");
        if (d.name === "UniversalReceiver" && String(a.typeId).toLowerCase() === VALUE_RECEIVED) nativeMove(a.from, address, a.value, "received");
        out.push({ kind: "plumbing", address, event: d.name, text: PLUMBING[d.name] ?? d.name });
    }
  }

  for (const [asset, delta] of net) {
    if (delta === 0n || !lookup.profile) continue;
    const abs = delta < 0n ? -delta : delta;
    const what = asset === "native" ? nativeAmount(abs, lookup) : tokenAmount(asset, abs, lookup);
    out.push({ kind: "balance", account: lookup.profile, asset: asset === "native" ? "native" : getAddress(asset), delta: delta.toString(), text: `in total my profile ${delta < 0n ? v("ends up with", "ended up with") : v("gains", "gained")} ${what}${delta < 0n ? " less" : ""}` });
  }
  return out;
}

const shortId = (id: string) => (/^0x[0-9a-fA-F]{64}$/.test(id) ? (BigInt(id) < 1_000_000_000n ? `#${BigInt(id)}` : `${id.slice(0, 10)}…`) : `#${id}`);

function approval(token: Address, standard: string, owner: string, spender: string, amount: bigint, lookup: Lookup): StateChange {
  const unlimited = amount >= UNLIMITED;
  const revoked = amount === 0n;
  const text = revoked
    ? `${who(spender, lookup)} may no longer take ${tokenName(token, lookup)} out of ${who(owner, lookup)}`
    : unlimited
      ? `${who(spender, lookup)} may take an UNLIMITED amount of ${tokenName(token, lookup)} out of ${who(owner, lookup)}: everything there now and everything that arrives later, until it is taken back`
      : `${who(spender, lookup)} may take up to ${tokenAmount(token, amount, lookup)} out of ${who(owner, lookup)}`;
  return { kind: "approval", token, standard, owner: getAddress(owner), spender: getAddress(spender), amount: amount.toString(), unlimited, revoked, text };
}

/** The token contracts a list of logs talks about (to look their symbol and decimals up before wording amounts). */
export function tokensInLogs(logs: readonly RawLog[]): Address[] {
  const out = new Set<string>();
  for (const log of logs) {
    const d = decode(log);
    if (!d || eq(log.address, NATIVE_LOG_ADDRESS)) continue;
    if (["Transfer", "Approval", "ApprovalForAll", "OperatorAuthorizationChanged", "OperatorRevoked", "TransferSingle", "TransferBatch"].includes(d.name)) out.add(getAddress(log.address));
  }
  return [...out] as Address[];
}

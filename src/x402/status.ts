import { createHmac, randomBytes } from "node:crypto";
import { join } from "node:path";
import { encodeEventTopics, isAddress, parseAbi, toHex, type Address, type Hex } from "viem";
import { UpError } from "../core/errors.ts";
import { isJsonObject, readJsonStrict, writeJson } from "../core/home.ts";
import type { VerbContext } from "../core/types.ts";
import { assertRpcChainId, read } from "../lsp/read.ts";
import { usdc, type Offer } from "./protocol.ts";

const abi = parseAbi([
  "function authorizationState(address,bytes32) view returns (bool)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

type Terms = Pick<Offer, "chainId" | "asset" | "payTo" | "amount">;

// PAYMENT-RESPONSE alone is the seller's assertion. Check USDC's receipt for this specific
// authorization and transfer. No receipt yet (an RPC behind the facilitator) is "unknown".
export async function receiptState(ctx: VerbContext, offer: Terms, profile: Address, nonce: Hex, tx: Hex): Promise<"confirmed" | "mismatch" | "unknown"> {
  type Log = { address: string; topics: string[]; data: string; removed?: boolean };
  type Receipt = { status: string; transactionHash: string; logs: Log[] };
  const receipt = await ctx.rpc.request<Receipt | null>(offer.chainId, "eth_getTransactionReceipt", [tx]);
  if (!receipt) return "unknown";
  if (receipt.status !== "0x1" || receipt.transactionHash.toLowerCase() !== tx.toLowerCase()) return "mismatch";
  const has = (topics: readonly unknown[], data: Hex) => receipt.logs.some((l) =>
    !l.removed && l.address.toLowerCase() === offer.asset.toLowerCase() && l.data.toLowerCase() === data &&
    l.topics.length === topics.length && l.topics.every((t, i) => t.toLowerCase() === topics[i]));
  return has(encodeEventTopics({ abi, eventName: "AuthorizationUsed", args: { authorizer: profile, nonce } }), "0x") &&
    has(encodeEventTopics({ abi, eventName: "Transfer", args: { from: profile, to: offer.payTo } }), toHex(BigInt(offer.amount), { size: 32 }))
    ? "confirmed" : "mismatch";
}

export async function confirmed(ctx: VerbContext, offer: Terms, profile: Address, nonce: Hex, tx: Hex) {
  return (await receiptState(ctx, offer, profile, nonce, tx)) === "confirmed";
}

// The resource index uses an HMAC of the full URL under a random local key ($UP_HOME/x402/resource-key.json),
// never a plain hash: neither a guessable URL nor a short redacted value can be recovered from these files.
// The key is created only when a payment is reserved; without it there is no earlier attempt to find.
export async function resourceKey(home: string, url: string, create = false): Promise<string | undefined> {
  const file = join(home, "x402", "resource-key.json");
  let key = await readJsonStrict<unknown>(file, undefined);
  if (key === undefined) {
    if (!create) return undefined;
    key = randomBytes(32).toString("hex");
    await writeJson(file, key);
  }
  if (typeof key !== "string" || !/^[0-9a-f]{64}$/.test(key)) throw new UpError("POLICY_DENIED", "invalid x402 resource key, check the local payment history");
  return createHmac("sha256", Buffer.from(key, "hex")).update(url).digest("hex");
}

// Do not store headers, signatures, approval text, URLs, response content or raw errors here.
const deliveries = ["not-sent", "unknown", "http-error", "oversize", "interrupted", "invalid-utf8", "storage-error", "delivered"] as const;
export type Attempt = Terms & {
  profile: Address; nonce: Hex; validBefore: string; resourceKey: string;
  fromBlock: Hex; transaction?: Hex; status?: number;
  delivery: typeof deliveries[number]; settlement: "confirmed" | "pending" | "unknown";
};
const bytes32 = (s: unknown): s is Hex => typeof s === "string" && /^0x[0-9a-f]{64}$/i.test(s);
const folder = (home: string, chainId: number) => join(home, "x402", String(chainId));
const index = (profile: Address, hash: string) => profile.toLowerCase() + "-" + hash + ".json";

export async function saveAttempt(home: string, a: Attempt, first = false) {
  const dir = folder(home, a.chainId);
  await writeJson(join(dir, a.nonce + ".json"), a);
  if (first) {
    await writeJson(join(dir, index(a.profile, a.resourceKey)), a.nonce);
    await writeJson(join(dir, "latest.json"), a.nonce);
  }
}

async function loadAttempt(home: string, chainId: number, nonce: unknown): Promise<Attempt> {
  const invalid = new UpError("BAD_ARGS", "missing or invalid local x402 authorization record");
  if (!bytes32(nonce)) throw invalid;
  const a = await readJsonStrict<unknown>(join(folder(home, chainId), nonce.toLowerCase() + ".json"), null);
  if (!isJsonObject(a) || a.chainId !== chainId || a.nonce !== nonce.toLowerCase() || a.asset !== usdc(chainId).asset ||
      typeof a.profile !== "string" || !isAddress(a.profile) || typeof a.payTo !== "string" || !isAddress(a.payTo) ||
      typeof a.amount !== "string" || !/^[1-9][0-9]{0,77}$/.test(a.amount) ||
      typeof a.validBefore !== "string" || !/^\d{1,15}$/.test(a.validBefore) ||
      typeof a.resourceKey !== "string" || !/^[a-f0-9]{64}$/.test(a.resourceKey) ||
      typeof a.fromBlock !== "string" || !/^0x[0-9a-f]{1,16}$/i.test(a.fromBlock) ||
      (a.transaction !== undefined && !bytes32(a.transaction)) ||
      (a.status !== undefined && !Number.isInteger(a.status)) ||
      !deliveries.some(v => v === a.delivery) || !["confirmed", "pending", "unknown"].some(v => v === a.settlement)) throw invalid;
  return a as Attempt;
}

/** The last attempt for this resource unless it was both delivered and confirmed on chain. */
export async function previousAttempt(home: string, chainId: number, profile: Address, hash: string): Promise<Attempt | undefined> {
  const nonce = await readJsonStrict<unknown>(join(folder(home, chainId), index(profile, hash)), undefined);
  if (nonce === undefined) return;
  const a = await loadAttempt(home, chainId, nonce);
  if (a.profile !== profile || a.resourceKey !== hash) throw new UpError("POLICY_DENIED", "invalid x402 resource history");
  if (a.settlement !== "confirmed" || a.delivery !== "delivered") return a;
}

// A lost HTTP response can still be reconciled using the indexed nonce. Limit the
// log query to the authorization window with a generous margin on Base (2 s blocks).
async function findTransfer(ctx: VerbContext, a: Attempt) {
  const topics = encodeEventTopics({ abi, eventName: "AuthorizationUsed", args: { authorizer: a.profile, nonce: a.nonce } });
  const head = BigInt(await ctx.rpc.request<Hex>(a.chainId, "eth_blockNumber", []));
  const end = BigInt(a.fromBlock) + 600n;
  const logs = await ctx.rpc.request<{ transactionHash: Hex; removed?: boolean }[]>(a.chainId, "eth_getLogs", [{
    address: a.asset, fromBlock: a.fromBlock, toBlock: toHex(head < end ? head : end), topics,
  }]);
  const match = logs.find(l => !l.removed && bytes32(l.transactionHash));
  return match?.transactionHash;
}

/**
 * The read-only on-chain check behind x402 status (also used by pay for an earlier delivered purchase): the
 * transaction that carried exactly this authorization and transfer, found by the saved hash or by the nonce in
 * a bounded log search, or undefined. It never signs, never contacts the seller and never writes.
 */
export async function settledTransaction(ctx: VerbContext, a: Attempt): Promise<Hex | undefined> {
  const check = (hash: Hex) => confirmed(ctx, a, a.profile, a.nonce, hash).catch(() => false);
  if (a.transaction && await check(a.transaction)) return a.transaction;
  const recovered = await findTransfer(ctx, a).catch(() => undefined);
  return recovered && await check(recovered) ? recovered : undefined;
}

export async function status(ctx: VerbContext, args: Record<string, string>) {
  if (!args.chain) throw new UpError("BAD_ARGS", "select --chain explicitly");
  const chainId = ctx.chainId(args.chain);
  usdc(chainId);
  const nonce = args.nonce ?? await readJsonStrict<unknown>(join(folder(ctx.home, chainId), "latest.json"), null);
  const a = await loadAttempt(ctx.home, chainId, nonce);
  await assertRpcChainId(ctx, chainId);
  const found = await settledTransaction(ctx, a);
  const settled = !!found;
  const tx = found ?? a.transaction;
  // authorizationState is also true for cancellations. It cannot prove a transfer.
  const usedOrCanceled = settled || await read<boolean>(ctx, chainId, a.asset, abi, "authorizationState", [a.profile, a.nonce]).catch(() => null);
  return {
    data: { chainId, profile: a.profile, nonce: a.nonce, asset: a.asset, payTo: a.payTo, amount: a.amount,
      validBefore: a.validBefore, transaction: tx ?? null, status: a.status, delivery: a.delivery,
      usedOrCanceled, settlement: settled ? "confirmed" : a.settlement === "pending" ? "pending" : "unknown" },
    warnings: settled && a.delivery === "delivered" ? [] : ["Do not retry automatically. Check payment and delivery separately."],
  };
}

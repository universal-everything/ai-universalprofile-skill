// x402 v2 exact/EVM, EIP-3009 only. The server supplies prices, never arbitrary typed data.
// https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_evm.md
import { randomBytes } from "node:crypto";
import { getAddress, isAddress, maxUint256, zeroAddress, type Address, type Hex } from "viem";
import { UpError } from "../core/errors.ts";
import { isJsonObject } from "../core/home.ts";
import { safeEcho } from "../core/safe-text.ts";
import { displayUrl } from "./http.ts";

/** The resource URL a seller declared, safe to repeat: parsed, credentials and long hex runs hidden, length capped. */
function declared(value: unknown): string {
  if (typeof value !== "string" || value.length > 4096 || !URL.canParse(value)) return "<missing or invalid URL>";
  const u = new URL(value);
  if (u.protocol !== "https:" && u.protocol !== "http:") return "<missing or invalid URL>";
  u.username = u.password = u.hash = "";
  return safeEcho(displayUrl(u.href).text, 300);
}

// Circle native deployments and x402 defaultAssets.ts. The domain names differ.
export function usdc(chainId: number) {
  if (chainId === 8453) return { asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", name: "USD Coin" } as const;
  if (chainId === 84532) return { asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", name: "USDC" } as const;
  throw new UpError("NOT_SUPPORTED", "x402 pay supports native USDC on Base (8453) or Base Sepolia (84532) only");
}

export function units(value: unknown): bigint {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,71})(\.[0-9]{1,6})?$/.test(value)) {
    throw new UpError("BAD_ARGS", "use a USDC decimal string with at most six fractional digits");
  }
  const [whole, fraction = ""] = value.split(".");
  const n = BigInt(whole + fraction.padEnd(6, "0"));
  if (n > maxUint256) throw new UpError("BAD_ARGS", "USDC amount exceeds uint256");
  return n;
}

function decode(header: string | undefined) {
  try {
    if (!header || header.length > 16_384 || !/^[A-Za-z0-9+/]+={0,2}$/.test(header)) throw new Error();
    const bytes = Buffer.from(header, "base64");
    if (bytes.toString("base64") !== header) throw new Error();
    const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (isJsonObject(data)) return data;
  } catch { /* never repeat a peer's raw headers */ }
  throw new UpError("BAD_ARGS", "missing or malformed x402 response header");
}

export function selectOffer(header: string | undefined, url: string, chainId: number) {
  const { asset, name } = usdc(chainId);
  const challenge = decode(header);
  if (challenge.x402Version !== 2 || !Array.isArray(challenge.accepts) || !isJsonObject(challenge.resource)) {
    throw new UpError("BAD_ARGS", "expected an x402 v2 challenge for this exact URL");
  }
  // Stricter than the spec on purpose: the signature must pay for the URL that was requested.
  if (challenge.resource.url !== url) {
    const theirs = declared(challenge.resource.url);
    throw new UpError("BAD_ARGS", `the seller's challenge is for a different resource URL: ${theirs}`, {
      hint: "if that is the same resource, run the command again with exactly that URL (and a new preview if it needs the human)",
      details: { declaredUrl: theirs },
    });
  }
  // This client knows how to complete the ID extension. Never sign a request whose
  // other extension semantics (including required fields) we cannot validate.
  const extensions = challenge.extensions === undefined ? {} : challenge.extensions;
  if (!isJsonObject(extensions) || Object.keys(extensions).some(k => k !== "payment-identifier")) {
    throw new UpError("NOT_SUPPORTED", "unsupported x402 extension, no payment authorized");
  }
  const declaration = extensions["payment-identifier"];
  let identifier;
  if (declaration !== undefined) {
    if (!isJsonObject(declaration) || !isJsonObject(declaration.info) ||
        typeof declaration.info.required !== "boolean" || "id" in declaration.info ||
        (declaration.schema !== undefined && !isJsonObject(declaration.schema))) {
      throw new UpError("BAD_ARGS", "invalid payment-identifier declaration");
    }
    identifier = { ...declaration, info: declaration.info };
  }
  for (const offer of challenge.accepts) {
    if (!isJsonObject(offer) || offer.scheme !== "exact" || offer.network !== `eip155:${chainId}` ||
        typeof offer.asset !== "string" || offer.asset.toLowerCase() !== asset.toLowerCase()) continue;
    const { extra, amount, payTo, maxTimeoutSeconds } = offer;
    if (!isJsonObject(extra) || extra.name !== name || extra.version !== "2" ||
        (extra.assetTransferMethod !== undefined && extra.assetTransferMethod !== "eip3009")) continue;
    if (typeof amount !== "string" || !/^[1-9][0-9]{0,77}$/.test(amount) || BigInt(amount) > maxUint256 ||
        typeof payTo !== "string" || !isAddress(payTo) || payTo === zeroAddress ||
        typeof maxTimeoutSeconds !== "number" || !Number.isSafeInteger(maxTimeoutSeconds) || maxTimeoutSeconds < 10) {
      throw new UpError("BAD_ARGS", "invalid payment amount, recipient or timeout");
    }
    // Preserve the requirements for wire equality. Only validated fields enter the signature.
    return { accepted: offer, identifier, amount, payTo: getAddress(payTo), timeout: Math.min(maxTimeoutSeconds, 300), asset, name, chainId };
  }
  throw new UpError("NOT_SUPPORTED", "no exact EIP-3009 offer for the selected network's native USDC");
}

export type Offer = ReturnType<typeof selectOffer>;

export function authorization(offer: Offer, profile: Address, now: number) {
  const nonce: Hex = `0x${randomBytes(32).toString("hex")}`;
  return {
    domain: { name: offer.name, version: "2", chainId: offer.chainId, verifyingContract: offer.asset },
    primaryType: "TransferWithAuthorization",
    types: { TransferWithAuthorization: [
      { name: "from", type: "address" }, { name: "to", type: "address" },
      { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
    ] },
    message: { from: profile, to: offer.payTo, value: BigInt(offer.amount), validAfter: 0n, validBefore: BigInt(now + offer.timeout), nonce },
  } as const;
}

export function settlement(header: string | undefined, offer: Offer, payer: Address) {
  const r = decode(header);
  const pending = r.success === false && r.errorReason === "settlement_pending";
  if ((!pending && r.success !== true) || r.network !== offer.accepted.network ||
      (r.payer !== undefined && (typeof r.payer !== "string" || r.payer.toLowerCase() !== payer.toLowerCase())) ||
      (r.amount !== undefined && r.amount !== offer.amount) ||
      typeof r.transaction !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(r.transaction)) {
    throw new UpError("TX_FAILED", "invalid x402 settlement response");
  }
  return { transaction: r.transaction as Hex, pending };
}

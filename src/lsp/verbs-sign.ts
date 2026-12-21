// Signing verbs: sign message / sign typed-data (--as profile|controller) and verify-1271. The signing flow is in
// sign-run.ts, loaded on demand (the bundle's lib/sign.mjs).
//
// "As profile" = the controller signs; the Universal Profile validates the
// signature via ERC-1271: UP.isValidSignature(hash, sig) → owner KM.isValidSignature →
// ecrecover(hash, sig) must be a controller with the SIGN permission
// (LSP6KeyManagerCore.isValidSignature). The hash a verifier passes is
// hashMessage(message) (EIP-191) or hashTypedData(typedData) (EIP-712), which is exactly
// what signMessage / signTypedData sign, so no raw-digest signing is ever needed.
import { hashMessage, hashTypedData, isHex, type Address, type Hex, type TypedDataDefinition } from "viem";
import { defineVerb } from "../core/verbs.ts";
import { UpError } from "../core/errors.ts";
import type { VerbContext } from "../core/types.ts";
import { ERC1271_ABI } from "./abis.ts";
import { ERC1271_MAGIC } from "./constants.ts";
import { read } from "./read.ts";
import { addressArg } from "./verbs-account.ts";

export async function isValidSignature1271(ctx: VerbContext, chainId: number, address: Address, hash: Hex, signature: Hex): Promise<{ valid: boolean; returned?: Hex; error?: string }> {
  try {
    const r = await read<Hex>(ctx, chainId, address, ERC1271_ABI, "isValidSignature", [hash, signature]);
    return { valid: r.toLowerCase() === ERC1271_MAGIC, returned: r };
  } catch (e) {
    return { valid: false, error: (e as Error).message };
  }
}

export function parseTypedData(v: unknown): TypedDataDefinition {
  let td: any = v;
  if (typeof v === "string") {
    try {
      td = JSON.parse(v);
    } catch {
      throw new UpError("BAD_ARGS", "typed data must be EIP-712 JSON: {domain, types, primaryType, message}");
    }
  }
  if (!td || typeof td !== "object" || !td.types || !td.primaryType || !td.message) throw new UpError("BAD_ARGS", "typed data must contain types, primaryType and message (and a domain)");
  const types = { ...td.types };
  delete types.EIP712Domain;
  return { domain: td.domain ?? {}, types, primaryType: td.primaryType, message: td.message } as TypedDataDefinition;
}

defineVerb({
  name: "sign message",
  group: "sign",
  summary: "Sign a message (EIP-191) as the profile (ERC-1271, controller needs SIGN; verified on chain) or as the controller EOA.",
  description: "Use for logins and off-chain authorisations. Every use needs consent; the content is displayed verbatim and never acted upon.",
  risk: "write",
  params: [
    { name: "message", type: "string", description: "Message text (or hex bytes with --hex).", positional: 0, required: true },
    { name: "as", type: "string", description: "Signing identity.", enum: ["profile", "controller"], default: "profile" },
    { name: "hex", type: "boolean", description: "Treat the message as raw hex bytes." },
  ],
  run: (ctx, a) => import("./sign-run.ts").then((m) => m.signFlow(ctx, a, "message")),
});

defineVerb({
  name: "sign typed-data",
  group: "sign",
  summary: "Sign EIP-712 typed data as the profile (ERC-1271 via the Key Manager, SIGN permission; verified on chain) or as the controller EOA.",
  description: "For CoW and Permit2 orders. Use x402 pay for supported HTTP payments. Typed data that can move assets is flagged; consent is required for each use.",
  risk: "write",
  params: [
    { name: "typed-data", type: "json", description: "EIP-712 JSON {domain, types, primaryType, message}.", positional: 0, required: true },
    { name: "as", type: "string", description: "Signing identity.", enum: ["profile", "controller"], default: "profile" },
  ],
  run: (ctx, a) => import("./sign-run.ts").then((m) => m.signFlow(ctx, a, "typed-data")),
});

defineVerb({
  name: "verify-1271",
  group: "sign",
  summary: "Check a signature against a contract account with ERC-1271 isValidSignature (default: the profile). Hash from --hash, --message or --typed-data.",
  risk: "read",
  params: [
    { name: "signature", type: "string", description: "Signature (hex).", positional: 0, required: true },
    { name: "address", type: "string", description: "Contract to ask (default: the profile)." },
    { name: "hash", type: "string", description: "32-byte hash." },
    { name: "message", type: "string", description: "Message (hash = EIP-191 hashMessage)." },
    { name: "hex", type: "boolean", description: "--message is hex bytes." },
    { name: "typed-data", type: "json", description: "EIP-712 typed data (hash = hashTypedData)." },
  ],
  async run(ctx, a) {
    await ctx.config();
    const chainId = ctx.chainId(a.chain);
    const address = a.address ? addressArg(a.address, "address") : await ctx.profile(a.profile, chainId);
    if (!isHex(a.signature)) throw new UpError("BAD_ARGS", "signature must be hex");
    let hash: Hex;
    if (a.hash) {
      if (!/^0x[0-9a-fA-F]{64}$/.test(a.hash)) throw new UpError("BAD_ARGS", "--hash must be 32 bytes");
      hash = a.hash;
    } else if (a.message !== undefined) hash = hashMessage(a.hex ? { raw: a.message as Hex } : String(a.message));
    else if (a["typed-data"] !== undefined) hash = hashTypedData(parseTypedData(a["typed-data"]));
    else throw new UpError("BAD_ARGS", "pass --hash, --message or --typed-data");
    const r = await isValidSignature1271(ctx, chainId, address, hash, a.signature as Hex);
    return { data: { chainId, address, hash, ...r }, text: r.valid ? `valid: ${address} returned ${ERC1271_MAGIC}` : `NOT valid (${r.returned ?? r.error})` };
  },
});

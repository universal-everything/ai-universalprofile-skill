// x402 settlement against Circle's real FiatToken v2.2 (native USDC) bytecode, read from Base mainnet into
// test/fixtures/fiattoken/. The implementation and its linked SignatureChecker library run at their Base
// addresses behind an EIP-1167 proxy at the canonical Base USDC address, initialised with the token's own
// initializers. A Universal Profile signs the EIP-3009 authorization exactly as `x402 pay` does (controller
// key, ERC-1271 through the Key Manager), and a separate account settles it, as a facilitator would.
import { beforeAll, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { domainSeparator, encodeFunctionData, hashTypedData, keccak256, parseAbi, parseEther, parseSignature, type Address, type Hex } from "viem";
import { getHarness, type Harness } from "./harness.ts";
import { testContext, testSigner } from "../support/context.ts";
import { deployProfileFor } from "../support/mock-relayer.ts";
import { authorization, usdc, type Offer } from "../../src/x402/protocol.ts";
import { confirmed } from "../../src/x402/run.ts";
import { isValidSignature1271 } from "../../src/lsp/verbs-sign.ts";

const fx = JSON.parse(readFileSync(join(import.meta.dirname, "..", "fixtures", "fiattoken", "FiatTokenV2_2.base.json"), "utf8"));
const token = usdc(8453).asset;
const abi = parseAbi([
  "function initialize(string,string,string,uint8,address,address,address,address)",
  "function initializeV2(string)",
  "function initializeV2_1(address)",
  "function initializeV2_2(address[],string)",
  "function configureMinter(address,uint256) returns (bool)",
  "function mint(address,uint256) returns (bool)",
  "function version() view returns (string)",
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function balanceOf(address) view returns (uint256)",
  "function authorizationState(address,bytes32) view returns (bool)",
  "function transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,bytes)",
  "function transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)",
]);
const payTo = "0x1111111111111111111111111111111111111111" as Address;
const agent = testSigner();
let h: Harness;
let admin: Address;
let facilitator: Address;
let profile: Address;
let unsigned: Address;
let offer: Offer;

const send = (from: Address, data: Hex) => h.sendFrom(from, token, data);
const view = async <T>(functionName: "balanceOf" | "authorizationState" | "DOMAIN_SEPARATOR" | "version", args: unknown[] = []) => {
  const { decodeFunctionResult } = await import("viem");
  const data = encodeFunctionData({ abi, functionName, args } as never);
  return decodeFunctionResult({ abi, functionName, data: await h.request<Hex>("eth_call", [{ to: token, data }, "latest"]) } as never) as T;
};
const settle = (a: ReturnType<typeof authorization>["message"], signature: Hex, vrs = false) => {
  const head = [a.from, a.to, a.value, a.validAfter, a.validBefore, a.nonce] as const;
  const { r, s, v } = parseSignature(signature);
  return send(facilitator, vrs
    ? encodeFunctionData({ abi, functionName: "transferWithAuthorization", args: [...head, Number(v), r, s] })
    : encodeFunctionData({ abi, functionName: "transferWithAuthorization", args: [...head, signature] }));
};

beforeAll(async () => {
  h = await getHarness();
  [admin, facilitator] = h.accounts;
  expect(keccak256(fx.implementation.code)).toBe(fx.implementation.keccak256);
  expect(keccak256(fx.signatureChecker.code)).toBe(fx.signatureChecker.keccak256);
  await h.request("hardhat_setCode", [fx.implementation.address, fx.implementation.code]);
  await h.request("hardhat_setCode", [fx.signatureChecker.address, fx.signatureChecker.code]);
  await h.request("hardhat_setCode", [token, `0x363d3d373d3d3d363d73${fx.implementation.address.slice(2)}5af43d82803e903d91602b57fd5bf3`]);
  const call = (functionName: string, args: unknown[]) => send(admin, encodeFunctionData({ abi, functionName, args } as never));
  await call("initialize", ["USD Coin", "USDC", "USD", 6, admin, admin, admin, admin]);
  await call("initializeV2", ["USD Coin"]);
  await call("initializeV2_1", [admin]);
  await call("initializeV2_2", [[], "USDC"]);
  await call("configureMinter", [admin, 10n ** 12n]);

  await h.fund(agent.address, parseEther("10"));
  const c = testContext(h.newHome(), agent, { approval: "deploy test profiles" });
  profile = (await deployProfileFor(c, agent, h.chainId)).profile;
  unsigned = (await deployProfileFor(c, agent, h.chainId, { permissions: 16n })).profile;
  for (const p of [profile, unsigned]) await call("mint", [p, 1_000_000n]);
  // The same terms `x402 pay` accepts from a Base seller; only the chain id is the local EVM's.
  offer = { accepted: {}, amount: "50000", payTo, timeout: 60, asset: token, name: "USD Coin", chainId: h.chainId } as unknown as Offer;
});

it("runs FiatToken v2.2 with the EIP-712 domain x402 pay signs for", async () => {
  expect(await view<string>("version")).toBe("2");
  expect(await view<Hex>("DOMAIN_SEPARATOR")).toBe(domainSeparator({ domain: authorization(offer, profile, 0).domain }));
});

it("settles a profile's ERC-1271 authorization through the bytes overload and confirms the real receipt", async () => {
  const ctx = testContext(h.newHome(), agent);
  const typed = authorization(offer, profile, Math.floor(Date.now() / 1000));
  const signature = await agent.signTypedData(typed);
  expect((await isValidSignature1271(ctx, h.chainId, profile, hashTypedData(typed), signature)).valid).toBe(true);
  const before = await view<bigint>("balanceOf", [payTo]);
  const { hash } = await settle(typed.message, signature);
  expect(await view<bigint>("balanceOf", [payTo])).toBe(before + 50000n);
  expect(await view<boolean>("authorizationState", [profile, typed.message.nonce])).toBe(true);
  expect(await confirmed(ctx, offer, profile, typed.message.nonce, hash)).toBe(true);
  // a different nonce in the receipt check, and a replay of the same authorization, both fail
  expect(await confirmed(ctx, offer, profile, keccak256("0x01"), hash)).toBe(false);
  await expect(settle(typed.message, signature)).rejects.toThrow();
});

it("also settles through the (v,r,s) overload the reference facilitators use for 65-byte signatures", async () => {
  const ctx = testContext(h.newHome(), agent);
  const typed = authorization(offer, profile, Math.floor(Date.now() / 1000));
  const signature = await agent.signTypedData(typed);
  expect(signature.length).toBe(132);
  const { hash } = await settle(typed.message, signature, true);
  expect(await confirmed(ctx, offer, profile, typed.message.nonce, hash)).toBe(true);
});

it("rejects a signature from a key that is not a SIGN controller of the profile", async () => {
  const stranger = testSigner();
  const typed = authorization(offer, profile, Math.floor(Date.now() / 1000));
  await expect(settle(typed.message, await stranger.signTypedData(typed))).rejects.toThrow();
  const noSign = authorization(offer, unsigned, Math.floor(Date.now() / 1000));
  await expect(settle(noSign.message, await agent.signTypedData(noSign))).rejects.toThrow();
  await expect(settle(noSign.message, await agent.signTypedData(noSign), true)).rejects.toThrow();
  expect(await view<boolean>("authorizationState", [unsigned, noSign.message.nonce])).toBe(false);
  expect(await view<bigint>("balanceOf", [unsigned])).toBe(1_000_000n);
});

// LSP23 factory V2 on a local chain with the real V1 and V2 factories at their canonical addresses:
//  - a new profile is created through V2; the factory's own computeERC1167Addresses agrees; replaying it
//    where it already exists is accepted (its deployment event and pendingOwner check out);
//  - V1: a third party deploys the profile's V1 address first with initialization calldata that differs
//    only by trailing bytes. Every state check passes (owner = Key Manager, permissions, no pending owner),
//    yet the profile is refused: only the deployment event shows the difference;
//  - V2: the same attempt lands at another address, and the real profile is created as planned;
//  - a V1 record (also one written by 0.3.1, also without a stored factory) is deployed on a fresh chain
//    through the V1 factory, at the same address on two chains;
//  - writes on a chain where code sits at the profile's address but this agent never confirmed it stop
//    in the preflight until account deploy has checked and recorded it.
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAddress, keccak256, concat, encodeFunctionData, parseEther, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { getHarness, getSecondHarness, multiChainHome, type Harness } from "./harness.ts";
import { updateProfileRecord } from "../../src/core/profile-record.ts";
import { preflightProfileOnChain, readChainStatus } from "../../src/lsp/multichain.ts";
import { testContext, testSigner } from "../support/context.ts";
import { LSP } from "../../src/chain/registry.ts";
import { LSP23_ABI } from "../../src/lsp/abis.ts";
import { ALL_PERMISSIONS_HEX } from "../../src/lsp/constants.ts";
import { computeOnChain, deployFromManifest, loadManifest, manifestFromPlan, planDeployment, verifyDeployment, type DeploymentManifest } from "../../src/lsp/lsp23.ts";
import type { Signer, VerbContext } from "../../src/core/types.ts";

let h: Harness;
let h2: Harness;
let ctx: VerbContext;
let signer: Signer;
const approval = { approval: "human: approved for the LSP23 V2 chain test" };

beforeAll(async () => {
  h = await getHarness();
  h2 = await getSecondHarness();
  signer = testSigner(generatePrivateKey());
  ctx = testContext(multiChainHome([h, h2]), signer, approval);
  await h.fund(signer.address, parseEther("10"));
  await h2.fund(signer.address, parseEther("10"));
}, 240_000);

const manifest = (label: string, factory?: Address): DeploymentManifest => {
  const inputs = { salt: keccak256(toHex(`lsp23-v2-chain-${label}`)), controller: signer.address, permissions: ALL_PERMISSIONS_HEX, preset: "agent-owner", ...(factory ? { factory } : {}) };
  return manifestFromPlan(inputs, planDeployment(inputs));
};

/** The manifest's deployment sent by someone else, with 32 zero bytes appended to the profile's initialization calldata (same resulting state). */
async function squat(m: DeploymentManifest): Promise<void> {
  const p = m.plan;
  const data = encodeFunctionData({
    abi: LSP23_ABI,
    functionName: "deployERC1167Proxies",
    args: [{ ...p.primaryContractDeploymentInit, fundingAmount: 0n, initializationCalldata: concat([p.primaryContractDeploymentInit.initializationCalldata, ("0x" + "00".repeat(32)) as Hex]) }, { ...p.secondaryContractDeploymentInit, fundingAmount: 0n }, p.postDeploymentModule, p.postDeploymentModuleCalldata],
  });
  await h.sendFrom(h.accounts[7], p.factory, data);
}
const codeAt = async (a: Address) => ((await h.request<Hex>("eth_getCode", [a, "latest"])) ?? "0x").length > 2;

describe("LSP23 V2 on a local chain", () => {
  it("creates a new profile through V2 at the address the factory itself computes; a replay where it exists is adopted", async () => {
    const m = manifest("new");
    expect(m.plan.factory).toBe(LSP.LSP23_FACTORY_V2);
    expect(await computeOnChain(ctx, h.chainId, m.plan)).toEqual({ profile: m.profile, keyManager: m.keyManager });
    const out = await deployFromManifest(ctx, signer, m, h.chainId);
    expect(out.status).toBe("deployed");
    expect(Object.values(out.verified!).every(Boolean)).toBe(true);
    const again = await deployFromManifest(ctx, signer, (await loadManifest(ctx.home, m.profile))!, h.chainId);
    expect(again.status).toBe("already-deployed");
    expect(again.adoption).toMatchObject({ ok: true, event: "committed-by-address", factoryVersion: "v2" });
    expect((await loadManifest(ctx.home, m.profile))!.plan.factory).toBe(LSP.LSP23_FACTORY_V2);
  }, 120_000);

  it("V1: an address occupied with byte-different initialization is refused although every state check passes", async () => {
    const m = manifest("v1-squatted", LSP.LSP23_FACTORY);
    await squat(m);
    expect(await codeAt(m.profile)).toBe(true); // the same V1 address: the salt ignores the initialization calldata
    const state = await verifyDeployment(ctx, h.chainId, m);
    expect(Object.values(state).every(Boolean)).toBe(true); // owner = Key Manager, permissions, URD: all look right
    const err: any = await deployFromManifest(ctx, signer, m, h.chainId).then(() => undefined, (e) => e);
    expect(err).toMatchObject({ code: "NOT_SUPPORTED", details: { reason: "address-taken", check: { event: "mismatch", factoryVersion: "v1" } } });
    expect(err.details.say).toMatch(/^Someone else has taken my profile's address on /);
    expect(await loadManifest(ctx.home, m.profile)).toBeUndefined(); // nothing recorded
  }, 120_000);

  it("V1: the exact deployment made by someone else is adopted (event matches, no pending owner)", async () => {
    const m = manifest("v1-exact", LSP.LSP23_FACTORY);
    await h.sendFrom(h.accounts[7], m.plan.factory, m.deployCalldata);
    const out = await deployFromManifest(ctx, signer, m, h.chainId);
    expect(out.status).toBe("already-deployed");
    expect(out.adoption).toMatchObject({ ok: true, event: "matches", factoryVersion: "v1" });
  }, 120_000);

  it("V2: the same attempt lands at another address, and the real profile is created as planned", async () => {
    const m = manifest("v2-squat-attempt");
    await squat(m);
    expect(await codeAt(m.profile)).toBe(false);
    const out = await deployFromManifest(ctx, signer, m, h.chainId);
    expect(out.status).toBe("deployed");
  }, 120_000);

  it("a V1 record is deployed on fresh chains through the V1 factory, at the same address (also a 0.3.1 record without a stored factory)", async () => {
    const fixture = (): DeploymentManifest => JSON.parse(readFileSync(join(import.meta.dirname, "../fixtures/lsp23/v1-manifest-0.3.1.json"), "utf8"));
    const withoutFactory = fixture();
    delete (withoutFactory.plan as any).factory;
    for (const m of [manifest("v1-fresh", LSP.LSP23_FACTORY), withoutFactory]) {
      for (const chain of [h, h2]) {
        const out = await deployFromManifest(ctx, signer, structuredClone(m), chain.chainId);
        expect(out.status).toBe("deployed");
        expect(out.profile).toBe(m.profile);
        expect(Object.values(out.verified!).every(Boolean)).toBe(true);
        const receipt = await chain.request<any>("eth_getTransactionReceipt", [out.txHash]);
        const tx = await chain.request<any>("eth_getTransactionByHash", [out.txHash]);
        expect(getAddress(tx.to)).toBe(LSP.LSP23_FACTORY); // V1, never V2
        expect(tx.input).toBe(m.deployCalldata); // the original deployment calldata
        expect(receipt.status).toBe("0x1");
        expect(getAddress(receipt.to)).toBe(LSP.LSP23_FACTORY);
        expect(((await chain.request<Hex>("eth_getCode", [m.profile, "latest"])) ?? "0x").length).toBeGreaterThan(2);
      }
      const saved = (await loadManifest(ctx.home, m.profile))!;
      expect(saved.chains).toEqual(expect.arrayContaining([h.chainId, h2.chainId]));
      expect(saved.plan.factory).toBe(m.plan.factory); // undefined stays undefined (read as V1, never written)
    }
  }, 240_000);

  it("writes stop on a chain where code sits at the profile's address until account deploy has checked it", async () => {
    // created elsewhere (recorded on another chain only); here someone else got there first
    const taken = manifest("v1-preflight-taken", LSP.LSP23_FACTORY);
    taken.chains = [42];
    taken.deployments = { "42": { chainId: 42, status: "deployed", deployedAt: new Date().toISOString(), verified: {} } };
    await updateProfileRecord(ctx.home, taken.profile, () => ({ deployment: taken }));
    await squat(taken);
    await expect(preflightProfileOnChain(ctx, h.chainId, taken.profile, signer.address)).rejects.toMatchObject({ code: "NOT_SUPPORTED", details: { reason: "deployment-unconfirmed" } });
    const st = await readChainStatus(ctx, taken.profile, h.chainId, { manifest: true });
    expect(st).toMatchObject({ deployed: true, unconfirmed: true, ready: false });
    expect(st.nextSteps[0]).toMatch(/up account deploy --chain .* --dry-run/);
    await expect(deployFromManifest(ctx, signer, (await loadManifest(ctx.home, taken.profile))!, h.chainId)).rejects.toMatchObject({ details: { reason: "address-taken" } });
    await expect(preflightProfileOnChain(ctx, h.chainId, taken.profile, signer.address)).rejects.toMatchObject({ details: { reason: "deployment-unconfirmed" } }); // still blocked

    // the exact deployment, sent by someone else: blocked until account deploy confirms and records it
    const exact = manifest("v1-preflight-exact", LSP.LSP23_FACTORY);
    exact.chains = [42];
    exact.deployments = { "42": { chainId: 42, status: "deployed", deployedAt: new Date().toISOString(), verified: {} } };
    await updateProfileRecord(ctx.home, exact.profile, () => ({ deployment: exact }));
    await h.sendFrom(h.accounts[7], exact.plan.factory, exact.deployCalldata);
    await expect(preflightProfileOnChain(ctx, h.chainId, exact.profile, signer.address)).rejects.toMatchObject({ details: { reason: "deployment-unconfirmed" } });
    expect((await deployFromManifest(ctx, signer, (await loadManifest(ctx.home, exact.profile))!, h.chainId)).status).toBe("already-deployed");
    const ok = await preflightProfileOnChain(ctx, h.chainId, exact.profile, signer.address);
    expect(ok.controller.permissions.value).toBeGreaterThan(0n);
  }, 240_000);
});

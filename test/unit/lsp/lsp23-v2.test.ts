// LSP23 factory V2 for new profiles; V1 kept for every profile created with it.
// - V2 prediction (golden vector from lukso-network/lsp-smart-contracts PR #1155) and the V1 formula unchanged
//   (a manifest written by 0.3.1 still verifies and replays the same calldata through the same factory)
// - the factory is stored per profile and never replaced; a record without one is V1, derived at read time
// - code already at the address on another chain is adopted only when the factory's deployment event
//   matches byte for byte and pendingOwner() is zero; otherwise refused in plain words
// The network is a fake JSON-RPC: nothing leaves the process.
import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, encodeFunctionResult, getAbiItem, getAddress, getContractAddress, keccak256, pad, zeroAddress, type Address, type Hex } from "viem";
import { LSP } from "../../../src/chain/registry.ts";
import { LSP23_ABI, UP_ABI, UP_INIT_ABI } from "../../../src/lsp/abis.ts";
import { ALL_PERMISSIONS_HEX } from "../../../src/lsp/constants.ts";
import { paths } from "../../../src/core/home.ts";
import { readProfileRecord, updateProfileRecord } from "../../../src/core/profile-record.ts";
import { decodeDeployment, manifestFromBackup } from "../../../src/backup/lsp23-decode.ts";
import {
  adoptionRefusal,
  checkExistingDeployment,
  computeERC1167Addresses,
  deployFromManifest,
  erc1167InitCode,
  factoryVersion,
  loadManifest,
  manifestFromPlan,
  planDeployment,
  planFactory,
  saveManifest,
  verifyManifest,
  type DeploymentManifest,
} from "../../../src/lsp/lsp23.ts";
import { manifestFor } from "../../../src/lsp/verbs-account.ts";
import { testSigner } from "../../support/context.ts";
import { deploymentUnconfirmed } from "../../../src/lsp/multichain.ts";

// the smoke reads after an adoption (owner, permissions, URD) are informational; the fake chain does not model them
vi.mock("../../../src/lsp/profile.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lsp/profile.ts")>()),
  supportsInterface: async () => true,
  resolveKeyManager: async () => ({ keyManager: undefined, owner: undefined, ownerKind: "unknown" }),
  readControllerPermissions: async () => ({ permissions: { hex: "0x", value: 0n, names: [] } }),
  getData: async () => "0x",
}));

const V1 = LSP.LSP23_FACTORY;
const V2 = LSP.LSP23_FACTORY_V2;
const CTL = "0x1111111111111111111111111111111111111111" as const;
const SALT = ("0x" + "42".repeat(32)) as Hex;
const base = { salt: SALT, controller: CTL, permissions: ALL_PERMISSIONS_HEX, preset: "agent-owner" };
/** A deployment manifest exactly as 0.3.1 (V1 only) wrote it, captured before V2 was added. */
const legacy = (): DeploymentManifest => JSON.parse(readFileSync(join(import.meta.dirname, "../../fixtures/lsp23/v1-manifest-0.3.1.json"), "utf8"));
const tmpHome = () => mkdtempSync(join(tmpdir(), "up-lsp23v2-"));

describe("LSP23 V2 address prediction", () => {
  // checked against the real factory on LUKSO mainnet (eth_call computeERC1167Addresses, read-only) on 2026-12-03
  it("matches the golden vector of LSP23LinkedContractsFactoryV2 at its real address", () => {
    expect(V2).toBe("0x2302222D55e2087a5e092E57e1D35Ed24C4123E3");
    const r = computeERC1167Addresses(
      V2,
      { salt: ("0x23" + "00".repeat(31)) as Hex, implementationContract: "0x1111111111111111111111111111111111111111", initializationCalldata: ("0xc4d66de8" + pad("0x3333333333333333333333333333333333333333").slice(2)) as Hex },
      { implementationContract: "0x2222222222222222222222222222222222222222", initializationCalldata: "0xc4d66de8", addPrimaryContractAddress: true, extraInitializationParams: "0x1234" },
      "0x4444444444444444444444444444444444444444",
      "0xabcdef",
    );
    expect(r.generatedSalt).toBe("0x12bc3e0d766cdc00af48779676e8aad8403a6053dab33087d2199dcac41e57fc");
    expect(r.profile).toBe("0x620dA8fDee6392646009667A33df59Ef7a65E124");
    expect(r.keyManager).toBe("0x7d7B4a7b49E9fb939a5ABBFcf9Ec92feAa52a2F3");
  });

  it("V2 puts the profile's initialization calldata into the salt; V1 does not (so V1 addresses can be occupied with another setup)", () => {
    const p = planDeployment(base);
    const other = { ...p.primaryContractDeploymentInit, initializationCalldata: encodeFunctionData({ abi: UP_INIT_ABI, functionName: "initialize", args: ["0x9999999999999999999999999999999999999999"] }) };
    const s = p.secondaryContractDeploymentInit;
    const v2 = (prim: typeof other) => computeERC1167Addresses(V2, prim, s, p.postDeploymentModule, p.postDeploymentModuleCalldata).profile;
    const v1 = (prim: typeof other) => computeERC1167Addresses(V1, prim, s, p.postDeploymentModule, p.postDeploymentModuleCalldata).profile;
    expect(v2(other)).not.toBe(v2(p.primaryContractDeploymentInit));
    expect(v1(other)).toBe(v1(p.primaryContractDeploymentInit));
    // the V2 salt, recomputed by hand
    const gen = keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "bytes" }, { type: "address" }, { type: "bytes" }, { type: "bool" }, { type: "bytes" }, { type: "address" }, { type: "bytes" }],
        [SALT, p.primaryContractDeploymentInit.initializationCalldata, LSP.KM_INIT["0.14.0"], "0xc4d66de8", true, "0x", LSP.UP_INIT_POST_DEPLOYMENT_MODULE, p.postDeploymentModuleCalldata],
      ),
    );
    expect(p.generatedSalt).toBe(gen);
    expect(p.profile).toBe(getContractAddress({ opcode: "CREATE2", from: V2, salt: gen, bytecode: erc1167InitCode(LSP.UP_INIT["0.14.0"]) }));
  });

  it("new profiles are planned with V2", () => {
    const p = planDeployment(base);
    expect(p.factory).toBe(V2);
    expect(factoryVersion(p.factory)).toBe("v2");
    expect(factoryVersion(V1)).toBe("v1");
  });
});

describe("the factory is stored per profile and kept", () => {
  it("a 0.3.1 (V1) record still verifies and produces exactly the same V1 calldata and address", () => {
    const m = legacy();
    expect(m.plan.factory).toBe(V1);
    expect(verifyManifest(m)).toEqual({ ok: true, profile: m.profile, keyManager: m.keyManager });
    // the same inputs through the V1 factory give byte-identical plan and calldata
    const again = planDeployment({ ...base, factory: V1 });
    expect(again.profile).toBe(m.profile);
    expect(again.keyManager).toBe(m.keyManager);
    expect(again.deployCalldata).toBe(m.deployCalldata);
    const { deployCalldata, ...plan } = again;
    expect(JSON.parse(JSON.stringify(plan))).toEqual(m.plan);
    // and the V2 profile for the same inputs is another address
    expect(planDeployment(base).profile).not.toBe(m.profile);
  });

  it("a V2 record produces V2 calldata and address, and only through V2", () => {
    const p = planDeployment(base);
    const m = manifestFromPlan(base, p);
    expect(m.plan.factory).toBe(V2);
    expect(verifyManifest(m).ok).toBe(true);
    // the factory is part of the address: the same record with another factory does not verify
    expect(verifyManifest({ ...m, plan: { ...m.plan, factory: V1 } }).ok).toBe(false);
    expect(verifyManifest({ ...legacy(), plan: { ...legacy().plan, factory: V2 } }).ok).toBe(false);
  });

  it("a record without a factory is V1, derived when read and never written back", async () => {
    const m = legacy();
    delete (m.plan as any).factory;
    expect(planFactory(m.plan)).toBe(V1);
    expect(verifyManifest(m).ok).toBe(true);
    expect(m.plan.factory).toBeUndefined();
    const home = tmpHome();
    await updateProfileRecord(home, m.profile, () => ({ deployment: m }));
    const read = await loadManifest(home, m.profile);
    expect(read!.plan.factory).toBeUndefined();
    expect(planFactory(read!.plan)).toBe(V1);
    // recording one more chain keeps the record as it was: no factory added
    await saveManifest(home, { ...read!, chains: [...read!.chains, 8453] });
    const after = (await readProfileRecord(home, m.profile)).deployment;
    expect(after.plan.factory).toBeUndefined();
    expect(after.chains).toEqual([42, 8453]);
  });

  it("saving never replaces a stored factory with another one", async () => {
    const home = tmpHome();
    const m = legacy();
    await updateProfileRecord(home, m.profile, () => ({ deployment: m }));
    const swapped = { ...m, plan: { ...m.plan, factory: V2 } };
    await expect(saveManifest(home, swapped)).rejects.toMatchObject({ code: "INTERNAL", message: expect.stringMatching(/never replaced/) });
    expect((await loadManifest(home, m.profile))!.plan.factory).toBe(V1);
  });

  it("account deploy --salt replays a saved V1 profile through V1; without one, a new profile is V2", async () => {
    const home = tmpHome();
    const ctx: any = { home, config: async () => ({ version: 1 }) };
    const args = { salt: SALT, controller: CTL, preset: "agent-owner", "implementation-version": "0.14.0" };
    // nothing saved: a new V2 profile
    const fresh = await manifestFor(ctx, args, 8453);
    expect(fresh.plan.factory).toBe(V2);
    expect(fresh.profile).toBe(planDeployment(base).profile);
    // a profile created before V2 with the same inputs: the saved V1 manifest, unchanged
    const m = legacy();
    await updateProfileRecord(home, m.profile, () => ({ deployment: m }));
    const replay = await manifestFor(ctx, args, 8453);
    expect(replay.plan.factory).toBe(V1);
    expect(replay.profile).toBe(m.profile);
    expect(replay.deployCalldata).toBe(m.deployCalldata);
  });

  it("backups: a V1 profile's file names V1 and rebuilds a V1 manifest; a V2 profile's file names V2", () => {
    for (const m of [legacy(), manifestFromPlan(base, planDeployment(base))]) {
      const item = { profileAddress: m.profile, initialChainID: 42, factoryAddress: planFactory(m.plan), deploymentCalldata: m.deployCalldata, initialControllers: [] };
      const dec = decodeDeployment(item);
      expect(dec.rederives).toBe(true);
      expect(dec.canonicalFactory).toBe(true);
      const r = manifestFromBackup(item, dec, new Set([CTL.toLowerCase()]));
      expect(r.manifest!.plan.factory).toBe(m.plan.factory);
      expect(r.manifest!.profile).toBe(m.profile);
      expect(r.manifest!.deployCalldata).toBe(m.deployCalldata);
      // the same calldata under the other factory does not derive the profile
      expect(decodeDeployment({ ...item, factoryAddress: factoryVersion(planFactory(m.plan)) === "v1" ? V2 : V1 }).rederives).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// adoption of code already at the address
// ---------------------------------------------------------------------------

const TOPIC0 = keccak256(new TextEncoder().encode("DeployedERC1167Proxies(address,address,(bytes32,uint256,address,bytes),(uint256,address,bytes,bool,bytes),address,bytes)"));
const EVENT = getAbiItem({ abi: LSP23_ABI, name: "DeployedERC1167Proxies" }) as any;

/** The factory's DeployedERC1167Proxies log for the manifest's deployment, with `edit` applied to the event fields. */
function deploymentLog(m: DeploymentManifest, edit: (e: any) => void = () => {}, factory: Address = planFactory(m.plan)) {
  const p = m.plan;
  const e: any = {
    primaryContract: m.profile,
    secondaryContract: m.keyManager,
    primary: { ...p.primaryContractDeploymentInit, fundingAmount: 0n },
    secondary: { ...p.secondaryContractDeploymentInit, fundingAmount: 0n },
    module: p.postDeploymentModule,
    moduleData: p.postDeploymentModuleCalldata,
  };
  edit(e);
  const topics = encodeEventTopics({ abi: LSP23_ABI, eventName: "DeployedERC1167Proxies", args: { primaryContract: e.primaryContract, secondaryContract: e.secondaryContract } });
  const data = encodeAbiParameters(EVENT.inputs.filter((i: any) => !i.indexed), [e.primary, e.secondary, e.module, e.moduleData]);
  return { address: factory.toLowerCase(), topics, data, transactionHash: ("0x" + "ee".repeat(32)) as Hex, blockNumber: "0x10" };
}

/** A fake chain: code everywhere (except `missing`), the factory computes the manifest's addresses, logs and pendingOwner as given. */
function fakeCtx(m: DeploymentManifest, o: { logs?: any[] | Error; receipts?: Record<string, any[]>; pendingOwner?: Address; missing?: Address[]; home?: string; dryRun?: boolean } = {}) {
  const calls: string[] = [];
  const home = o.home ?? tmpHome();
  const pendingSel = encodeFunctionData({ abi: UP_ABI, functionName: "pendingOwner" }).slice(0, 10);
  const ctx: any = {
    home,
    flags: { dryRun: o.dryRun ?? false, json: true },
    registry: { chain: (id: number) => ({ chainId: id, name: id === 8453 ? "Base" : `Chain ${id}`, nativeSymbol: "ETH" }) },
    rpc: {
      async request(_chainId: number, method: string, params: any[]) {
        calls.push(method);
        if (method === "eth_getCode") return (o.missing ?? []).some((a) => getAddress(a) === getAddress(params[0])) ? "0x" : "0x6001";
        if (method === "eth_getLogs") {
          if (o.logs instanceof Error) throw o.logs;
          expect(params[0].address.toLowerCase()).toBe(planFactory(m.plan).toLowerCase());
          expect(params[0].topics[0]).toBe(TOPIC0);
          return o.logs ?? [];
        }
        if (method === "eth_getTransactionReceipt") return { status: "0x1", logs: o.receipts?.[params[0]] ?? [] };
        if (method === "eth_call") {
          const data = params[0].data as Hex;
          if (data.startsWith(pendingSel)) return encodeFunctionResult({ abi: UP_ABI, functionName: "pendingOwner", result: o.pendingOwner ?? zeroAddress });
          if (data.startsWith("0x72b19d36")) return encodeAbiParameters([{ type: "address" }, { type: "address" }], [m.profile, m.keyManager]);
        }
        throw new Error(`unexpected ${method}`);
      },
    },
    consent: async () => {},
  };
  return { ctx, calls };
}

const v1Manifest = () => legacy();
const v2Manifest = () => manifestFromPlan(base, planDeployment(base));

describe("adopting code that already exists at the profile's address", () => {
  it("V1: the exact deployment event and no pending owner: adopted", async () => {
    const m = v1Manifest();
    const { ctx } = fakeCtx(m, { logs: [deploymentLog(m)] });
    const c = await checkExistingDeployment(ctx, 8453, { ...m, deployments: {} });
    expect(c).toMatchObject({ ok: true, event: "matches", factoryVersion: "v1", pendingOwner: zeroAddress, mismatches: [] });
  });

  it("V1: another profile initialization (hidden pending owner set up through initialize) is refused as taken", async () => {
    const m = v1Manifest();
    const attacker = "0x9999999999999999999999999999999999999999" as Address;
    const log = deploymentLog(m, (e) => (e.primary.initializationCalldata = encodeFunctionData({ abi: UP_INIT_ABI, functionName: "initialize", args: [attacker] })));
    const { ctx } = fakeCtx(m, { logs: [log] });
    const c = await checkExistingDeployment(ctx, 8453, { ...m, deployments: {} });
    expect(c).toMatchObject({ ok: false, reason: "address-taken", event: "mismatch" });
    expect(c.mismatches.join(" ")).toMatch(/initialized differently/);
  });

  it("V1: any other event field that differs is refused (Key Manager, module and its data, implementations, funding, salt)", async () => {
    const m = v1Manifest();
    const edits: ((e: any) => void)[] = [
      (e) => (e.secondaryContract = "0x8888888888888888888888888888888888888888"),
      (e) => (e.moduleData = (e.moduleData.slice(0, -2) + "ff") as Hex),
      (e) => (e.secondary.implementationContract = "0x7777777777777777777777777777777777777777"),
      (e) => (e.secondary.extraInitializationParams = "0x01"),
      (e) => (e.module = "0x6666666666666666666666666666666666666666"),
      (e) => (e.primary.fundingAmount = 1n),
      (e) => (e.secondary.fundingAmount = 1n),
      (e) => (e.primary.salt = ("0x" + "43".repeat(32)) as Hex),
      (e) => (e.primary.implementationContract = LSP.UP_INIT["0.12.1"]),
      (e) => (e.secondary.initializationCalldata = "0xc4d66de9"),
      (e) => (e.secondary.addPrimaryContractAddress = false),
    ];
    for (const edit of edits) {
      const { ctx } = fakeCtx(m, { logs: [deploymentLog(m, edit)] });
      expect(await checkExistingDeployment(ctx, 8453, { ...m, deployments: {} })).toMatchObject({ ok: false, reason: "address-taken" });
    }
  });

  it("a non-zero pendingOwner is refused even when the event matches (V1 and V2)", async () => {
    const pending = "0x5555555555555555555555555555555555555555" as Address;
    for (const m of [v1Manifest(), v2Manifest()]) {
      const { ctx } = fakeCtx(m, { logs: [deploymentLog(m)], pendingOwner: pending });
      const c = await checkExistingDeployment(ctx, 8453, { ...m, deployments: {} });
      expect(c).toMatchObject({ ok: false, reason: "address-taken", pendingOwner: pending });
      expect(c.mismatches.join(" ")).toMatch(/pending owner/);
    }
  });

  it("V1: no event found, or the RPC cannot serve it: not confirmed, refused (fail closed)", async () => {
    const m = v1Manifest();
    expect(await checkExistingDeployment(fakeCtx(m, { logs: [] }).ctx, 8453, { ...m, deployments: {} })).toMatchObject({ ok: false, reason: "unverified", event: "not-found" });
    expect(await checkExistingDeployment(fakeCtx(m, { logs: new Error("block range too large") }).ctx, 8453, { ...m, deployments: {} })).toMatchObject({ ok: false, reason: "unverified", event: "unavailable" });
    // a log from another contract with the same topics does not count
    expect(await checkExistingDeployment(fakeCtx(m, { logs: [deploymentLog(m, () => {}, "0x3333333333333333333333333333333333333333")] }).ctx, 8453, { ...m, deployments: {} })).toMatchObject({ ok: false, event: "not-found" });
  });

  it("V1 with --creation-tx when the RPC cannot search the history: that transaction's receipt is checked the same way", async () => {
    const m = v1Manifest();
    const tx = ("0x" + "cd".repeat(32)) as Hex;
    const capped = new Error("Block range exceeds the maximum of 10000 blocks");
    const good = fakeCtx(m, { logs: capped, receipts: { [tx]: [deploymentLog(m)] } });
    expect(await checkExistingDeployment(good.ctx, 8453, { ...m, deployments: {} }, { creationTx: tx })).toMatchObject({ ok: true, event: "matches" });
    expect(good.calls).not.toContain("eth_getLogs");
    // a hash of a transaction that set it up differently: still taken
    const forged = deploymentLog(m, (e) => (e.primary.initializationCalldata = encodeFunctionData({ abi: UP_INIT_ABI, functionName: "initialize", args: ["0x9999999999999999999999999999999999999999"] })));
    expect(await checkExistingDeployment(fakeCtx(m, { logs: capped, receipts: { [tx]: [forged] } }).ctx, 8453, { ...m, deployments: {} }, { creationTx: tx })).toMatchObject({ ok: false, reason: "address-taken" });
    // a hash of an unrelated transaction: falls back to the log search, which fails here: not confirmed
    expect(await checkExistingDeployment(fakeCtx(m, { logs: capped, receipts: {} }).ctx, 8453, { ...m, deployments: {} }, { creationTx: tx })).toMatchObject({ ok: false, reason: "unverified" });
  });

  it("V2: the address commits to every field, so no event search; pendingOwner is still checked", async () => {
    const m = v2Manifest();
    const { ctx, calls } = fakeCtx(m);
    expect(await checkExistingDeployment(ctx, 8453, { ...m, deployments: {} })).toMatchObject({ ok: true, event: "committed-by-address", factoryVersion: "v2" });
    expect(calls).not.toContain("eth_getLogs");
  });

  it("the refusal tells the human in plain words that the address was taken and must not be used", () => {
    const m = v1Manifest();
    const e = adoptionRefusal({ registry: { chain: () => ({ name: "Base" }) } } as any, 8453, m.profile, { ok: false, reason: "address-taken", factory: V1, factoryVersion: "v1", event: "mismatch", mismatches: ["another Key Manager"] });
    expect(e.code).toBe("NOT_SUPPORTED");
    expect((e.details as any).reason).toBe("address-taken");
    expect((e.details as any).say).toBe(`Someone else has taken my profile's address on Base. The contract there is not my profile and is not controlled by us, so it must not be used: please never send anything to ${m.profile} on Base. My profile on the other networks is not affected.`);
  });

  it("account deploy on a chain where the address is taken: refused, also in a dry run, and nothing is recorded", async () => {
    const m = v1Manifest();
    const home = tmpHome();
    await updateProfileRecord(home, m.profile, () => ({ deployment: m }));
    for (const dryRun of [true, false]) {
      const log = deploymentLog(m, (e) => (e.primary.initializationCalldata = encodeFunctionData({ abi: UP_INIT_ABI, functionName: "initialize", args: ["0x9999999999999999999999999999999999999999"] })));
      const { ctx } = fakeCtx(m, { logs: [log], home, dryRun });
      const err: any = await deployFromManifest(ctx, testSigner(), structuredClone(m), 8453).then(() => undefined, (x) => x);
      expect(err).toMatchObject({ code: "NOT_SUPPORTED", details: { reason: "address-taken", chainId: 8453 } });
    }
    const saved = await loadManifest(home, m.profile);
    expect(saved!.chains).toEqual([42]);
    expect(saved!.deployments["8453"]).toBeUndefined();
  });

  it("account deploy on a chain where the address holds this exact profile: adopted and recorded", async () => {
    const m = v1Manifest();
    const home = tmpHome();
    await updateProfileRecord(home, m.profile, () => ({ deployment: m }));
    const { ctx } = fakeCtx(m, { logs: [deploymentLog(m)], home });
    const out = await deployFromManifest(ctx, testSigner(), structuredClone(m), 8453);
    expect(out.status).toBe("already-deployed");
    expect(out.adoption).toMatchObject({ ok: true, event: "matches" });
    const saved = await loadManifest(home, m.profile);
    expect(saved!.chains).toEqual([42, 8453]);
    expect(saved!.plan.factory).toBe(V1);
  });

  it("a new (V2) profile on a chain without V2: refused with how V2 gets there, never a V1 fallback", async () => {
    const m = v2Manifest();
    const { ctx } = fakeCtx(m, { missing: [V2, m.profile] });
    const err: any = await deployFromManifest(ctx, testSigner(), m, 8453).then(() => undefined, (x) => x);
    expect(err).toMatchObject({ code: "NOT_DEPLOYED", details: { reason: "factory-v2-missing", factory: V2 } });
    expect(err.hint).toContain("https://github.com/lukso-network/lsp-smart-contracts/blob/main/packages/lsp23-contracts/README.md#deploy-the-factory-on-a-new-chain");
    expect(existsSync(paths.profile(ctx.home, m.profile))).toBe(false);
  });
});

describe("the write preflight on a chain this agent never confirmed", () => {
  it("code at the address of a profile this agent created counts only on chains it deployed, confirmed, restored or joined", () => {
    const m = legacy(); // recorded on 42 only
    const rec = { deployment: m };
    expect(deploymentUnconfirmed(rec, m.profile, 42)).toBe(false);
    expect(deploymentUnconfirmed(rec, m.profile, 8453)).toBe(true);
    expect(deploymentUnconfirmed({ deployment: { ...m, deployments: { ...m.deployments, "8453": { chainId: 8453, status: "already-deployed", deployedAt: "x", verified: {} } } } }, m.profile, 8453)).toBe(false);
    expect(deploymentUnconfirmed({ ...rec, imported: { chains: [{ chainId: 8453, provenance: "unverified", controllers: [] }] } }, m.profile, 8453)).toBe(false);
    expect(deploymentUnconfirmed({ ...rec, joined: { chains: [{ chainId: 8453, deployed: true }] } }, m.profile, 8453)).toBe(false);
    // a profile without a manifest (the human's, joined) or a linked address: not this check's business
    expect(deploymentUnconfirmed({}, m.profile, 8453)).toBe(false);
    expect(deploymentUnconfirmed(rec, "0x7777777777777777777777777777777777777777", 8453)).toBe(false);
  });
});

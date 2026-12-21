// 2.0.0 D1 (owner decision 2026-12-19): making the agent's own freshly deployed profile the default needs no CONFIG
// code. "Own" is proved from the record this state folder wrote at deploy time (never from the arguments) and one
// read of the network; any other address keeps the code.
//
// Review of D1, M3: the code is skipped only when ALL of these hold: no default is set yet (a default the human
// chose is never replaced without their code), the profile was deployed on the network in use by a key of this
// folder, the manifest is consistent, the deployment has a real transaction hash, and the profile is there with the
// manifest's Key Manager as its owner. The change is written to the audit log either way.
import { beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAddress, type Address } from "viem";
import "../../../src/verbs/index.ts";
import type { VerbContext } from "../../../src/core/types.ts";
import { coerceArgs, getVerb } from "../../../src/core/verbs.ts";
import { fakeManifest } from "../../support/backup-fixtures.ts";
import { testContext } from "../../support/context.ts";

const KEY = getAddress("0x00000000000000000000000000000000000000a9");
const HUMANS = getAddress("0x1000000000000000000000000000000000000022");
const OTHER_KEY = getAddress("0x1000000000000000000000000000000000000033");
const TX = `0x${"ab".repeat(32)}`;
/** A real, consistent manifest (its addresses follow from its own deployment call), as `account deploy` saves it. */
const manifest = (over: Record<string, unknown> = {}, deployment: Record<string, unknown> | null = {}) => {
  const m = fakeManifest({ controller: KEY, label: "default-profile-test" });
  return { ...m, deployments: deployment === null ? {} : { "42": { chainId: 42, status: "deployed", txHash: TX, deployer: KEY, deployedAt: "2026-12-19T10:00:00.000Z", verified: {}, ...deployment } }, ...over };
};
const OWN = manifest().profile;
const KM = manifest().keyManager;

let home: string;
/** What owner() of the profile answers on the network: an address, "none" (no contract), or "down" (no answer). */
let owner: Address | "none" | "down";
let asked: string[];
const config = (over: Record<string, unknown> = {}) => writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, defaultChain: 42, controller: { address: KEY, backend: "memory", createdAt: "2026-12-19T09:00:00.000Z" }, ...over }));
const record = (address: string, value: Record<string, unknown>) => writeFileSync(join(home, "profiles", `${address.toLowerCase()}.json`), JSON.stringify({ address, ...value }));
function context(flags: Record<string, unknown> = {}): VerbContext {
  const ctx = testContext(home, undefined, { yes: false, ...flags });
  Object.defineProperty(ctx, "rpc", {
    value: {
      request: async (chainId: number, method: string, params: any[]) => {
        asked.push(`${chainId} ${method} ${params?.[0]?.to ?? ""} ${params?.[0]?.data ?? ""}`);
        if (owner === "down") throw new Error("fetch failed");
        if (method !== "eth_call" || owner === "none") return "0x";
        return `0x${owner.slice(2).toLowerCase().padStart(64, "0")}`;
      },
    },
  });
  return ctx;
}
const set = (value: string, flags: Record<string, unknown> = {}) => getVerb("config set")!.run(context({ ...flags, args: { key: "default-profile", value } }), coerceArgs(getVerb("config set")!, { key: "default-profile", value }));
const saved = () => JSON.parse(readFileSync(join(home, "config.json"), "utf8")).defaultProfile;
const audit = () => {
  try {
    return readFileSync(join(home, "audit.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "up-default-"));
  mkdirSync(join(home, "profiles"), { recursive: true });
  config();
  owner = KM;
  asked = [];
});

describe("config set default-profile", () => {
  it("the agent's own profile, deployed from this state folder, with no default set yet: saved without a code (also without --yes)", async () => {
    record(OWN, { deployment: manifest() });
    const r: any = await set(OWN);
    expect(r.data).toEqual({ saved: "default-profile", ownProfile: true });
    expect(saved()).toBe(OWN);
    // the one read of the network: the profile's owner on the network in use
    expect(asked).toEqual([`42 eth_call ${OWN} 0x8da5cb5b`]);
  });
  it("the change is in the audit log, and the activity summary tells it as done", async () => {
    record(OWN, { deployment: manifest() });
    await set(OWN);
    const lines = audit();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ action: "config set", risk: "config", decision: "policy", kind: "CONFIG", key: "default-profile", value: OWN, ownProfile: true, local: true });
    expect(lines[0].what).toBe(`make ${OWN.slice(0, 6)}…${OWN.slice(-4)}, the profile I created myself, the profile I act for by default`);
    const v = getVerb("activity")!;
    const report: any = await v.run(testContext(home), coerceArgs(v, { since: "1h" })); // not "today": a run across midnight
    expect(report.data.items).toEqual([expect.objectContaining({ action: "config set", how: "on-my-own", status: "done" })]);
    expect(report.data.items[0].text).toMatch(/^Made 0x.{4}….{4}, the profile I created myself, the profile I act for by default$/);
  });
  it("its preview says that no code will be needed and saves nothing (and writes no audit line)", async () => {
    record(OWN, { deployment: manifest() });
    const ctx = context({ dryRun: true });
    const r: any = await getVerb("config set")!.run(ctx, coerceArgs(getVerb("config set")!, { key: "default-profile", value: OWN }));
    expect(r.data).toEqual({ dryRun: true, key: "default-profile", ownProfile: true });
    expect(ctx.issuedApprovals!()).toEqual([]);
    expect(saved()).toBeUndefined();
    expect(audit()).toEqual([]);
  });
  it("setting it again to the same own profile needs no code either (nothing is replaced)", async () => {
    config({ defaultProfile: OWN });
    record(OWN, { deployment: manifest() });
    expect(((await set(OWN)) as any).data).toEqual({ saved: "default-profile", ownProfile: true });
  });
  it("a default that is already set is never replaced without the human's code, also by the agent's own profile", async () => {
    config({ defaultProfile: HUMANS });
    record(OWN, { deployment: manifest() });
    const e = await set(OWN, { yes: true }).then(() => undefined, (x) => x);
    expect(e).toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "CONFIG" } } });
    expect(e.details.approval.say).toContain(`I'd like to make ${OWN.slice(0, 6)}…${OWN.slice(-4)} the profile I act for by default (instead of 0x1000…0022).`);
    expect(saved()).toBe(HUMANS);
    expect(asked).toEqual([]); // refused before anything is read
    // with the human's code it is saved, and that decision is the audit line
    await set(OWN, { approval: e.details.approval.reply });
    expect(saved()).toBe(OWN);
    expect(audit().map((l) => l.decision)).toEqual(["code"]);
  });
  it("any other address keeps the CONFIG code, and the code's sentence names the address", async () => {
    // --yes is not enough
    await expect(set(OTHER_KEY, { yes: true })).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    const e = await set(OTHER_KEY).then(() => undefined, (x) => x);
    expect(e).toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "CONFIG" } } });
    expect(e.details.approval.say).toContain("I'd like to make 0x1000…0033 the profile I act for by default.");
    expect(saved()).toBeUndefined();
    await set(OTHER_KEY, { approval: e.details.approval.reply });
    expect(saved()).toBe(OTHER_KEY);
  });
  it.each([
    ["a profile the agent only joined (the human's own)", () => record(OWN, { joined: { at: "2026-12-19T10:00:00.000Z" } })],
    ["no record at all", () => {}],
    ["a manifest that was never deployed (precomputed only)", () => record(OWN, { deployment: manifest({}, null) })],
    ["a deployment that did not finish", () => record(OWN, { deployment: manifest({}, { status: "pending" }) })],
    ["a profile that was already there and only adopted", () => record(OWN, { deployment: manifest({}, { status: "already-deployed" }) })],
    ["a deployment by a key that is not this folder's", () => record(OWN, { deployment: manifest({}, { deployer: OTHER_KEY }) })],
    ["a deployment without a real transaction hash", () => record(OWN, { deployment: manifest({}, { txHash: "0x01" }) })],
    ["a deployment on another network only (a test network, say)", () => record(OWN, { deployment: { ...manifest({}, null), deployments: { "4201": { chainId: 4201, status: "deployed", txHash: TX, deployer: KEY } } } })],
    ["a manifest whose first controller is not this folder's key (deployed for someone else)", () => record(OWN, { deployment: manifest({ controller: OTHER_KEY }) })],
    ["a manifest that is not consistent (another Key Manager than its deployment call gives)", () => { owner = OTHER_KEY; record(OWN, { deployment: manifest({ keyManager: OTHER_KEY }) }); }],
    ["a manifest of another profile under this file name", () => record(OWN, { deployment: manifest({ profile: HUMANS }) })],
    ["a key of this folder that was replaced since (not the one in use)", () => { config({ controller: { address: OTHER_KEY, backend: "memory", createdAt: "2026-12-19T11:00:00.000Z" }, previousControllers: [{ address: KEY, backend: "memory", switchedAt: "2026-12-19T11:00:00.000Z" }] }); record(OWN, { deployment: manifest() }); }],
    ["the profile is not on the network (no contract answers)", () => { owner = "none"; record(OWN, { deployment: manifest() }); }],
    ["the profile's owner on the network is not the manifest's Key Manager", () => { owner = OTHER_KEY; record(OWN, { deployment: manifest() }); }],
    ["the network does not answer (nothing can be verified)", () => { owner = "down"; record(OWN, { deployment: manifest() }); }],
    ["no network is in use (no default network)", () => { writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, controller: { address: KEY, backend: "memory", createdAt: "2026-12-19T09:00:00.000Z" } })); record(OWN, { deployment: manifest() }); }],
    ["a damaged record", () => writeFileSync(join(home, "profiles", `${OWN.toLowerCase()}.json`), "{not json")],
  ])("needs the code: %s", async (_name, arrange) => {
    arrange();
    await expect(set(OWN, { yes: true })).rejects.toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "CONFIG" } } });
    expect(saved()).toBeUndefined();
    expect(audit()).toEqual([]);
  });
  it("the network in use is the one of the call: deployed on 42 only, asked for another network → the code", async () => {
    record(OWN, { deployment: manifest() });
    await expect(set(OWN, { chain: "4201" })).rejects.toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "CONFIG" } } });
    expect(((await set(OWN, { chain: "42" })) as any).data.ownProfile).toBe(true);
  });
  it("what the agent passes can never make it true: the proof reads the state folder and the network, nothing else", async () => {
    const { ownDeployedProfile, ownDefaultProfile } = await import("../../../src/explain/run.ts");
    record(OWN, { deployment: manifest() });
    expect(await ownDeployedProfile(context(), OWN)).toBe(true);
    expect(await ownDeployedProfile(context(), HUMANS)).toBe(false);
    expect(ownDeployedProfile.length).toBe(2); // (context, address): no claim, no flag
    expect(await ownDefaultProfile(context(), OWN, HUMANS)).toBeUndefined();
    expect(typeof (await ownDefaultProfile(context(), OWN, undefined))).toBe("function");
  });
  it("the other human-decided settings keep their code", async () => {
    const alias = getVerb("config set")!.run(testContext(home, undefined, { yes: true }), coerceArgs(getVerb("config set")!, { key: "alias", value: `mine=${OWN}` }));
    await expect(alias).rejects.toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "CONFIG" } } });
  });
});

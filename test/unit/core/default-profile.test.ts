// 2.0.0 D1 (owner decision 2026-12-19): making the agent's own freshly deployed profile the default needs no CONFIG
// code. "Own" is proved from the record this state folder wrote at deploy time (never from the arguments); any
// other address keeps the code.
import { beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAddress } from "viem";
import "../../../src/verbs/index.ts";
import { coerceArgs, getVerb } from "../../../src/core/verbs.ts";
import { testContext } from "../../support/context.ts";

const KEY = getAddress("0x00000000000000000000000000000000000000a9");
const OWN = getAddress("0x1000000000000000000000000000000000000011");
const HUMANS = getAddress("0x1000000000000000000000000000000000000022");
const OTHER_KEY = getAddress("0x1000000000000000000000000000000000000033");
let home: string;
const record = (address: string, value: Record<string, unknown>) => writeFileSync(join(home, "profiles", `${address.toLowerCase()}.json`), JSON.stringify({ address, ...value }));
const deployment = (over: Record<string, unknown> = {}) => ({ deployment: { profile: OWN, keyManager: OTHER_KEY, controller: KEY, chains: [42], deployments: { "42": { chainId: 42, status: "deployed", txHash: `0x${"ab".repeat(32)}`, deployer: KEY, deployedAt: "2026-12-19T10:00:00.000Z" } }, ...over } });
const set = (value: string, flags: Record<string, unknown> = {}) => getVerb("config set")!.run(testContext(home, undefined, { yes: false, ...flags, args: { key: "default-profile", value } }), coerceArgs(getVerb("config set")!, { key: "default-profile", value }));
const saved = () => JSON.parse(readFileSync(join(home, "config.json"), "utf8")).defaultProfile;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "up-default-"));
  mkdirSync(join(home, "profiles"), { recursive: true });
  writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, defaultChain: 42, controller: { address: KEY, backend: "memory", createdAt: "2026-12-19T09:00:00.000Z" }, defaultProfile: HUMANS }));
});

describe("config set default-profile", () => {
  it("the agent's own profile, deployed from this state folder: saved without a code (also without --yes)", async () => {
    record(OWN, deployment());
    const r: any = await set(OWN);
    expect(r.data).toEqual({ saved: "default-profile", ownProfile: true });
    expect(saved()).toBe(OWN);
  });
  it("its preview says that no code will be needed and saves nothing", async () => {
    record(OWN, deployment());
    const ctx = testContext(home, undefined, { yes: false, dryRun: true });
    const r: any = await getVerb("config set")!.run(ctx, coerceArgs(getVerb("config set")!, { key: "default-profile", value: OWN }));
    expect(r.data).toEqual({ dryRun: true, key: "default-profile", ownProfile: true });
    expect(ctx.issuedApprovals!()).toEqual([]);
    expect(saved()).toBe(HUMANS);
  });
  it("any other address keeps the CONFIG code, and the code's sentence names the address", async () => {
    // --yes is not enough
    await expect(set(OTHER_KEY, { yes: true })).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    const e = await set(OTHER_KEY).then(() => undefined, (x) => x);
    expect(e).toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "CONFIG" } } });
    expect(e.details.approval.say).toContain("I'd like to make 0x1000…0033 the profile I act for by default (instead of 0x1000…0022).");
    expect(saved()).toBe(HUMANS);
    // with the human's code it is saved
    await set(OTHER_KEY, { approval: e.details.approval.reply });
    expect(saved()).toBe(OTHER_KEY);
  });
  it.each([
    ["a profile the agent only joined (the human's own)", () => record(OWN, { joined: { at: "2026-12-19T10:00:00.000Z" } })],
    ["no record at all", () => {}],
    ["a manifest that was never deployed (precomputed only)", () => record(OWN, deployment({ deployments: {} }))],
    ["a deployment that did not finish", () => record(OWN, deployment({ deployments: { "42": { status: "pending", deployer: KEY } } }))],
    ["a deployment by a key that is not this folder's", () => record(OWN, deployment({ deployments: { "42": { status: "deployed", txHash: "0x01", deployer: OTHER_KEY } } }))],
    ["a manifest whose first controller is not this folder's key (deployed for someone else)", () => record(OWN, deployment({ controller: OTHER_KEY }))],
    ["a manifest of another profile under this file name", () => record(OWN, deployment({ profile: HUMANS }))],
    ["a damaged record", () => writeFileSync(join(home, "profiles", `${OWN.toLowerCase()}.json`), "{not json")],
  ])("needs the code: %s", async (_name, arrange) => {
    arrange();
    await expect(set(OWN, { yes: true })).rejects.toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "CONFIG" } } });
    expect(saved()).toBe(HUMANS);
  });
  it("what the agent passes can never make it true: the proof reads only the state folder", async () => {
    const { ownDeployedProfile } = await import("../../../src/explain/run.ts");
    record(OWN, deployment());
    const ctx = testContext(home);
    expect(await ownDeployedProfile(ctx, OWN)).toBe(true);
    expect(await ownDeployedProfile(ctx, HUMANS)).toBe(false);
    expect(ownDeployedProfile.length).toBe(2); // (context, address): no claim, no flag
  });
  it("the other human-decided settings keep their code", async () => {
    const alias = getVerb("config set")!.run(testContext(home, undefined, { yes: true }), coerceArgs(getVerb("config set")!, { key: "alias", value: `mine=${OWN}` }));
    await expect(alias).rejects.toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "CONFIG" } } });
  });
});

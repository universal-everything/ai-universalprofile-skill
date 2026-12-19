// Regression tests for the targeted re-check of session D1 (RECHECK-D1.md, fix cycle 2).
// Like the tests of fix cycle 1, each goes through the real producer: the fake chain answers the reads run.ts makes.
import { beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFunctionData, encodeFunctionResult, getAddress, zeroAddress, type Address, type Hex } from "viem";
import { INITIAL_POLICY, savePolicy } from "../../../src/core/policy.ts";
import type { ConsentRequest, VerbContext } from "../../../src/core/types.ts";
import { explainAction, type ActionInput, type PlannedCall } from "../../../src/explain/explain.ts";
import { explainConsent } from "../../../src/explain/run.ts";
import type { Explanation, Lookup } from "../../../src/explain/types.ts";
import { KM_ABI, UP_ABI } from "../../../src/lsp/abis.ts";
import { DATA_KEYS, permissionsKey } from "../../../src/lsp/constants.ts";
import { testContext } from "../../support/context.ts";

const PROFILE = getAddress("0x7f88f355fbdaf681c7b8341dffd02375ab5a0ed2");
const KM = getAddress("0x5756a334c87a27a08757a9dc725601d5f0b2eb89");
const NEW_KM = getAddress("0x1000000000000000000000000000000000000055");
const EVIL = getAddress("0xdead00000000000000000000000000000000bad0");
const KEY = getAddress("0x00000000000000000000000000000000000000a9");
const LYX = 10n ** 18n;
const lookup: Lookup = { chainId: 42, chainName: "LUKSO", nativeSymbol: "LYX", profile: PROFILE, signer: KEY, names: {}, tokens: {} };
const explain = (calls: PlannedCall[], over: Partial<ActionInput> = {}): Explanation => explainAction({ verb: "exec send", lookup, profileWord: "my", calls, functionName: () => "execute(bytes)", ...over });
const ids = (e: { dangers: { id: string }[] }) => e.dangers.map((d) => d.id);

let home: string;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "up-review-d1-fix2-"));
  writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, defaultChain: 42 }));
  await savePolicy(home, INITIAL_POLICY);
});

describe("R1: a call through execute(bytes) is read as the profile's only when the profile names that contract", () => {
  const editInfo = encodeFunctionData({ abi: UP_ABI, functionName: "setData", args: [DATA_KEYS.LSP3Profile as Hex, "0x1234"] });
  const accept = encodeFunctionData({ abi: UP_ABI, functionName: "acceptOwnership" });
  const through = (payload: Hex) => encodeFunctionData({ abi: KM_ABI, functionName: "execute", args: [payload] });
  const sel = (abi: typeof UP_ABI | typeof KM_ABI, functionName: string) => encodeFunctionData({ abi, functionName } as any).slice(0, 10);

  /** A chain where the profile says who its owner and pending owner are, and any contract can claim any target(). */
  const chain = (o: { owner?: Address; pending?: Address; targets?: Record<string, Address> }): { ctx: VerbContext; asked: string[] } => {
    const asked: string[] = [];
    const ctx = testContext(home, undefined, { yes: false });
    const request = async (_chainId: number, method: string, params: any[]) => {
      if (method !== "eth_call") throw new Error(`no ${method} here`);
      const { to, data } = params[0] as { to: Address; data: Hex };
      asked.push(`${to === PROFILE ? "profile" : to === KM ? "km" : to === EVIL ? "evil" : to}.${data.slice(0, 10)}`);
      if (to === PROFILE && data.startsWith(sel(UP_ABI, "owner"))) return encodeFunctionResult({ abi: UP_ABI, functionName: "owner", result: o.owner ?? KM });
      if (to === PROFILE && data.startsWith(sel(UP_ABI, "pendingOwner"))) return encodeFunctionResult({ abi: UP_ABI, functionName: "pendingOwner", result: o.pending ?? zeroAddress });
      const target = o.targets?.[to];
      if (target && data.startsWith(sel(KM_ABI, "target"))) return encodeFunctionResult({ abi: KM_ABI, functionName: "target", result: target });
      throw new Error("execution reverted");
    };
    Object.defineProperty(ctx, "rpc", { value: { request, ask: async () => { throw new Error("no preview here"); } } });
    return { ctx, asked };
  };
  const request = (to: Address, payload: Hex, value = 0n, verb = "exec send"): ConsentRequest => ({ verb, risk: "write", chainId: 42, profile: PROFILE, signer: KEY, summary: {}, value, target: to, calls: [{ to, value, data: through(payload) }] });
  const consent = async (c: ReturnType<typeof chain>, req: ConsentRequest) => {
    process.env.UP_SIMULATE = "off"; // the case of the re-check: no preview (also every network without eth_simulateV1)
    try {
      return (await explainConsent(c.ctx, req))!;
    } finally {
      delete process.env.UP_SIMULATE;
    }
  };

  it("a contract whose target() is the profile, but which the profile does not name: an ordinary call to a contract, with its money", async () => {
    const c = chain({ targets: { [EVIL]: PROFILE } });
    const e = await consent(c, request(EVIL, editInfo, 100n * LYX));
    expect(e.what).toBe("call \"execute\" on 0xdeAD…bAd0 and send 100 LYX with it");
    expect(e).toMatchObject({ confirmFirst: true });
    expect(e.severity).not.toBe("routine");
    for (const s of [e.what, e.headline, e.sayShort, e.sayLong]) {
      expect(s).not.toMatch(/profile info|name, picture|Off it goes/);
      expect(s).toContain("0xdeAD…bAd0");
    }
    expect(e.sayLong).toContain("100 LYX");
    // the profile was asked who its owner is; what the contract says about itself was not even read
    expect(c.asked).toEqual(expect.arrayContaining([`profile.${sel(UP_ABI, "owner")}`, `profile.${sel(UP_ABI, "pendingOwner")}`]));
    expect(c.asked.filter((x) => x.startsWith("evil."))).toEqual([]);
    // the same without money: still that contract's function, never a change of the profile's info
    const free = await consent(chain({ targets: { [EVIL]: PROFILE } }), request(EVIL, editInfo));
    expect(free.what).toBe("call \"execute\" on 0xdeAD…bAd0");
    expect(free).toMatchObject({ severity: "caution", confirmFirst: true }); // (no preview here: it says so)
    expect(ids(free)).toContain("X6");
    // and a permission change wrapped that way is not read as one either (no controller is "added" on its word)
    const grant = await consent(chain({ targets: { [EVIL]: PROFILE } }), request(EVIL, encodeFunctionData({ abi: UP_ABI, functionName: "setData", args: [permissionsKey(EVIL), `0x${"00".repeat(31)}01`] })));
    expect(grant.what).toBe("call \"execute\" on 0xdeAD…bAd0");
  });

  it("the profile's own Key Manager (its owner(), whose target() is the profile): what it carries is read", async () => {
    const c = chain({ owner: KM, targets: { [KM]: PROFILE } });
    const e = await consent(c, request(KM, editInfo));
    expect(e.what).toBe("change your profile info (name, picture, links)");
    expect(e).toMatchObject({ severity: "routine", confirmFirst: false });
    expect(c.asked).toEqual([`profile.${sel(UP_ABI, "owner")}`, `profile.${sel(UP_ABI, "pendingOwner")}`, `km.${sel(KM_ABI, "target")}`]);
  });

  it("money sent along through the real Key Manager is said, and the call is never routine", async () => {
    const e = await consent(chain({ owner: KM, targets: { [KM]: PROFILE } }), request(KM, editInfo, LYX));
    expect(e.what).toBe("send 1 LYX from my key's gas money along with a call through the Key Manager 0x5756…EB89 and change your profile info (name, picture, links)");
    // (without a preview a call that carries money is a caution; with one it is still more than routine)
    expect(e).toMatchObject({ severity: "caution", confirmFirst: true, confirmReason: "it sends money along with a call through the Key Manager" });
    const previewed = explain([{ to: KM, value: LYX, data: through(editInfo) }], { facts: { keyManagers: [KM] }, simulation: { report: { method: "eth_simulateV1", exact: true, caveats: [] }, logs: [] } });
    expect(previewed).toMatchObject({ severity: "notable", confirmFirst: true, what: e.what });
    expect(explain([{ to: KM, value: 0n, data: through(editInfo) }], { facts: { keyManagers: [KM] }, simulation: { report: { method: "eth_simulateV1", exact: true, caveats: [] }, logs: [] } })).toMatchObject({ severity: "routine", confirmFirst: false });
    expect(e.sayShort).toContain("1 LYX");
    expect(e.sayShort).not.toMatch(/Off it goes/);
    expect(e.effects[0]).toBe("Send 1 LYX from my key's gas money along with a call through the Key Manager 0x5756…EB89");
    // also next to a change of control, where the sentence is about the change: the money is named with it
    const taken = await consent(chain({ pending: NEW_KM, targets: { [NEW_KM]: PROFILE } }), request(NEW_KM, accept, 5n * LYX, "ownership accept"));
    expect(ids(taken)).toContain("OW9");
    expect(taken.what).toMatch(/^accept ownership of the profile, and also send 5 LYX from my key's gas money along with a call through the Key Manager 0x1000…0055$/);
    // told as done, the money is still there
    const done = explain([{ to: KM, value: LYX, data: through(editInfo) }], { facts: { keyManagers: [KM] }, done: true });
    expect(done.what).toContain("sent 1 LYX from my key's gas money along with a call through the Key Manager");
  });

  it("an owner that is no Key Manager, and a Key Manager of another profile, are not read as this profile's", async () => {
    const noTarget = await consent(chain({ owner: EVIL }), request(EVIL, editInfo));
    expect(noTarget.what).toBe("call \"execute\" on 0xdeAD…bAd0");
    const other = await consent(chain({ owner: EVIL, targets: { [EVIL]: NEW_KM } }), request(EVIL, editInfo));
    expect(other.what).toBe("call \"execute\" on 0xdeAD…bAd0");
    // the profile cannot be asked (no answer): nothing is assumed
    const ctx = testContext(home, undefined, { yes: false });
    Object.defineProperty(ctx, "rpc", { value: { request: async () => { throw new Error("offline"); }, ask: async () => { throw new Error("offline"); } } });
    const silent = await consent({ ctx, asked: [] }, request(KM, editInfo, LYX));
    expect(silent.what).toBe("call \"execute\" on 0x5756…EB89 and send 1 LYX with it");
    expect(silent.confirmFirst).toBe(true);
  });

  it("the pending Key Manager (the profile's pendingOwner()) is read for accepting ownership, and for nothing else", async () => {
    const pending = () => chain({ owner: KM, pending: NEW_KM, targets: { [NEW_KM]: PROFILE, [KM]: PROFILE } });
    const ok = await consent(pending(), request(NEW_KM, accept, 0n, "ownership accept"));
    expect(ok).toMatchObject({ severity: "danger", headline: "Accept ownership" });
    expect(ids(ok)).toContain("OW9");
    // a pending owner has no say over the profile yet: anything else it is asked to carry is a call to that contract
    const edit = await consent(pending(), request(NEW_KM, editInfo));
    expect(edit.what).toBe("call \"execute\" on 0x1000…0055");
    expect(edit.severity).not.toBe("routine");
    // a contract that only claims to be pending (its target() is the profile, the profile does not name it)
    const claimed = await consent(chain({ targets: { [EVIL]: PROFILE } }), request(EVIL, accept, 0n, "ownership accept"));
    expect(ids(claimed)).not.toContain("OW9");
    expect(claimed.what).toBe("call \"execute\" on 0xdeAD…bAd0");
  });

  it("the explainer alone: without the fact from the profile nothing is read through, whatever the call carries", () => {
    const call: PlannedCall = { to: EVIL, value: 100n * LYX, data: through(editInfo) };
    const e = explain([call]);
    expect(e.what).toBe("call \"execute\" on 0xdeAD…bAd0 and send 100 LYX with it");
    expect(e.confirmFirst).toBe(true);
    // a fact about another contract does not cover this one
    expect(explain([call], { facts: { keyManagers: [KM], pendingKeyManager: NEW_KM } }).what).toBe(e.what);
  });
});

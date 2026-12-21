// The mobile app's risk model, ported (src/explain/risk.ts). The fixtures are the worked examples of
// "Risk model and copy" §3.4 with the v3 answers of §8 applied, translated from "this phone" to "the agent's key",
// and at least one fixture per warning the port carries.
import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { ALL_PERMISSIONS, CALLTYPE, DATA_KEYS, INTERFACE_IDS, PERMISSIONS as P, WILDCARD_ADDRESS, WILDCARD_BYTES4, allowedCallsKey, allowedDataKeysKey, extensionKey, permissionsArrayIndexKey, permissionsKey, uint128Hex } from "../../../src/lsp/constants.ts";
import { encodeAllowedCalls, encodeAllowedDataKeys } from "../../../src/lsp/allowed.ts";
import { toBytes32 } from "../../../src/lsp/permissions.ts";
import { assessPermissionsChange, buildChange, describeAllowedEntry, type Assessment, type ModuleChange, type Snapshot } from "../../../src/explain/risk.ts";
import { PERMISSION_COPY, WARNING } from "../../../src/explain/copy.ts";
import { PERMISSION_NAMES } from "../../../src/lsp/constants.ts";

const AGENT = "0x00000000000000000000000000000000000000A9" as Address; // "this phone" of the app: the agent's own key
const URD = "0x7870C5B8BC9572A8001C3f96f7ff59961B23500D" as Address; // the test profile's Universal Receiver delegate
const D1 = "0x00000000000000000000000000000000000000d1" as Address; // "disposable-1"
const HUMAN = "0x00000000000000000000000000000000000000b0" as Address;
const TOKEN = "0x00000000000000000000000000000000000000cc" as Address;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const text = { P: "my", cur: "LYX", names: { who: (a: string) => (a.toLowerCase() === AGENT.toLowerCase() ? "my key" : short(a)) } };

/** The simulator state of §3.4: the agent's key is the only admin; 0x7870 holds 0x360000 (SUPER_SETDATA, SETDATA, DECRYPT, SIGN). */
function snapshot(extra: Record<string, { permissions?: bigint; allowedCalls?: Hex; allowedData?: Hex; listed?: boolean; kind?: "key" | "recovery" | "contract" }> = {}, o: { admins?: Address[] } = {}): Snapshot {
  const list: Address[] = [AGENT, URD];
  const controllers: Snapshot["controllers"] = {
    [AGENT.toLowerCase()]: { permissions: toBytes32(ALL_PERMISSIONS), allowedCalls: "0x", allowedData: "0x", kind: "key" },
    [URD.toLowerCase()]: { permissions: toBytes32(0x360000n), allowedCalls: "0x", allowedData: "0x" },
  };
  for (const a of o.admins ?? []) {
    list.push(a);
    controllers[a.toLowerCase()] = { permissions: toBytes32(P.ADDCONTROLLER | P.EDITPERMISSIONS), allowedCalls: "0x", allowedData: "0x", kind: "key" };
  }
  for (const [a, s] of Object.entries(extra)) {
    if (s.listed !== false) list.push(a as Address);
    controllers[a.toLowerCase()] = { permissions: s.permissions === undefined ? "0x" : toBytes32(s.permissions), allowedCalls: s.allowedCalls ?? "0x", allowedData: s.allowedData ?? "0x", ...(s.kind ? { kind: s.kind } : {}) };
  }
  return { state: "fresh", list, controllers, data: {}, universalReceiver: URD };
}
const add = (address: Address, permissions: bigint, n = 2): { key: Hex; value: Hex }[] => [
  { key: DATA_KEYS["AddressPermissions[]"], value: uint128Hex(n + 1) },
  { key: permissionsArrayIndexKey(n), value: address.toLowerCase() as Hex },
  { key: permissionsKey(address), value: toBytes32(permissions) },
];
const assess = (snap: Snapshot, writes: { key: Hex; value: Hex }[], modules: ModuleChange[] = []): Assessment => assessPermissionsChange(buildChange(snap, writes, { agentKey: AGENT, modules }), text);
const ids = (a: Assessment) => a.warnings.map((w) => w.id);
const lsp7Transfer = { callTypes: CALLTYPE.CALL, address: TOKEN, standard: INTERFACE_IDS.LSP7DigitalAsset, selector: "0x760d9bba" };
const anyLsp8 = { callTypes: CALLTYPE.CALL, address: WILDCARD_ADDRESS, standard: INTERFACE_IDS.LSP8IdentifiableDigitalAsset, selector: WILDCARD_BYTES4 };

describe("levels (§8.1 v3, with the 7 December extension decision)", () => {
  it("every LSP6 permission has a name, a subtext and its level", () => {
    for (const n of PERMISSION_NAMES) expect(PERMISSION_COPY[n], n).toBeDefined();
    const level = (l: number) => PERMISSION_NAMES.filter((n) => PERMISSION_COPY[n].level === l).sort();
    expect(level(3)).toEqual(["ADDCONTROLLER", "ADDEXTENSIONS", "CHANGEEXTENSIONS", "CHANGEOWNER", "DELEGATECALL", "EDITPERMISSIONS", "SUPER_DELEGATECALL"]);
    expect(level(2)).toEqual(["SUPER_CALL", "SUPER_TRANSFERVALUE"]);
    // Q5: SUPER_SETDATA is caution, not red; SIGN is caution (it can log in to websites)
    expect(level(1)).toEqual(["ADDUNIVERSALRECEIVERDELEGATE", "CALL", "CHANGEUNIVERSALRECEIVERDELEGATE", "DEPLOY", "REENTRANCY", "SIGN", "SUPER_SETDATA", "TRANSFERVALUE", "_4337_PERMISSION"]);
    expect(level(0)).toEqual(["DECRYPT", "ENCRYPT", "EXECUTE_RELAY_CALL", "SETDATA", "STATICCALL", "SUPER_STATICCALL"]);
  });
  it("no copy says \"device or app\": the app's rename is not adopted here", () => {
    for (const c of Object.values(PERMISSION_COPY)) expect(`${c.name} ${c.subtext}`).not.toMatch(/devices? (or|and) apps?|this phone/i);
    // W18 is the app's older text, kept unchanged: there "device or app" means what uses the controller, not the controller
    for (const [id, w] of Object.entries(WARNING)) expect(w.text, id).not.toMatch(id === "W18" ? /this phone|slide|tap / : /\bdevices? or apps?\b|this phone|slide|tap /i);
  });
});

describe("worked examples of the mobile risk model (§3.4, v3)", () => {
  it("A01: add SIGN → level 1, Add controller, the sign-in note (W33), two-step confirm for a new controller", () => {
    const a = assess(snapshot(), add(D1, P.SIGN));
    expect(a).toMatchObject({ level: 1, severity: "caution", tag: "Add controller", confirm: "double", lockout: false, invalid: false });
    expect(a.blocks[0]).toMatchObject({ action: "add", added: ["SIGN"] });
    expect(ids(a)).toEqual(["W33"]);
  });

  it("A02: add SUPER_SETDATA, SETDATA, SIGN, EXECUTE_RELAY_CALL → level 1 (Q5), one row for the pair (R17), no W9", () => {
    const a = assess(snapshot(), add(D1, P.SUPER_SETDATA | P.SETDATA | P.SIGN | P.EXECUTE_RELAY_CALL));
    expect(a).toMatchObject({ level: 1, severity: "caution", confirm: "double" });
    expect(a.blocks[0].added).toEqual(["SUPER_SETDATA", "SIGN", "EXECUTE_RELAY_CALL"]); // SETDATA is folded into Super profile data
    expect(ids(a)).toEqual(["W3v3", "W33"]);
    expect(ids(a)).not.toContain("W9b");
    expect(a.warnings[0].text).toMatch(/but not its controllers\. Limiting it to specific profile data would be safer\./);
  });

  it("A03: all 23 bits → level 3; full control with every reason, unrestricted assets, five pairs collapsed", () => {
    const all = PERMISSION_NAMES.filter((n) => n !== "_4337_PERMISSION").reduce((m, n) => m | P[n], 0n);
    const a = assess(snapshot(), add(D1, all));
    expect(a).toMatchObject({ level: 3, severity: "danger", confirm: "double" });
    for (const reg of ["CALL", "TRANSFERVALUE", "STATICCALL", "DELEGATECALL", "SETDATA"]) expect(a.blocks[0].added).not.toContain(reg);
    expect(ids(a).slice(0, 2)).toEqual(["W1", "W2c"]);
    const w1 = a.warnings[0].text;
    expect(w1).toMatch(/could take over the profile/);
    expect(w1).toMatch(/give my profile to someone else/); // W1a
    expect(w1).toMatch(/add new controllers with any permissions/); // W1b
    expect(w1).toMatch(/including its own/); // W1c
    expect(w1).toMatch(/current Key Manager blocks this, but a new Key Manager could allow it/); // W1e (Q1)
    expect(ids(a)).toContain("W5i"); // "Never do this unless you started it yourself."
  });

  it("A04: CALL with one entry (LSP7 transfer on one token) → level 1, no warning, the limit in words", () => {
    const a = assess(snapshot(), [...add(D1, P.CALL), { key: allowedCallsKey(D1), value: encodeAllowedCalls([lsp7Transfer]) }]);
    expect(a).toMatchObject({ level: 1, severity: "caution" });
    expect(a.warnings.filter((w) => w.tone !== "info")).toEqual([]);
    expect(a.blocks[0].scopeAdded).toEqual([`send tokens with ${short(TOKEN)} (LSP7)`]);
  });

  it("A05: SETDATA with LSP3Profile and the LSP5 map prefix → level 0, the identity note", () => {
    const a = assess(snapshot(), [...add(D1, P.SETDATA), { key: allowedDataKeysKey(D1), value: encodeAllowedDataKeys([DATA_KEYS.LSP3Profile, DATA_KEYS.LSP5ReceivedAssetsMapPrefix]) }]);
    expect(a).toMatchObject({ level: 0, severity: "notable" });
    expect(a.warnings).toEqual([]);
    expect(a.blocks[0].scopeAdded[0]).toBe("change your profile info (name, picture, links) (can change the name and picture)");
    expect(a.blocks[0].scopeAdded[1]).toBe("change your received assets list (any address)");
  });

  it("A08: 0x7f3f7f → level 3; W1 without the delegate-call reason, W2c", () => {
    const a = assess(snapshot(), add(D1, ALL_PERMISSIONS));
    expect(a.level).toBe(3);
    expect(a.warnings[0].text).not.toMatch(/run any code inside/);
    expect(ids(a)).toEqual(expect.arrayContaining(["W1", "W2c"]));
  });

  it("A09: SIGN without a list entry → W13 (it can still use the permissions, F14)", () => {
    const a = assess(snapshot(), [{ key: permissionsKey(D1), value: toBytes32(P.SIGN) }]);
    expect(a).toMatchObject({ level: 1, tag: "Add controller" });
    expect(a.blocks[0].warnings.map((w) => w.id)).toEqual(["W13"]);
  });

  it.each([
    ["C01", "CHANGEOWNER", /give my profile to someone else/],
    ["C02", "ADDCONTROLLER", /add new controllers with any permissions/],
    ["C03", "EDITPERMISSIONS", /change any controller's permissions, including its own/],
    ["C04", "ADDEXTENSIONS", /add code that moves tokens out of my profile/],
    ["C05", "CHANGEEXTENSIONS", /replace an existing extension with code that moves my tokens/],
    ["C15", "SUPER_DELEGATECALL", /a new Key Manager could allow it/],
    ["C16", "DELEGATECALL", /a new Key Manager could allow it/],
  ] as const)("%s: +%s on an existing controller → level 3, W1 with its one reason, no W16", (_id, name, reason) => {
    const a = assess(snapshot({ [D1]: { permissions: P.SIGN } }), [{ key: permissionsKey(D1), value: toBytes32(P.SIGN | P[name]) }]);
    expect(a).toMatchObject({ level: 3, severity: "danger", tag: "Update permissions", confirm: "double" });
    expect(a.blocks[0]).toMatchObject({ action: "edit", edit: "grant", added: [name] });
    expect(a.warnings[0].id).toBe("W1");
    expect(a.warnings[0].text).toMatch(reason);
    expect(ids(a)).not.toContain("W16");
  });

  it.each([["C06", "ADDUNIVERSALRECEIVERDELEGATE"], ["C07", "CHANGEUNIVERSALRECEIVERDELEGATE"]] as const)("%s: +%s → level 1, W14", (_id, name) => {
    const a = assess(snapshot({ [D1]: { permissions: P.SIGN } }), [{ key: permissionsKey(D1), value: toBytes32(P.SIGN | P[name]) }]);
    expect(a).toMatchObject({ level: 1, severity: "caution" });
    expect(ids(a)).toEqual(["W14"]);
  });

  it("C08: +REENTRANCY → level 1, W7", () => {
    const a = assess(snapshot({ [D1]: { permissions: P.SIGN } }), [{ key: permissionsKey(D1), value: toBytes32(P.SIGN | P.REENTRANCY) }]);
    expect(a).toMatchObject({ level: 1 });
    expect(ids(a)).toEqual(["W7"]);
  });

  it("C11: +SUPER_CALL → level 2, W2a with the nudge to a limited controller (N1)", () => {
    const a = assess(snapshot({ [D1]: { permissions: P.SIGN } }), [{ key: permissionsKey(D1), value: toBytes32(P.SIGN | P.SUPER_CALL) }]);
    expect(a).toMatchObject({ level: 2, severity: "danger", confirm: "double" });
    expect(a.warnings[0].id).toBe("W2a");
    expect(a.warnings[0].text).toMatch(/can call any smart contract as my profile.*A controller limited to specific contracts would be safer\./);
  });

  it("W2b: +SUPER_TRANSFERVALUE alone → any amount of the coin", () => {
    const a = assess(snapshot({ [D1]: { permissions: P.SIGN } }), [{ key: permissionsKey(D1), value: toBytes32(P.SIGN | P.SUPER_TRANSFERVALUE) }]);
    expect(a.warnings[0]).toMatchObject({ id: "W2b", tone: "danger" });
    expect(a.warnings[0].text).toMatch(/can transfer any amount of LYX out of my profile/);
  });

  it("C12: +CALL without entries → level 0 (R4a), W9a: it can't call anything yet", () => {
    const a = assess(snapshot({ [D1]: { permissions: P.SIGN } }), [{ key: permissionsKey(D1), value: toBytes32(P.SIGN | P.CALL) }]);
    expect(a).toMatchObject({ level: 0, severity: "notable", confirm: "single" });
    expect(ids(a)).toEqual(["W9a"]);
  });

  it("W9b: +SETDATA without allowed data → it can't change any data yet", () => {
    const a = assess(snapshot({ [D1]: { permissions: P.SIGN } }), [{ key: permissionsKey(D1), value: toBytes32(P.SIGN | P.SETDATA) }]);
    expect(a.level).toBe(0);
    expect(ids(a)).toEqual(["W9b"]);
  });

  it("C13: +SUPER_STATICCALL → level 0, no warning, one confirmation (Q18, Q27)", () => {
    const a = assess(snapshot({ [D1]: { permissions: P.SIGN } }), [{ key: permissionsKey(D1), value: toBytes32(P.SIGN | P.SUPER_STATICCALL) }]);
    expect(a).toMatchObject({ level: 0, confirm: "single" });
    expect(a.warnings).toEqual([]);
  });

  it("C18/C19/C21/C22: nothing changes → level 0, only W15; SETDATA while SUPER_SETDATA is held is a no-op too", () => {
    const same = assess(snapshot(), [{ key: permissionsKey(URD), value: toBytes32(0x360000n) }]);
    expect(same).toMatchObject({ level: 0, severity: "notable" });
    expect(same.blocks[0]).toMatchObject({ action: "edit", edit: "noop" });
    expect(ids(same)).toEqual(["W15"]);
  });

  it("C20: +ENCRYPT → level 0, no warning (the app showed a red notice before)", () => {
    const a = assess(snapshot(), [{ key: permissionsKey(URD), value: toBytes32(0x360000n | P.ENCRYPT) }]);
    expect(a).toMatchObject({ level: 0, severity: "notable" });
    expect(a.warnings).toEqual([]);
  });

  it("D01: drop SETDATA while SUPER_SETDATA stays → no effect (W11c), nothing is listed as lost", () => {
    const a = assess(snapshot(), [{ key: permissionsKey(URD), value: toBytes32(0x360000n & ~P.SETDATA) }]);
    expect(a.blocks[0].removed).toEqual([]);
    expect(ids(a)).toContain("W11c");
    expect(a.warnings.find((w) => w.id === "W11c")!.text).toBe("No effect: it keeps Super profile data.");
  });

  it("D04: mixed (+STATICCALL +ENCRYPT, −SUPER_SETDATA −SETDATA) → Change permissions, W17, amber not red", () => {
    const a = assess(snapshot(), [{ key: permissionsKey(URD), value: toBytes32((0x360000n | P.STATICCALL | P.ENCRYPT) & ~(P.SUPER_SETDATA | P.SETDATA)) }]);
    expect(a).toMatchObject({ tag: "Change permissions", severity: "caution", confirm: "double", lockout: false });
    expect(a.blocks[0]).toMatchObject({ edit: "mixed", removed: ["SUPER_SETDATA", "SETDATA"] });
    expect(ids(a)).toContain("W17");
    expect(a.warnings.find((w) => w.id === "W17")!.tone).toBe("caution");
  });

  it("E03/E08 on the simulator state: a dormant wide entry (no CALL bit) → level 1, W8d, \"not in use yet\"", () => {
    const a = assess(snapshot({ [D1]: { permissions: P.SIGN } }), [{ key: allowedCallsKey(D1), value: encodeAllowedCalls([anyLsp8]) }]);
    expect(a).toMatchObject({ level: 1, severity: "caution" });
    expect(ids(a)).toEqual(["W8d"]);
    expect(a.blocks[0].scopeAdded[0]).toMatch(/any LSP8 contract \(not in use yet\)$/);
  });

  it("E08 with CALL held: an active wide entry → level 2, W8a (every NFT)", () => {
    const a = assess(snapshot({ [D1]: { permissions: P.SIGN | P.CALL, allowedCalls: encodeAllowedCalls([lsp7Transfer]) } }), [{ key: allowedCallsKey(D1), value: encodeAllowedCalls([lsp7Transfer, anyLsp8]) }]);
    expect(a).toMatchObject({ level: 2, severity: "danger" });
    expect(a.warnings[0]).toMatchObject({ id: "W8a", tone: "danger" });
    expect(a.warnings[0].text).toMatch(/may use any LSP8 contract, not just one\. With "transfer" that means every NFT the profile owns\./);
  });

  it("the two-step pattern: a wide list written dormant, CALL granted later → that grant activates it (W8, not plain level 1)", () => {
    const anyLsp7 = { ...anyLsp8, standard: INTERFACE_IDS.LSP7DigitalAsset };
    const a = assess(snapshot({ [D1]: { permissions: P.SIGN, allowedCalls: encodeAllowedCalls([anyLsp7]) } }), [{ key: permissionsKey(D1), value: toBytes32(P.SIGN | P.CALL) }]);
    expect(a.level).toBe(2);
    expect(a.warnings[0].id).toBe("W8");
  });

  it("E09: an entry that allows everything is rejected when used → W10, not a widening", () => {
    const full = `0x0020${"00000002"}${"ff".repeat(20)}${"ffffffff"}${"ffffffff"}` as Hex;
    const a = assess(snapshot({ [D1]: { permissions: P.SIGN | P.CALL } }), [{ key: allowedCallsKey(D1), value: full }]);
    expect(ids(a)).toContain("W10");
    expect(a.level).toBeLessThan(2);
  });

  it("E06: a delegate-call entry without the Delegate call permission → W10b", () => {
    const a = assess(snapshot({ [D1]: { permissions: P.SIGN | P.CALL } }), [{ key: allowedCallsKey(D1), value: encodeAllowedCalls([{ callTypes: CALLTYPE.DELEGATECALL | CALLTYPE.CALL, address: TOKEN, standard: WILDCARD_BYTES4, selector: WILDCARD_BYTES4 }]) }]);
    expect(ids(a)).toContain("W10b");
  });

  it("E10 with CALL held: clearing the list is a reduction → W17a; it never becomes unrestricted (F7)", () => {
    const a = assess(snapshot({ [D1]: { permissions: P.SIGN | P.CALL, allowedCalls: encodeAllowedCalls([lsp7Transfer]) } }), [{ key: allowedCallsKey(D1), value: "0x" }]);
    expect(a).toMatchObject({ tag: "Remove permissions", severity: "caution", confirm: "double" });
    expect(a.blocks[0]).toMatchObject({ edit: "revoke" });
    expect(ids(a)).toContain("W17a");
    expect(a.warnings.find((w) => w.id === "W17a")!.text).toMatch(/no longer be able to call any contract.*does not become unrestricted/);
  });

  it("E10 on the simulator state: no list before, none after → no-op (W15)", () => {
    const a = assess(snapshot({ [D1]: { permissions: P.SIGN } }), [{ key: allowedCallsKey(D1), value: "0x" }]);
    expect(a.blocks[0].edit).toBe("noop");
    expect(ids(a)).toEqual(["W15"]);
  });

  it("F04 with SETDATA held: clearing the allowed data → W17b", () => {
    const a = assess(snapshot({ [D1]: { permissions: P.SETDATA, allowedData: encodeAllowedDataKeys([DATA_KEYS.LSP3Profile]) } }), [{ key: allowedDataKeysKey(D1), value: "0x" }]);
    expect(ids(a)).toContain("W17b");
    expect(a.blocks[0].scopeRemoved).toEqual(["change your profile info (name, picture, links)"]);
  });

  it("W11a / W11b: a list written while the Super permission is held is ignored", () => {
    const calls = assess(snapshot({ [D1]: { permissions: P.SUPER_CALL } }), [{ key: allowedCallsKey(D1), value: encodeAllowedCalls([lsp7Transfer]) }]);
    expect(ids(calls)).toContain("W11a");
    const data = assess(snapshot({ [D1]: { permissions: P.SUPER_SETDATA } }), [{ key: allowedDataKeysKey(D1), value: encodeAllowedDataKeys([DATA_KEYS.LSP3Profile]) }]);
    expect(ids(data)).toContain("W11b");
  });

  it("W16: a controller that already has full control gets the context line, and the level of what is granted now", () => {
    const a = assess(snapshot({ [D1]: { permissions: P.ADDCONTROLLER } }), [{ key: permissionsKey(D1), value: toBytes32(P.ADDCONTROLLER | P.SIGN) }]);
    expect(a.level).toBe(1);
    expect(ids(a)).toContain("W16");
  });

  it("H04: the agent's own key loses ADDCONTROLLER and EDITPERMISSIONS and is the only admin → lock-out (W20), W19 turns red", () => {
    const a = assess(snapshot(), [{ key: permissionsKey(AGENT), value: toBytes32(ALL_PERMISSIONS & ~(P.ADDCONTROLLER | P.EDITPERMISSIONS)) }]);
    expect(a).toMatchObject({ lockout: true, severity: "danger", tag: "Remove permissions", confirm: "double" });
    expect(ids(a).slice(0, 3)).toEqual(["W20", "W19a", "W19b"]);
    expect(a.warnings[0].text).toMatch(/lock everyone out of my profile, completely and forever/);
    expect(a.warnings.find((w) => w.id === "W19a")!.tone).toBe("danger");
  });

  it("H04 with another admin left: W19 is amber and there is no lock-out (Q16, R23)", () => {
    const a = assess(snapshot({}, { admins: [HUMAN] }), [{ key: permissionsKey(AGENT), value: toBytes32(ALL_PERMISSIONS & ~(P.ADDCONTROLLER | P.EDITPERMISSIONS)) }]);
    expect(a).toMatchObject({ lockout: false, severity: "caution" });
    expect(a.warnings.find((w) => w.id === "W19a")).toMatchObject({ tone: "caution" });
    expect(a.warnings.find((w) => w.id === "W20s")!.text).toBe("Checked just now on the network: 1 controller with admin rights after this change.");
  });

  it("H05: removing the agent's own key with nobody left → Remove my own key, W20, W21, W23", () => {
    const writes = [{ key: permissionsKey(AGENT), value: "0x" as Hex }, { key: permissionsArrayIndexKey(0), value: URD.toLowerCase() as Hex }, { key: permissionsArrayIndexKey(1), value: "0x" as Hex }, { key: DATA_KEYS["AddressPermissions[]"], value: uint128Hex(1) }];
    const a = assess(snapshot(), writes);
    expect(a).toMatchObject({ tag: "Remove my own key", lockout: true, severity: "danger" });
    expect(a.blocks.find((b) => b.isAgentKey)).toMatchObject({ action: "remove-self" });
    expect(ids(a)).toEqual(expect.arrayContaining(["W20", "W21", "W23"]));
  });

  it("W22: removing the agent's own key while another admin remains → no lock-out, access can be given back", () => {
    const a = assess(snapshot({}, { admins: [HUMAN] }), [{ key: permissionsKey(AGENT), value: "0x" }]);
    expect(a).toMatchObject({ lockout: false, severity: "danger", tag: "Remove my own key" });
    expect(ids(a)).toEqual(expect.arrayContaining(["W21", "W22"]));
    expect(a.warnings.find((w) => w.id === "W22")!.text).toBe("1 controller can still add controllers, so access can be given back from there.");
  });

  it("H10: Permissions = 0x0400 → invalid (W25, W25a: 2 bytes instead of 32)", () => {
    const a = assess(snapshot(), [{ key: permissionsKey(D1), value: "0x0400" }]);
    expect(a).toMatchObject({ invalid: true, severity: "danger" });
    expect(ids(a).slice(0, 2)).toEqual(["W25", "W25a"]);
    expect(a.warnings[1].text).toBe("Its permissions value is 2 bytes long instead of 32.");
  });

  it("W25b / W25c / W25d / W25e: the other validity reasons, as the Key Manager checks them", () => {
    const entry28 = `0x001c${"00".repeat(28)}` as Hex;
    expect(ids(assess(snapshot(), [{ key: allowedCallsKey(D1), value: entry28 }]))).toEqual(expect.arrayContaining(["W25", "W25b"]));
    expect(ids(assess(snapshot(), [{ key: allowedCallsKey(D1), value: "0x0020aabb" }]))).toEqual(expect.arrayContaining(["W25", "W25c"]));
    const key33 = `0x0021${"ab".repeat(33)}` as Hex;
    const d = assess(snapshot(), [{ key: allowedDataKeysKey(D1), value: key33 }]);
    expect(ids(d)).toEqual(expect.arrayContaining(["W25", "W25d"]));
    expect(d.warnings.find((w) => w.id === "W25d")!.text).toBe("An allowed data key is 33 bytes long; the maximum is 32.");
    const e = assess(snapshot(), [...add(D1, P.SIGN).slice(0, 1), { key: permissionsArrayIndexKey(2), value: "0x1234" }, { key: permissionsKey(D1), value: toBytes32(P.SIGN) }]);
    expect(ids(e)).toEqual(expect.arrayContaining(["W25", "W25e"]));
  });

  it("B03: removing the controller that is the Universal Receiver delegate → W18 and W24", () => {
    const writes = [{ key: permissionsKey(URD), value: "0x" as Hex }, { key: permissionsArrayIndexKey(1), value: "0x" as Hex }, { key: DATA_KEYS["AddressPermissions[]"], value: uint128Hex(1) }];
    const a = assess(snapshot(), writes);
    expect(a).toMatchObject({ tag: "Remove controller", severity: "caution", lockout: false, confirm: "double" });
    expect(ids(a)).toEqual(expect.arrayContaining(["W18", "W24"]));
  });

  it("W18a: a removal that leaves the list entry in place says so", () => {
    const a = assess(snapshot({ [D1]: { permissions: P.SIGN } }), [{ key: permissionsKey(D1), value: "0x" }]);
    expect(ids(a)).toEqual(expect.arrayContaining(["W18", "W18a"]));
  });
});

describe("rules beyond the single examples", () => {
  it("R13: the state before could not be read → everything counts as added (W26), and a removal is judged a lock-out", () => {
    const unavailable: Snapshot = { state: "unavailable", list: [], controllers: {}, data: {} };
    const grant = assess(unavailable, [{ key: permissionsKey(D1), value: toBytes32(P.SUPER_CALL) }]);
    expect(grant.level).toBe(2);
    expect(ids(grant)).toContain("W26");
    // An unknown before-state cannot show a removal as harmless. Through buildChange, as the explainer calls it (the
    // review of D1 found that a hand-built input with a state before hid a fail-open here): emptying a controller's
    // permissions is its removal and, with nobody known to keep admin rights, a lock-out in the worst case.
    for (const address of [D1, AGENT]) {
      const removal = assess(unavailable, [{ key: permissionsKey(address), value: "0x" }]);
      expect(removal, address).toMatchObject({ lockout: true, severity: "danger", confirm: "double" });
      expect(removal.blocks[0].action).toBe(address === AGENT ? "remove-self" : "remove");
      expect(ids(removal)).toContain("W20u");
      expect(ids(removal)).not.toContain("W15");
    }
    // taking the admin rights away from a controller (it may be the last admin) is the same worst case
    const downgrade = assess(unavailable, [{ key: permissionsKey(AGENT), value: toBytes32(P.SIGN) }]);
    expect(downgrade).toMatchObject({ lockout: true, severity: "danger" });
    // and an input that does carry a state before, with the chain unreadable, stays a lock-out
    const removal = assessPermissionsChange({ context: "approval", snapshot: "unavailable", agentKey: AGENT, controllers: [{ address: D1, before: { permissions: P.SIGN, allowedCalls: [], allowedData: [], listed: true }, after: { permissions: 0n, allowedCalls: [], allowedData: [], listed: false }, writes: { permissions: true, allowedCalls: false, allowedData: false, listChange: "removed" }, issues: [] }], adminCapableAfter: [], modules: [] }, text);
    expect(removal).toMatchObject({ lockout: true, severity: "danger" });
  });

  it("R23/Q25: a contract with admin rights is named but not counted; an LSP11 recovery contract is counted", () => {
    const CONTRACT = "0x00000000000000000000000000000000000000c7" as Address;
    const lose = [{ key: permissionsKey(AGENT), value: toBytes32(ALL_PERMISSIONS & ~(P.ADDCONTROLLER | P.EDITPERMISSIONS)) }];
    const withContract = assess(snapshot({ [CONTRACT]: { permissions: P.ADDCONTROLLER, kind: "contract" } }), lose);
    expect(withContract.lockout).toBe(true);
    expect(withContract.warnings.find((w) => w.id === "W20c")!.text).toMatch(/not counted as a way back in/);
    const withRecovery = assess(snapshot({ [CONTRACT]: { permissions: P.ADDCONTROLLER, kind: "recovery" } }), lose);
    expect(withRecovery.lockout).toBe(false);
  });

  it("R23: an unlisted controller with admin rights that the action touches counts (F14)", () => {
    const a = assess(snapshot({ [HUMAN]: { permissions: P.EDITPERMISSIONS, listed: false, kind: "key" } }), [{ key: permissionsKey(AGENT), value: toBytes32(P.SIGN) }]);
    expect(a.lockout).toBe(false);
  });

  it("R9/W32: several controllers → one block each, the highest level, Update controllers", () => {
    const a = assess(snapshot({ [D1]: { permissions: P.SIGN } }), [...add(HUMAN, P.SUPER_CALL, 3), { key: permissionsKey(D1), value: "0x" }]);
    expect(a.blocks.map((b) => b.action).sort()).toEqual(["add", "remove"]);
    expect(a).toMatchObject({ level: 2, tag: "Update controllers", severity: "danger" });
    expect(ids(a)).toContain("W32");
  });

  it("R14: after the fact (activity) no approval warnings are given, only validity", () => {
    const done = assessPermissionsChange(buildChange(snapshot(), add(D1, ALL_PERMISSIONS), { agentKey: AGENT, context: "activity" }), text);
    expect(done.warnings).toEqual([]);
    expect(done.level).toBe(3);
    const bad = assessPermissionsChange(buildChange(snapshot(), [{ key: permissionsKey(D1), value: "0x0400" }], { agentKey: AGENT, context: "activity" }), text);
    expect(bad.warnings.map((w) => w.id)).toEqual(["W25", "W25a"]);
  });

  it("an unknown permission bit counts as full control (fail closed)", () => {
    const a = assess(snapshot(), add(D1, 1n << 40n));
    expect(a.level).toBe(3);
    expect(a.warnings[0].text).toMatch(/a permission the skill does not know/);
  });

  it("AllowedCalls in plain words: one action and a named target", () => {
    const names = { who: (a: string) => `${short(a)} (LYX token)`, fn: (s: string) => (s === "0x12345678" ? "stake(uint256)" : undefined) };
    expect(describeAllowedEntry(lsp7Transfer, names)).toBe(`send tokens with ${short(TOKEN)} (LYX token) (LSP7)`);
    expect(describeAllowedEntry({ callTypes: CALLTYPE.CALL, address: TOKEN, standard: WILDCARD_BYTES4, selector: WILDCARD_BYTES4 }, names)).toBe(`use anything on ${short(TOKEN)} (LYX token)`);
    expect(describeAllowedEntry({ callTypes: CALLTYPE.VALUE, address: TOKEN, standard: WILDCARD_BYTES4, selector: WILDCARD_BYTES4 }, names)).toBe(`send coins to ${short(TOKEN)} (LYX token)`);
    expect(describeAllowedEntry({ callTypes: CALLTYPE.STATICCALL, address: WILDCARD_ADDRESS, standard: INTERFACE_IDS.LSP7DigitalAsset, selector: WILDCARD_BYTES4 }, names)).toBe("read from any LSP7 contract");
    expect(describeAllowedEntry({ callTypes: CALLTYPE.CALL, address: TOKEN, standard: WILDCARD_BYTES4, selector: "0x12345678" }, names)).toBe(`call stake on ${short(TOKEN)} (LYX token)`);
    expect(describeAllowedEntry({ callTypes: CALLTYPE.CALL, address: TOKEN, standard: WILDCARD_BYTES4, selector: "0xdeadbeef" }, names)).toMatch(/^call one function \(0xdeadbeef, which I can't name\) on /);
  });
});

describe("ownership, extensions and the asset receiver", () => {
  const PROFILE = "0x00000000000000000000000000000000000000f0" as Address;
  it("OW1 / OW2: transferring the profile's ownership, to an account and to a Key Manager", () => {
    const give = assess(snapshot(), [], [{ kind: "ownership", fn: "transferOwnership", contract: PROFILE, onProfile: true, newOwner: HUMAN }]);
    expect(give).toMatchObject({ level: 3, severity: "danger", tag: "Transfer ownership", confirm: "double" });
    expect(give.warnings[0]).toMatchObject({ id: "OW1" });
    expect(give.warnings[0].text).toMatch(/gives my profile away.*every controller, mine included, stops working/);
    const upgrade = assess(snapshot(), [], [{ kind: "ownership", fn: "transferOwnership", contract: PROFILE, onProfile: true, newOwner: HUMAN, newOwnerIsKeyManager: true }]);
    expect(upgrade.warnings[0]).toMatchObject({ id: "OW2" });
    expect(upgrade.warnings[0].text).toMatch(/Key Manager upgrade starts/);
  });
  it("OW5 / OW6: renouncing; which step it is isn't known unless read, so the final step's text stands (fail closed)", () => {
    expect(assess(snapshot(), [], [{ kind: "ownership", fn: "renounceOwnership", contract: PROFILE, onProfile: true }]).warnings[0].id).toBe("OW6");
    const first = assess(snapshot(), [], [{ kind: "ownership", fn: "renounceOwnership", contract: PROFILE, onProfile: true, renounceFinal: false }]);
    expect(first.warnings[0].id).toBe("OW5");
    expect(first.warnings[0].text).toMatch(/between 200 and 400 blocks/);
  });
  it("OW7 / OW8 / OW9: other contracts the profile owns, and accepting", () => {
    expect(assess(snapshot(), [], [{ kind: "ownership", fn: "acceptOwnership", contract: TOKEN, onProfile: false }])).toMatchObject({ severity: "caution", tag: "Accept ownership" });
    expect(assess(snapshot(), [], [{ kind: "ownership", fn: "transferOwnership", contract: TOKEN, onProfile: false, newOwner: HUMAN }]).warnings[0].id).toBe("OW8");
    expect(assess(snapshot(), [], [{ kind: "ownership", fn: "acceptOwnership", contract: PROFILE, onProfile: true }]).warnings[0].id).toBe("OW9");
  });
  it("E1 / E2 / E3: an extension added, removed, and one for a token transfer (the app's extension gate)", () => {
    const EXT = "0x00000000000000000000000000000000000000e1" as Address;
    const added = assess(snapshot(), [{ key: extensionKey("0x3a871cdd"), value: EXT.toLowerCase() as Hex }]);
    expect(added).toMatchObject({ level: 3, severity: "danger", tag: "Add extension" });
    expect(added.warnings[0].text).toMatch(/New code runs on my profile: calls to validateUserOp on the profile will run code at 0x0000…00e1/);
    const forwarding = assess(snapshot(), [{ key: extensionKey("0x3a871cdd"), value: `${EXT.toLowerCase()}01` as Hex }]);
    expect(forwarding.modules[0].text).toMatch(/LYX sent with these calls is forwarded to it/);
    const removed = assess({ ...snapshot(), data: { [extensionKey("0x3a871cdd")]: EXT.toLowerCase() as Hex } }, [{ key: extensionKey("0x3a871cdd"), value: "0x" }]);
    expect(removed).toMatchObject({ severity: "caution", tag: "Remove extension" });
    expect(removed.warnings[0].id).toBe("E2");
    const gated = assess(snapshot(), [{ key: extensionKey("0xa9059cbb"), value: EXT.toLowerCase() as Hex }]); // ERC-20 transfer(address,uint256)
    expect(gated.warnings[0]).toMatchObject({ id: "E3", tone: "danger" });
    const bad = assess(snapshot(), [{ key: extensionKey("0x3a871cdd"), value: "0x1234" }]);
    expect(bad.invalid).toBe(true);
  });
  it("U1 / U2: the asset receiver changed and removed", () => {
    const NEW = "0x00000000000000000000000000000000000000e2" as Address;
    const changed = assess(snapshot(), [{ key: DATA_KEYS.LSP1UniversalReceiverDelegate, value: NEW.toLowerCase() as Hex }]);
    expect(changed).toMatchObject({ level: 3, severity: "danger", tag: "Change asset receiver" });
    expect(changed.warnings[0].text).toMatch(/will run every time the profile receives LYX, tokens or NFTs\. A faulty one can stop the profile from receiving them\./);
    const removed = assess(snapshot(), [{ key: DATA_KEYS.LSP1UniversalReceiverDelegate, value: "0x" }]);
    expect(removed).toMatchObject({ tag: "Remove asset receiver" });
    expect(removed.warnings[0].id).toBe("U2");
  });
});

describe("every warning the port carries has a fixture above or is reachable", () => {
  it("the warning table has no entry that the assessment never produces", async () => {
    const src = (await import("node:fs")).readFileSync(new URL("../../../src/explain/risk.ts", import.meta.url), "utf8");
    for (const id of Object.keys(WARNING)) expect(src.includes(`"${id}"`), `warning ${id} is never produced`).toBe(true);
  });
});

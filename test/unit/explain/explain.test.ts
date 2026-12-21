// The consequence explainer (src/explain/explain.ts): what an action does and what could go wrong, in plain words.
// One fixture per case of the brief: a send, tokens, approvals (finite, unlimited), controllers and permissions with
// the mobile risk model, the lock-out guard, ownership, receiver and extension changes, unknown calls; the tone
// rules; the "come back first" rule (confirmFirst).
import { describe, expect, it } from "vitest";
import { encodeFunctionData, getAddress, parseAbi, type Address, type Hex } from "viem";
import { explainAction, type ActionInput, type PlannedCall } from "../../../src/explain/explain.ts";
import type { Explanation, Lookup, RawLog } from "../../../src/explain/types.ts";
import type { Snapshot } from "../../../src/explain/risk.ts";
import { ALL_PERMISSIONS, DATA_KEYS, PERMISSIONS as P, extensionKey, permissionsArrayIndexKey, permissionsKey, uint128Hex } from "../../../src/lsp/constants.ts";
import { toBytes32 } from "../../../src/lsp/permissions.ts";
import { UP_ABI } from "../../../src/lsp/abis.ts";
import { NATIVE_LOG_ADDRESS } from "../../../src/explain/changes.ts";

const PROFILE = "0x7F88f355fbDAF681C7B8341DFFD02375ab5A0ed2" as Address;
const KEY = getAddress("0x00000000000000000000000000000000000000a9");
const MARIE = getAddress("0x1234567890abcdef1234567890abcdef12345678");
const TOKEN = getAddress("0x1000000000000000000000000000000000000022");
const DEX = getAddress("0x1000000000000000000000000000000000000033");
const lookup: Lookup = { chainId: 42, chainName: "LUKSO", nativeSymbol: "LYX", profile: PROFILE, signer: KEY, names: { [MARIE.toLowerCase()]: "Marie" }, tokens: { [TOKEN.toLowerCase()]: { symbol: "USDC", decimals: 6, standard: "ERC20" } } };
const LYX = 10n ** 18n;
const call = (to: Address, data: Hex = "0x", value = 0n): PlannedCall => ({ to, value, data, operation: 0 });
const erc20 = parseAbi(["function transfer(address to, uint256 amount)", "function approve(address spender, uint256 amount)", "function setApprovalForAll(address operator, bool approved)"]);
const lsp7 = parseAbi(["function transfer(address from, address to, uint256 amount, bool force, bytes data)", "function authorizeOperator(address operator, uint256 amount, bytes data)"]);
const explain = (calls: PlannedCall[], over: Partial<ActionInput> = {}): Explanation => explainAction({ verb: "exec send", lookup, profileWord: "my", calls, ...over });
const setData = (keys: Hex[], values: Hex[]): Hex => encodeFunctionData({ abi: UP_ABI, functionName: "setDataBatch", args: [keys, values] });
const topic = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const APPROVAL = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";
const uint = (v: bigint) => `0x${v.toString(16).padStart(64, "0")}`;
const sim = (logs: RawLog[], over: Partial<NonNullable<ActionInput["simulation"]>["report"]> = {}): ActionInput["simulation"] => ({ report: { method: "eth_simulateV1", exact: true, caveats: ["This is a simulation against the latest block, not a promise."], ...over }, logs });
const snapshot = (extra: Snapshot["controllers"] = {}, list: Address[] = [KEY]): Snapshot => ({ state: "fresh", list, controllers: { [KEY.toLowerCase()]: { permissions: toBytes32(ALL_PERMISSIONS), allowedCalls: "0x", allowedData: "0x", kind: "key" }, ...extra }, data: {} });

/** UX review M1 (and the brief's tone rule): nothing a human would not read in the short sentence. */
const JARGON = /\bwei\b|\[|\]|0x[0-9a-fA-F]{8}(?![0-9a-fA-F…])|policy\.json|\bchain \d+|\b(maxValuePer|tokenBudgets|selector|calldata|payload)\b/;

describe("sending coins and tokens", () => {
  it("a plain send is routine: amount in coin units, the network's name, the short address with the name", () => {
    const e = explain([call(MARIE, "0x", LYX)]);
    expect(e).toMatchObject({ severity: "routine", emoji: "", confirmFirst: false, reversible: "no", done: false });
    expect(e.headline).toBe("Send 1 LYX to 0x1234…5678 (Marie)");
    expect(e.what).toBe("send 1 LYX from my profile to 0x1234…5678 (Marie)");
    expect(e.sayShort).toBe("I'll send 1 LYX from my profile to 0x1234…5678 (Marie) on LUKSO. Off it goes!");
    expect(e.dangers).toEqual([]);
    expect(e.reversibleNote).toMatch(/can't be taken back/);
    expect(e.sayShort).not.toMatch(JARGON);
  });

  it("with a simulation the effects are what the simulation shows, with the profile's net change and the caveats", () => {
    const logs: RawLog[] = [{ address: NATIVE_LOG_ADDRESS, topics: [TRANSFER, topic(PROFILE), topic(MARIE)], data: uint(LYX) }];
    const e = explain([call(MARIE, "0x", LYX)], { simulation: sim(logs, { block: "9198487" }) });
    expect(e.severity).toBe("routine");
    expect(e.effects).toEqual(["Send 1 LYX from my profile to 0x1234…5678 (Marie)", "In total my profile ends up with 1 LYX less"]);
    expect(e.stateChanges.map((c) => c.kind)).toEqual(["native", "balance"]);
    expect(e.simulation).toMatchObject({ method: "eth_simulateV1", exact: true, block: "9198487" });
    expect(e.sayLong).toMatch(/This is a simulation against the latest block, not a promise\./);
  });

  it("after a real send the same function says what happened, from the receipt's logs", () => {
    const logs: RawLog[] = [{ address: NATIVE_LOG_ADDRESS, topics: [TRANSFER, topic(PROFILE), topic(MARIE)], data: uint(LYX) }];
    const e = explain([call(MARIE, "0x", LYX)], { done: true, simulation: { report: { method: "receipt", exact: true, caveats: [] }, logs } });
    expect(e).toMatchObject({ done: true, confirmFirst: false });
    expect(e.sayShort).toBe("Done ✅ I sent 1 LYX from my profile to 0x1234…5678 (Marie) on LUKSO. Off it went!");
    expect(e.effects[0]).toBe("Sent 1 LYX from my profile to 0x1234…5678 (Marie)");
    expect(e.sayLong).not.toMatch(/What could go wrong/);
  });

  it("a token transfer uses the token's units and symbol; without known decimals it says base units", () => {
    const e = explain([call(TOKEN, encodeFunctionData({ abi: erc20, functionName: "transfer", args: [MARIE, 25_000_000n] }))]);
    expect(e.severity).toBe("routine");
    expect(e.what).toBe("send 25 USDC from my profile to 0x1234…5678 (Marie)");
    const unknown = explainAction({ verb: "token transfer", lookup: { ...lookup, tokens: {} }, calls: [call(TOKEN, encodeFunctionData({ abi: lsp7, functionName: "transfer", args: [PROFILE, MARIE, 5n * LYX, true, "0x"] }))] });
    expect(unknown.what).toBe("send 5,000,000,000,000,000,000 base units of the token at 0x1000…0022 from my profile to 0x1234…5678 (Marie)");
  });

  it("sending to the zero address or to the token's own contract is a danger, never a joke", () => {
    const burn = explain([call("0x0000000000000000000000000000000000000000", "0x", LYX)]);
    expect(burn).toMatchObject({ severity: "danger", confirmFirst: true });
    expect(burn.dangers[0]).toMatchObject({ id: "X8", tone: "danger" });
    expect(burn.sayShort).toMatch(/^🛑 I'd send 1 LYX .* would be destroyed, not sent to anyone\.$/);
    expect(burn.sayShort).not.toMatch(/Off it goes|✅/);
    const self = explain([call(TOKEN, encodeFunctionData({ abi: erc20, functionName: "transfer", args: [TOKEN, 1_000_000n] }))]);
    expect(self.dangers[0].id).toBe("X9");
  });
});

describe("approvals and operators", () => {
  it("a finite allowance: who may take how much, until it is used or taken back; the human hears it first", () => {
    const e = explain([call(TOKEN, encodeFunctionData({ abi: erc20, functionName: "approve", args: [DEX, 100_000_000n] }))]);
    expect(e).toMatchObject({ severity: "caution", confirmFirst: true, reversible: "yes" });
    expect(e.what).toBe("let 0x1000…0033 take up to 100 USDC out of my profile");
    expect(e.dangers[0]).toMatchObject({ id: "X4", tone: "caution" });
    expect(e.dangers[0].text).toBe("0x1000…0033 can take up to 100 USDC out of my profile whenever it wants, without asking again, until it is used up or taken back.");
    expect(e.confirmReason).toBe("it lets someone else take assets out of the profile later");
  });

  it("an unlimited allowance spells out \"could take everything\"", () => {
    const e = explain([call(TOKEN, encodeFunctionData({ abi: erc20, functionName: "approve", args: [DEX, 2n ** 256n - 1n] }))]);
    expect(e).toMatchObject({ severity: "danger", confirmFirst: true });
    expect(e.what).toBe("let 0x1000…0033 take an unlimited amount of USDC out of my profile");
    expect(e.dangers[0].text).toMatch(/could take everything: all USDC in my profile now and all that arrives later, whenever it wants, without asking again/);
    expect(e.sayShort.startsWith("🛑 I'd let 0x1000…0033 take an unlimited amount of USDC out of my profile on LUKSO.")).toBe(true);
  });

  it("an LSP7 operator and \"approve for all\" are the same kind of right; taking a right back is routine", () => {
    const op = explain([call(TOKEN, encodeFunctionData({ abi: lsp7, functionName: "authorizeOperator", args: [DEX, 5_000_000n, "0x"] }))]);
    expect(op.dangers[0].id).toBe("X4");
    const all = explain([call(TOKEN, encodeFunctionData({ abi: erc20, functionName: "setApprovalForAll", args: [DEX, true] }))]);
    expect(all).toMatchObject({ severity: "danger" });
    expect(all.dangers[0].text).toMatch(/every item of USDC in my profile now and every one that arrives later/);
    const revoke = explain([call(TOKEN, encodeFunctionData({ abi: erc20, functionName: "approve", args: [DEX, 0n] }))]);
    expect(revoke).toMatchObject({ severity: "routine", confirmFirst: false });
  });

  it("a right the call did not announce but the simulation shows is a danger of its own", () => {
    const logs: RawLog[] = [{ address: TOKEN, topics: [APPROVAL, topic(PROFILE), topic(DEX)], data: uint(2n ** 256n - 1n) }];
    const e = explain([call(DEX, "0xdeadbeef")], { simulation: sim(logs) });
    expect(e.severity).toBe("danger");
    expect(e.dangers.map((d) => d.id)).toEqual(expect.arrayContaining(["X3", "X1"]));
    expect(e.dangers.find((d) => d.id === "X3")!.text).toMatch(/^The simulation shows a right the call did not announce: 0x1000…0033 may take an UNLIMITED amount of USDC out of my profile/);
  });
});

describe("controllers and permissions (the mobile risk model)", () => {
  const NEW = getAddress("0x1000000000000000000000000000000000000044");
  const addWrites = (perms: bigint): [Hex[], Hex[]] => [[DATA_KEYS["AddressPermissions[]"], permissionsArrayIndexKey(1), permissionsKey(NEW)], [uint128Hex(2), NEW.toLowerCase() as Hex, toBytes32(perms)]];

  it("adding a controller with SUPER_CALL: red, the unrestricted-assets warning, each permission with its subtext", () => {
    const e = explainAction({ verb: "controller add", lookup, profileWord: "my", calls: [], payload: setData(...addWrites(P.SUPER_CALL | P.SIGN)), snapshot: snapshot() });
    expect(e).toMatchObject({ severity: "danger", headline: "Add controller", confirmFirst: true, reversible: "yes" });
    expect(e.what).toBe("add 0x1000…0044 as a controller of my profile with Super call and Sign");
    expect(e.effects).toEqual([
      "Add the controller 0x1000…0044 to my profile",
      "  It gets:",
      "    - Super call: Can call any smart contract as my profile, including its tokens and NFTs, without limits.",
      "    - Sign: Can log in to websites and sign messages as my profile. Apps treat these signatures as the profile's own.",
    ]);
    expect(e.dangers.map((d) => d.id)).toEqual(["W2a", "W5i", "W33"]);
    expect(e.dangers[0].text).toBe("Unrestricted access to my assets: 0x1000…0044 can call any smart contract as my profile, including its tokens and NFTs. A controller limited to specific contracts would be safer.");
    expect(e.sayShort).toMatch(/^🛑 I'd add 0x1000…0044 as a controller of my profile with Super call and Sign on LUKSO\. Unrestricted access to my assets:/);
    expect(e.confirmReason).toBe("it changes who may act for the profile and what they may do");
  });

  it("the human's own profile is \"your profile\"", () => {
    const e = explainAction({ verb: "controller add", lookup, profileWord: "your", calls: [], payload: setData(...addWrites(P.CHANGEOWNER)), snapshot: snapshot() });
    expect(e.dangers[0].text).toMatch(/^Full control of your profile: 0x1000…0044 could take over the profile\. Only do this if you fully trust it\. It can give your profile to someone else\./);
  });

  it("removing the last key that can administer the profile: the lock-out guard, said first and without a joke", () => {
    const payload = setData([permissionsKey(KEY), permissionsArrayIndexKey(0), DATA_KEYS["AddressPermissions[]"]], ["0x", "0x", uint128Hex(0)]);
    const e = explainAction({ verb: "controller remove", lookup, profileWord: "my", calls: [], payload, snapshot: snapshot() });
    expect(e).toMatchObject({ severity: "danger", headline: "Remove my own key", reversible: "no", confirmFirst: true, confirmReason: "it could lock everyone out of the profile" });
    expect(e.dangers.slice(0, 3).map((d) => d.id)).toEqual(["W20", "W23", "W21"]);
    expect(e.dangers[0].text).toBe("This might lock everyone out of my profile, completely and forever: after it, no controller can add controllers or change permissions, so nobody can repair the profile's access.");
    expect(e.sayShort).toMatch(/^🛑 I'd remove my own key from my profile's controllers on LUKSO\. This might lock everyone out/);
    expect(e.sayShort).not.toMatch(/Off it goes|!$/);
    // a full removal names what is lost in one line instead of fifteen rows
    expect(e.effects[0]).toBe("Remove my own key from my profile");
    expect(e.effects[1]).toMatch(/^  It loses all 2\d of its permissions: Change ownership, Add controllers, Edit permissions, /);
  });

  it("removing a controller while another admin remains is amber, with the check that was made", () => {
    const OTHER = getAddress("0x1000000000000000000000000000000000000055");
    const snap = snapshot({ [OTHER.toLowerCase()]: { permissions: toBytes32(P.SIGN), allowedCalls: "0x", allowedData: "0x" } }, [KEY, OTHER]);
    const payload = setData([permissionsKey(OTHER), permissionsArrayIndexKey(1), DATA_KEYS["AddressPermissions[]"]], ["0x", "0x", uint128Hex(1)]);
    const e = explainAction({ verb: "controller remove", lookup, profileWord: "my", calls: [], payload, snapshot: snap });
    expect(e).toMatchObject({ severity: "caution", headline: "Remove controller", confirmFirst: true });
    expect(e.dangers.map((d) => d.id)).toEqual(["W18", "W20s"]);
    expect(e.effects.slice(0, 3)).toEqual(["Remove the controller 0x1000…0055 from my profile", "  It loses:", "    - Sign: Can log in to websites and sign messages as my profile. Apps treat these signatures as the profile's own."]);
  });

  it("without the state before, everything counts as new and that is said (fail closed)", () => {
    const e = explainAction({ verb: "controller edit", lookup, profileWord: "my", calls: [], payload: setData([permissionsKey(NEW)], [toBytes32(P.SIGN)]) });
    expect(e.dangers.map((d) => d.id)).toContain("W26");
  });

  it("the simulation shows a permission change the call did not declare: treated as a takeover attempt", () => {
    const DATA_CHANGED = "0xece574603820d07bc9b91f2a932baadf4628aabcb8afba49776529c14a6104b2";
    const value = toBytes32(ALL_PERMISSIONS);
    const data = `0x${"20".padStart(64, "0")}${"20".padStart(64, "0")}${value.slice(2)}` as Hex;
    const logs: RawLog[] = [{ address: PROFILE, topics: [DATA_CHANGED, permissionsKey(NEW)], data }];
    const e = explain([call(DEX, "0xdeadbeef")], { simulation: sim(logs), snapshot: snapshot() });
    expect(e.severity).toBe("danger");
    expect(e.dangers[0]).toMatchObject({ id: "X2", tone: "danger" });
    expect(e.dangers[0].text).toMatch(/does not say so, but the simulation shows it changes who controls my profile/);
    expect(e.dangers.map((d) => d.id)).toContain("W1");
  });
});

describe("ownership, the asset receiver and extensions", () => {
  it("an ownership transfer of the profile", () => {
    const payload = encodeFunctionData({ abi: UP_ABI, functionName: "transferOwnership", args: [MARIE] });
    const e = explainAction({ verb: "ownership transfer", lookup, profileWord: "my", calls: [], payload });
    expect(e).toMatchObject({ severity: "danger", headline: "Transfer ownership", reversible: "partly", confirmReason: "it changes who owns the profile" });
    expect(e.what).toBe("start moving ownership of my profile to 0x1234…5678 (Marie)");
    expect(e.dangers[0].id).toBe("OW1");
    expect(e.reversibleNote).toMatch(/Until the new owner accepts, another transfer can replace it/);
  });
  it("an LSP1 delegate change: code that runs for every incoming asset", () => {
    const e = explainAction({ verb: "account urd set", lookup, profileWord: "my", calls: [], payload: setData([DATA_KEYS.LSP1UniversalReceiverDelegate], [DEX.toLowerCase() as Hex]), snapshot: snapshot() });
    expect(e).toMatchObject({ severity: "danger", headline: "Change asset receiver", confirmReason: "it changes code that runs for the profile" });
    expect(e.dangers[0].text).toMatch(/0x1000…0033 will run every time the profile receives LYX, tokens or NFTs/);
  });
  it("an LSP17 extension: new functions on the profile", () => {
    const e = explainAction({ verb: "account extensions add", lookup, profileWord: "my", calls: [], payload: setData([extensionKey("0x3a871cdd")], [DEX.toLowerCase() as Hex]), snapshot: snapshot() });
    expect(e).toMatchObject({ severity: "danger", headline: "Add extension" });
    expect(e.dangers[0].text).toMatch(/New code runs on my profile: calls to validateUserOp/);
    expect(e.effects).toContain("Add the extension for validateUserOp: 0x1000…0033");
  });
  it("profile info (LSP3) is routine; other data on the profile is said but not routine", () => {
    const lsp3 = explainAction({ verb: "profile metadata set", lookup, profileWord: "my", calls: [], payload: setData([DATA_KEYS.LSP3Profile], ["0x1234"]) });
    expect(lsp3).toMatchObject({ severity: "routine", confirmFirst: false });
    expect(lsp3.what).toBe("change your profile info (name, picture, links)");
    const other = explainAction({ verb: "account data set", lookup, profileWord: "my", calls: [], payload: setData([`0x${"ab".repeat(32)}`], ["0x12"]) });
    expect(other).toMatchObject({ severity: "notable", confirmFirst: true });
  });
});

describe("calls the skill cannot read", () => {
  it("an unknown function: \"I can't read what this does\", without showing the selector", () => {
    const e = explain([call(DEX, "0xdeadbeef00")]);
    expect(e).toMatchObject({ severity: "caution", confirmFirst: true, reversible: "unknown", confirmReason: "I can't read what this function does" });
    expect(e.what).toBe("call a function I can't read on 0x1000…0033");
    expect(e.dangers[0].id).toBe("X1");
    expect(e.sayShort).not.toContain("deadbeef");
    expect(e.sayLong).not.toContain("deadbeef");
  });
  it("without a preview (eth_call only) it says that it can only tell what the call says", () => {
    const e = explain([call(DEX, "0xdeadbeef00")], { simulation: { report: { method: "eth_call", exact: true, caveats: ["This network's RPC can't preview the effects; I only checked that it won't fail."] }, logs: [] } });
    expect(e.dangers.map((d) => d.id)).toEqual(["X1", "X6"]);
    expect(e.sayLong).toMatch(/This network's RPC can't preview the effects; I only checked that it won't fail\./);
  });
  it("a function the registry can name but not explain is told by name and is not routine", () => {
    const e = explain([call(DEX, "0x12345678")], { functionName: (s) => (s === "0x12345678" ? "stake(uint256)" : undefined) });
    expect(e).toMatchObject({ severity: "notable", confirmFirst: true });
    expect(e.what).toBe('call "stake" on 0x1000…0033');
  });
  it("assets that leave the profile during such a call are named", () => {
    const logs: RawLog[] = [{ address: TOKEN, topics: [TRANSFER, topic(PROFILE), topic(DEX)], data: uint(7_000_000n) }, { address: DEX, topics: ["0x" + "ab".repeat(32)], data: "0x" }];
    const e = explain([call(DEX, "0xdeadbeef00")], { simulation: sim(logs) });
    expect(e.dangers.map((d) => d.id)).toEqual(["X1", "X5", "X7"]);
    expect(e.dangers.find((d) => d.id === "X5")!.text).toMatch(/assets leaving my profile that the call does not name: send 7 USDC from my profile to 0x1000…0033/);
    expect(e.effects).toContain("An event the skill can't read, from 0x1000…0033"); // never hidden
  });
  it("a call that would fail right now says so", () => {
    const e = explain([call(MARIE, "0x", LYX)], { simulation: sim([], { reverted: "ERC725X_InsufficientBalance(0, 1000000000000000000)" }) });
    expect(e.confirmFirst).toBe(true);
    expect(e.dangers[0]).toMatchObject({ id: "X0" });
    expect(e.confirmReason).toBe("it would fail right now");
  });
});

describe("tone and the come-back-first rule", () => {
  const cases: [string, Explanation][] = [
    ["send", explain([call(MARIE, "0x", LYX)])],
    ["token", explain([call(TOKEN, encodeFunctionData({ abi: erc20, functionName: "transfer", args: [MARIE, 25_000_000n] }))])],
    ["approval", explain([call(TOKEN, encodeFunctionData({ abi: erc20, functionName: "approve", args: [DEX, 2n ** 256n - 1n] }))])],
    ["unknown", explain([call(DEX, "0xdeadbeef00", LYX)])],
    ["batch", explain([call(MARIE, "0x", LYX), call(TOKEN, encodeFunctionData({ abi: erc20, functionName: "transfer", args: [MARIE, 1n] })), call(DEX, "0xdeadbeef")])],
  ];
  it.each(cases)("%s: the short sentence has no wei, selectors, brackets or field names", (_n, e) => {
    expect(e.sayShort).not.toMatch(JARGON);
    expect(e.headline).not.toMatch(JARGON);
    expect(e.sayShort.length).toBeLessThan(420);
  });
  it.each(cases)("%s: confirmFirst is exactly \"above routine\", with a reason; a warning never jokes", (_n, e) => {
    expect(e.confirmFirst).toBe(e.severity !== "routine");
    expect(!!e.confirmReason).toBe(e.confirmFirst);
    if (e.severity !== "routine") expect(e.sayShort).not.toMatch(/Off it go|✅|🎉/);
    expect(e.sayLong.startsWith(e.sayShort)).toBe(true);
  });
  it("a value sent from the agent's own gas money is said as such", () => {
    const e = explainAction({ verb: "account 4337 deposit", lookup, calls: [{ to: DEX, value: LYX, data: "0x" }] });
    expect(e.what).toBe("send 1 LYX from my key's gas money to 0x1000…0033");
  });
  it("the same input gives the same output (pure)", () => {
    const input: ActionInput = { verb: "exec send", lookup, profileWord: "my", calls: [call(MARIE, "0x", LYX)] };
    expect(explainAction(input)).toEqual(explainAction(input));
  });
});

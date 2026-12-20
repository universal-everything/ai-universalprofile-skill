// Explanation.ordinary (review D2, finding 1): the fact the host's pop-up rule is built on (core/approval.ts boxMayAsk).
// It is set only when everything an action does is a send of coins, tokens or NFTs, or a contract call the skill can
// read or name. It is never set for anything that gives a right over the profile's assets, changes who controls or
// owns the profile or which code runs for it, cannot be read, is a signature or is a settings change: whatever the
// severity says.
import { describe, expect, it } from "vitest";
import { encodeFunctionData, getAddress, parseAbi, type Address, type Hex } from "viem";
import { explainAction, type ActionInput, type PlannedCall } from "../../../src/explain/explain.ts";
import { explainSignature } from "../../../src/explain/signature.ts";
import { explainSetting } from "../../../src/explain/run.ts";
import type { Explanation, Lookup, RawLog } from "../../../src/explain/types.ts";
import type { Snapshot } from "../../../src/explain/risk.ts";
import { ALL_PERMISSIONS, DATA_KEYS, PERMISSIONS as P, extensionKey, permissionsKey } from "../../../src/lsp/constants.ts";
import { toBytes32 } from "../../../src/lsp/permissions.ts";
import { UP_ABI } from "../../../src/lsp/abis.ts";

const PROFILE = "0x7F88f355fbDAF681C7B8341DFFD02375ab5A0ed2" as Address;
const KEY = getAddress("0x00000000000000000000000000000000000000a9");
const MARIE = getAddress("0x1234567890abcdef1234567890abcdef12345678");
const TOKEN = getAddress("0x1000000000000000000000000000000000000022");
const NFT = getAddress("0x1000000000000000000000000000000000000044");
const DEX = getAddress("0x1000000000000000000000000000000000000033");
const lookup: Lookup = { chainId: 42, chainName: "LUKSO", nativeSymbol: "LYX", profile: PROFILE, signer: KEY, names: {}, tokens: { [TOKEN.toLowerCase()]: { symbol: "USDC", decimals: 6, standard: "ERC20" }, [NFT.toLowerCase()]: { symbol: "ART", standard: "LSP8" } } };
const LYX = 10n ** 18n;
const call = (to: Address, data: Hex = "0x", value = 0n): PlannedCall => ({ to, value, data, operation: 0 });
const erc20 = parseAbi(["function transfer(address to, uint256 amount)", "function approve(address spender, uint256 amount)", "function setApprovalForAll(address operator, bool approved)"]);
const lsp8 = parseAbi(["function transfer(address from, address to, bytes32 tokenId, bool force, bytes data)"]);
const lsp7 = parseAbi(["function authorizeOperator(address operator, uint256 amount, bytes data)", "function revokeOperator(address operator, address tokenOwner, bool notify, bytes data)"]);
const follow = parseAbi(["function follow(address addr)"]);
const setData = (keys: Hex[], values: Hex[]): Hex => encodeFunctionData({ abi: UP_ABI, functionName: "setDataBatch", args: [keys, values] });
const sim = (logs: RawLog[] = []): ActionInput["simulation"] => ({ report: { method: "eth_simulateV1", exact: true, caveats: [] }, logs });
const snapshot: Snapshot = { state: "fresh", list: [KEY], controllers: { [KEY.toLowerCase()]: { permissions: toBytes32(ALL_PERMISSIONS), allowedCalls: "0x", allowedData: "0x", kind: "key" } }, data: {} };
const explain = (calls: PlannedCall[], over: Partial<ActionInput> = {}): Explanation => explainAction({ verb: "exec send", lookup, profileWord: "my", calls, simulation: sim(), ...over });
const topic = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
const uint = (v: bigint) => `0x${v.toString(16).padStart(64, "0")}`;
const APPROVAL = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";
const OWNERSHIP_TRANSFERRED = "0x8be0079c531659141344cd1fd0a4f28419497f9722a3daafe3b4186f6b6457e0";
const DATA_CHANGED = "0xece574603820d07bc9b91f2a932baadf4628aabcb8afba49776529c14a6104b2";

describe("ordinary: sends, transfers and readable calls", () => {
  const cases: [string, PlannedCall[], Partial<ActionInput>?][] = [
    ["a send of coins", [call(MARIE, "0x", 5n * LYX)]],
    ["a token transfer", [call(TOKEN, encodeFunctionData({ abi: erc20, functionName: "transfer", args: [MARIE, 5_000_000n] }))]],
    ["an NFT transfer", [call(NFT, encodeFunctionData({ abi: lsp8, functionName: "transfer", args: [PROFILE, MARIE, uint(7n) as Hex, true, "0x"] }))]],
    ["a follow", [call(DEX, encodeFunctionData({ abi: follow, functionName: "follow", args: [MARIE] }))]],
    ["taking a right back", [call(TOKEN, encodeFunctionData({ abi: lsp7, functionName: "revokeOperator", args: [DEX, PROFILE, false, "0x"] }))]],
    ["a profile text and picture change", [call(PROFILE, setData([DATA_KEYS.LSP3Profile], ["0x1234"]))]],
    ["plain data on another contract", [call(DEX, setData([DATA_KEYS.LSP3Profile], ["0x1234"]))]],
    ["a call the skill can name", [call(DEX, "0xa9059cbb")], { functionName: () => "swapExactTokens(uint256)" }],
    ["a send and a transfer together", [call(MARIE, "0x", LYX), call(TOKEN, encodeFunctionData({ abi: erc20, functionName: "transfer", args: [MARIE, 1n] }))]],
  ];
  it.each(cases)("%s is ordinary, and routine or notable", (_n, calls, over) => {
    const e = explain(calls, over);
    expect(e.ordinary).toBe(true);
    expect(["routine", "notable"]).toContain(e.severity);
  });

  it("the flag is the same without a preview and for a finished action (it is about what the action is)", () => {
    expect(explainAction({ verb: "exec send", lookup, profileWord: "my", calls: [call(MARIE, "0x", LYX)] }).ordinary).toBe(true);
    expect(explainAction({ verb: "exec send", lookup, profileWord: "my", calls: [call(MARIE, "0x", LYX)], done: true }).ordinary).toBe(true);
  });
});

describe("never ordinary, whatever the severity", () => {
  const scoped = toBytes32(P.SIGN);
  const cases: [string, PlannedCall[], Partial<ActionInput>?][] = [
    ["a finite allowance", [call(TOKEN, encodeFunctionData({ abi: erc20, functionName: "approve", args: [DEX, 5_000_000n] }))]],
    ["an unlimited allowance", [call(TOKEN, encodeFunctionData({ abi: erc20, functionName: "approve", args: [DEX, 2n ** 256n - 1n] }))]],
    ["an operator for every NFT", [call(NFT, encodeFunctionData({ abi: erc20, functionName: "setApprovalForAll", args: [DEX, true] }))]],
    ["an LSP7 operator", [call(TOKEN, encodeFunctionData({ abi: lsp7, functionName: "authorizeOperator", args: [DEX, 5n, "0x"] }))]],
    ["a function nobody can read", [call(DEX, "0xdeadbeef")]],
    ["a new controller that may only sign", [call(PROFILE, setData([permissionsKey(MARIE)], [scoped]))], { snapshot }],
    ["removing a controller", [call(PROFILE, setData([permissionsKey(KEY)], ["0x"]))], { snapshot: { ...snapshot, list: [KEY, MARIE], controllers: { ...snapshot.controllers, [MARIE.toLowerCase()]: { permissions: toBytes32(ALL_PERMISSIONS), allowedCalls: "0x", allowedData: "0x", kind: "key" } } } }],
    ["an allowed-calls list", [call(PROFILE, setData([`0x4b80742de2bf393a64c70000${MARIE.slice(2).toLowerCase()}` as Hex], ["0x"]))], { snapshot }],
    ["an extension", [call(PROFILE, setData([extensionKey("0xaabbccdd")], [DEX.toLowerCase() as Hex]))], { snapshot }],
    ["the receiver delegate", [call(PROFILE, setData([DATA_KEYS.LSP1UniversalReceiverDelegate], [DEX.toLowerCase() as Hex]))], { snapshot }],
    ["moving ownership", [call(PROFILE, encodeFunctionData({ abi: UP_ABI, functionName: "transferOwnership", args: [MARIE] }))]],
    ["accepting ownership", [call(PROFILE, encodeFunctionData({ abi: UP_ABI, functionName: "acceptOwnership" }))]],
    ["renouncing ownership", [call(PROFILE, encodeFunctionData({ abi: UP_ABI, functionName: "renounceOwnership" }))]],
    ["a send next to a permission change", [call(MARIE, "0x", LYX), call(PROFILE, setData([permissionsKey(MARIE)], [scoped]))], { snapshot }],
    ["a new controller on another account (a vault, a second profile)", [call(DEX, setData([permissionsKey(MARIE)], [toBytes32(ALL_PERMISSIONS)]))]],
    ["an extension of another account", [call(DEX, setData([extensionKey("0xaabbccdd")], [MARIE.toLowerCase() as Hex]))]],
    ["the owner of another contract", [call(DEX, encodeFunctionData({ abi: UP_ABI, functionName: "transferOwnership", args: [MARIE] }))]],
    ["a send next to an allowance", [call(MARIE, "0x", LYX), call(TOKEN, encodeFunctionData({ abi: erc20, functionName: "approve", args: [DEX, 1n] }))]],
  ];
  it.each(cases)("%s", (_n, calls, over) => {
    const e = explain(calls, over);
    expect(e.ordinary, `${e.severity}: ${e.sayShort}`).toBeUndefined();
    expect("ordinary" in e).toBe(false);
  });

  it("nothing to read at all (no calls)", () => {
    expect(explain([]).ordinary).toBeUndefined();
  });

  it("a call that looks ordinary, but the simulation shows a right or a new owner it did not announce", () => {
    const named = { functionName: () => "claim()" };
    const right: RawLog = { address: TOKEN, topics: [APPROVAL, topic(PROFILE), topic(DEX)], data: uint(5n) };
    const granted = explain([call(DEX, "0x4e71d92d")], { ...named, simulation: sim([right]) });
    expect(granted.ordinary).toBeUndefined();
    const owner: RawLog = { address: PROFILE, topics: [OWNERSHIP_TRANSFERRED, topic(DEX), topic(MARIE)], data: "0x" };
    const taken = explain([call(DEX, "0x4e71d92d")], { ...named, simulation: sim([owner]) });
    expect(taken.ordinary).toBeUndefined();
    expect(taken.severity).toBe("danger");
    // also on another contract: a new owner, or a control key written there (an account the profile controls)
    const otherOwner: RawLog = { address: DEX, topics: [OWNERSHIP_TRANSFERRED, topic(PROFILE), topic(MARIE)], data: "0x" };
    expect(explain([call(DEX, "0x4e71d92d")], { ...named, simulation: sim([otherOwner]) }).ordinary).toBeUndefined();
    const value = `0x${"20".padStart(64, "0")}${"20".padStart(64, "0")}${toBytes32(ALL_PERMISSIONS).slice(2)}`;
    const otherControl: RawLog = { address: DEX, topics: [DATA_CHANGED, permissionsKey(MARIE)], data: value };
    expect(explain([call(DEX, "0x4e71d92d")], { ...named, simulation: sim([otherControl]) }).ordinary).toBeUndefined();
    // plain data written on another contract in the simulation changes nothing about it
    const otherData: RawLog = { address: DEX, topics: [DATA_CHANGED, DATA_KEYS.LSP3Profile], data: value };
    expect(explain([call(DEX, "0x4e71d92d")], { ...named, simulation: sim([otherData]) }).ordinary).toBe(true);
    // the same call with a quiet simulation is ordinary
    expect(explain([call(DEX, "0x4e71d92d")], named).ordinary).toBe(true);
  });

  it("a signature and a settings change carry no such flag", () => {
    const signed = explainSignature({ request: { type: "message", message: "hello" }, lookup, signerLabel: "my profile" });
    expect(signed.ordinary).toBeUndefined();
    const words = { chain: () => "LUKSO", symbol: () => "LYX" };
    const setting = explainSetting({ verb: "relayer add", risk: "config", summary: {}, body: { name: "x", baseUrl: "https://relayer.example", chainIds: [42] } }, "CONFIG", words);
    expect(setting?.ordinary).toBeUndefined();
  });
});

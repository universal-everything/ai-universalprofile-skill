// Explanation.ordinary (review D2, finding 1): the fact the host's pop-up rule is built on (core/approval.ts boxMayAsk).
// It is set only when everything an action does is a send of coins, tokens or NFTs, or a contract call the skill can
// read or name. It is never set for anything that gives a right over the profile's assets, changes who controls or
// owns the profile or which code runs for it, cannot be read, is a signature or is a settings change: whatever the
// severity says.
import { describe, expect, it } from "vitest";
import { encodeFunctionData, getAddress, parseAbi, type Address, type Hex } from "viem";
import { explainAction, type ActionInput, type PlannedCall } from "../../../src/explain/explain.ts";
import { explainSignature } from "../../../src/explain/signature.ts";
import { explainSetting, functionName as skillFunctionName } from "../../../src/explain/run.ts";
import type { Explanation, Lookup, RawLog } from "../../../src/explain/types.ts";
import type { Snapshot } from "../../../src/explain/risk.ts";
import { ALL_PERMISSIONS, DATA_KEYS, PERMISSIONS as P, extensionKey, permissionsKey } from "../../../src/lsp/constants.ts";
import { toBytes32 } from "../../../src/lsp/permissions.ts";
import { LSP23_ABI, UP_ABI } from "../../../src/lsp/abis.ts";
import { LSP } from "../../../src/chain/registry.ts";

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
const VAULT = getAddress("0x1000000000000000000000000000000000000055");
const CODE = getAddress("0x1000000000000000000000000000000000000066");
const NOBODY = "0x0000000000000000000000000000000000000000" as Address;
const followMarie = encodeFunctionData({ abi: follow, functionName: "follow", args: [MARIE] });
/** ERC725X execute / executeBatch / batchCalls of an account (the profile, a vault), as calldata. */
const execute = (operation: number | bigint, to: Address, data: Hex = "0x", value = 0n): Hex => encodeFunctionData({ abi: UP_ABI, functionName: "execute", args: [BigInt(operation), to, value, data] });
const executeBatch = (items: [number, Address, Hex][]): Hex => encodeFunctionData({ abi: UP_ABI, functionName: "executeBatch", args: [items.map((x) => BigInt(x[0])), items.map((x) => x[1]), items.map(() => 0n), items.map((x) => x[2])] });
const batchCalls = (payloads: Hex[]): Hex => encodeFunctionData({ abi: UP_ABI, functionName: "batchCalls", args: [payloads] });
/** `inner` wrapped in n more execute calls of the vault. */
const wrapped = (n: number, inner: Hex): Hex => (n === 0 ? inner : execute(0, VAULT, wrapped(n - 1, inner)));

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

// Review D2 re-check, finding 1: the operation of a call is read at every depth. A DELEGATECALL runs the target's
// code inside the calling account (it can rewrite the owner and every key without an event), so it is a danger that
// names itself and the account it would control; an operation number ERC725X does not know is a danger too. Neither
// is ever ordinary: with or without a preview, at the top level, inside execute, executeBatch or batchCalls, and
// below the depth that is opened.
describe("DELEGATECALL and unknown operations: a danger at any depth, never ordinary", () => {
  const dangerOf = (e: Explanation, id: string) => e.dangers.find((d) => d.id === id);
  const both = (calls: PlannedCall[], over: Partial<ActionInput> = {}) => [explain(calls, over), explain(calls, { ...over, simulation: undefined }), explain(calls, { ...over, simulation: { report: { method: "none", exact: false, caveats: [] }, logs: [] } })];
  const neverOrdinary = (e: Explanation) => {
    expect(e.ordinary, e.sayShort).toBeUndefined();
    expect("ordinary" in e).toBe(false);
    expect(e.severity, e.sayShort).toBe("danger");
    expect(e.confirmFirst).toBe(true);
  };
  const named = { functionName: (s: string) => ({ "0x44c028fe": "execute(uint256,address,uint256,bytes)", "0x31858452": "executeBatch(uint256[],address[],uint256[],bytes[])", "0x6963d438": "batchCalls(bytes[])" })[s] };

  const delegatecalls: [string, PlannedCall[], string, Partial<ActionInput>?][] = [
    ["at the top level", [{ to: CODE, value: 0n, data: followMarie, operation: 4 }], "my profile"],
    ["in the profile's own execute (a raw payload)", [], "my profile", { payload: execute(4, CODE, followMarie) }],
    ["nested in a vault's execute", [call(VAULT, execute(4, CODE, followMarie))], "0x1000…0055"],
    ["nested in a vault's executeBatch, next to a plain follow", [call(VAULT, executeBatch([[0, DEX, followMarie], [4, CODE, followMarie]]))], "0x1000…0055"],
    ["inside a vault's batchCalls", [call(VAULT, batchCalls([execute(4, CODE, followMarie)]))], "0x1000…0055"],
    ["inside the profile's batchCalls (a raw payload)", [], "my profile", { payload: batchCalls([execute(4, CODE, followMarie)]) }],
    ["two accounts deep", [call(VAULT, wrapped(2, execute(4, CODE, followMarie)))], "0x1000…0055"],
    ["with empty calldata and with money", [call(VAULT, execute(4, CODE, "0x", LYX))], "0x1000…0055"],
  ];
  it.each(delegatecalls)("a DELEGATECALL %s", (name, calls, account, over) => {
    for (const e of both(calls, { ...named, ...over })) {
      neverOrdinary(e);
      expect(dangerOf(e, "X14")?.tone).toBe("danger");
      expect(dangerOf(e, "X14")!.text).toBe(`This is a DELEGATECALL: it runs someone else's code with full control of ${account}. That code can take everything in it and change who owns it, and no preview can show all it does.`);
      expect(e.sayShort).toContain("DELEGATECALL");
      expect(e.sayShort).toContain("run the code of 0x1000…0066");
      // it is told as what it is, never as the harmless call its calldata spells; and it is the reason to ask first
      if (!name.includes("next to")) {
        expect(e.sayLong).not.toContain("follow");
        expect(e.confirmReason).toBe(`it runs someone else's code with full control of ${account}`);
      }
      expect(e.reversible).toBe("no");
    }
  });

  const unknown: [string, PlannedCall[], string][] = [
    ["at the top level", [{ to: CODE, value: 0n, data: followMarie, operation: 5 }], "my profile"],
    ["nested in a vault's execute", [call(VAULT, execute(99, CODE, followMarie))], "0x1000…0055"],
    ["nested in a vault's executeBatch", [call(VAULT, executeBatch([[0, DEX, followMarie], [7, CODE, followMarie]]))], "0x1000…0055"],
    ["a number far too large", [call(VAULT, execute(2n ** 256n - 1n, CODE, followMarie))], "0x1000…0055"],
    ["a number that only looks like DELEGATECALL in its low bits", [call(VAULT, execute(2n ** 64n + 4n, CODE, followMarie))], "0x1000…0055"],
  ];
  it.each(unknown)("an operation ERC725X does not know %s", (_n, calls, account) => {
    for (const e of both(calls, named)) {
      neverOrdinary(e);
      expect(dangerOf(e, "X15")).toEqual({ id: "X15", tone: "danger", text: `This asks ${account} for a kind of call I don't know (not a call, a read or a new contract), so I can't say what it does.` });
      expect(e.sayShort).toContain("a call of a kind I don't know to 0x1000…0066");
    }
  });

  it("below the depth that is opened nothing is taken on its name: calls wrapped deeper are a danger too", () => {
    // three accounts deep the DELEGATECALL is still read
    for (const e of both([call(VAULT, wrapped(2, execute(4, CODE, followMarie)))], named)) expect(dangerOf(e, "X14")).toBeDefined();
    for (const n of [3, 4, 7]) for (const inner of [execute(4, CODE, followMarie), executeBatch([[4, CODE, followMarie]]), batchCalls([execute(4, CODE, followMarie)]), execute(0, DEX, followMarie)]) {
      for (const e of both([call(VAULT, wrapped(n, inner))], named)) {
        neverOrdinary(e);
        expect(dangerOf(e, "X16"), `${n} deep`).toEqual({ id: "X16", tone: "danger", text: "These calls are wrapped in more layers than I open, so they could hide anything, also code that takes an account over." });
        expect(e.sayShort).not.toMatch(/call "(execute|executeBatch|batchCalls)"/);
      }
    }
    // a bundle that carries money is not opened either (a standard account takes none with batchCalls)
    for (const e of both([call(VAULT, batchCalls([execute(4, CODE, followMarie)]), LYX)], named)) {
      neverOrdinary(e);
      expect(dangerOf(e, "X16")).toBeDefined();
    }
  });

  it("STATICCALL: a read changes nothing and stays ordinary; a read that carries money is no read", () => {
    for (const e of both([{ to: DEX, value: 0n, data: followMarie, operation: 3 }])) expect(e).toMatchObject({ ordinary: true, severity: "routine", dangers: [] });
    for (const e of both([call(VAULT, execute(3, DEX, followMarie))])) {
      expect(e).toMatchObject({ ordinary: true, severity: "notable" });
      expect(e.sayShort).toContain("read from 0x1000…0033 (nothing changes) (through 0x1000…0055)");
    }
    for (const e of both([call(VAULT, execute(3, DEX, followMarie, LYX))])) {
      neverOrdinary(e);
      expect(dangerOf(e, "X15")!.text).toBe("This is marked as a read but carries 1 LYX. A standard account refuses that, so I can't say what it does with 0x1000…0055.");
    }
  });

  it("what the same wrappers carry when it is plain stays what it was: a follow through a vault, a bundle of sends", () => {
    for (const e of both([call(VAULT, execute(0, DEX, followMarie))])) expect(e).toMatchObject({ ordinary: true, severity: "notable", dangers: [] });
    for (const e of both([call(VAULT, executeBatch([[0, DEX, followMarie], [0, MARIE, "0x"]]))])) expect(e.ordinary).toBe(true);
    const transfer = encodeFunctionData({ abi: erc20, functionName: "transfer", args: [MARIE, 5_000_000n] });
    const bundle = explain([call(TOKEN, batchCalls([transfer, transfer]))]);
    expect(bundle).toMatchObject({ ordinary: true, severity: "routine" });
    expect(bundle.effects).toEqual(["Send 5 USDC from my profile to 0x1234…5678", "Send 5 USDC from my profile to 0x1234…5678"]);
    // and a right given inside a bundle is read as the right it is
    const approve = encodeFunctionData({ abi: erc20, functionName: "approve", args: [DEX, 2n ** 256n - 1n] });
    const hidden = explain([call(TOKEN, batchCalls([transfer, approve]))]);
    expect(hidden.ordinary).toBeUndefined();
    expect(hidden.severity).toBe("danger");
  });
});

// Review D2 re-check, finding 2: a new contract made from bytecode (CREATE, CREATE2) is nothing the skill can read,
// so it is not an ordinary action, with or without a preview. Creating the agent's own profile through the LSP23
// factory is a call it reads, and stays one.
describe("a new contract from bytecode is not ordinary", () => {
  const cases: [string, PlannedCall[]][] = [
    ["CREATE", [{ to: NOBODY, value: 0n, data: "0x6080604052", operation: 1 }]],
    ["CREATE2", [{ to: NOBODY, value: 0n, data: "0x6080604052", operation: 2 }]],
    ["CREATE with money", [{ to: NOBODY, value: LYX, data: "0x6080604052", operation: 1 }]],
    ["CREATE through a vault", [call(VAULT, execute(1, NOBODY, "0x6080604052"))]],
    ["a send next to a CREATE", [call(MARIE, "0x", LYX), { to: NOBODY, value: 0n, data: "0x6080604052", operation: 1 }]],
  ];
  it.each(cases)("%s", (_n, calls) => {
    for (const simulation of [sim(), undefined, { report: { method: "none" as const, exact: false, caveats: [] }, logs: [] }]) {
      const e = explain(calls, { simulation });
      expect(e.ordinary, e.sayShort).toBeUndefined();
      expect("ordinary" in e).toBe(false);
      expect(e.sayShort).toContain("create a new smart contract from my profile");
      expect(e.confirmFirst).toBe(true);
    }
  });
});

// Review D2 re-check 2, finding 1: money sent along with a call is never dropped from the sentence. A call that is
// read by what it carries (the calls inside execute and executeBatch, a data write, an ownership function) names the
// money first, with its amount and the account that gets it; a readable call names who gets the money it carries. And
// the preview's warning about coins leaving the profile is only dropped for money an act names with the same amount
// and the same recipient: otherwise it stays, and the action is not ordinary.
describe("money sent along with a call is named, with its amount and who gets it", () => {
  const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" as Address;
  const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  /** A native coin move as eth_simulateV1 reports it (traceTransfers). */
  const moved = (from: Address, to: Address, amount: bigint): RawLog => ({ address: NATIVE, topics: [TRANSFER, topic(from), topic(to)], data: uint(amount) });
  const none: ActionInput["simulation"] = { report: { method: "none", exact: false, caveats: [] }, logs: [] };
  const x5 = (e: Explanation) => e.dangers.filter((d) => d.id === "X5").map((d) => d.text);
  const toVault = "send 5 LYX from my profile to 0x1000…0055 along with the call";
  const executeBatchOf = (items: [Address, Hex, bigint][]): Hex => encodeFunctionData({ abi: UP_ABI, functionName: "executeBatch", args: [items.map(() => 0n), items.map((x) => x[0]), items.map((x) => x[2]), items.map((x) => x[1])] });

  const wrappers: [string, Hex, string][] = [
    ["execute", execute(0, DEX, followMarie), `${toVault} and follow 0x1234…5678 (through 0x1000…0055)`],
    ["executeBatch", executeBatchOf([[DEX, followMarie, 0n]]), `${toVault} and follow 0x1234…5678 (through 0x1000…0055)`],
    ["executeBatch with several calls", executeBatchOf([[DEX, followMarie, 0n], [DEX, followMarie, 0n], [MARIE, "0x", LYX]]), `${toVault}, and 3 more steps`],
  ];
  it.each(wrappers)("a vault's %s with 5 LYX attached: the money is named first, in every reading", (_n, data, what) => {
    const calls = [call(VAULT, data, 5n * LYX)];
    // a preview that shows exactly this money leaving: no warning, notable, ordinary
    const previewed = explain(calls, { simulation: sim([moved(PROFILE, VAULT, 5n * LYX)]) });
    expect(previewed).toMatchObject({ severity: "notable", ordinary: true, dangers: [], what, reversible: "no" });
    expect(previewed.headline).toMatch(/^Send 5 LYX to 0x1000…0055, and /);
    expect(previewed.sayShort).toBe(`ℹ️ I'd ${what} on LUKSO.`);
    expect(previewed.confirmReason).toBe("it sends 5 LYX to 0x1000…0055 along with a call");
    // without a preview, and with one that could not run: the same sentence; what can't be previewed is said
    const blind = explain(calls, { simulation: none });
    expect(blind.what).toBe(what);
    expect(blind.severity).toBe("caution");
    expect(blind.dangers.map((d) => d.id)).toEqual(["X6"]);
    expect(blind.sayShort.startsWith(`⚠️ I'd ${what} on LUKSO.`)).toBe(true);
    expect(explain(calls, { simulation: undefined }).what).toBe(what);
    // and as a finished action
    expect(explain(calls, { simulation: undefined, done: true }).what).toContain("sent 5 LYX from my profile to 0x1000…0055 along with the call");
    // the planned change is listed with its amount and recipient
    expect(blind.stateChanges[0]).toMatchObject({ kind: "native", from: PROFILE, to: VAULT, amount: (5n * LYX).toString() });
  });

  it("the amount of a send inside the call does not stand for the money sent along (500 LYX go out, 1 LYX is sent on)", () => {
    const calls = [call(VAULT, execute(0, MARIE, "0x", LYX), 500n * LYX)];
    for (const simulation of [sim([moved(PROFILE, VAULT, 500n * LYX), moved(VAULT, MARIE, LYX)]), none, undefined]) {
      const e = explain(calls, { simulation });
      expect(e.what).toBe("send 500 LYX from my profile to 0x1000…0055 along with the call and send 1 LYX from my profile to 0x1234…5678 (through 0x1000…0055)");
      expect(e.sayShort).toContain("send 500 LYX from my profile to 0x1000…0055");
    }
  });

  it("inside a call through another account that account pays: money it sends along is named with the payer, also when it goes to my profile", () => {
    const one = encodeFunctionData({ abi: UP_ABI, functionName: "setData", args: [DATA_KEYS.LSP3Profile, "0x1234"] });
    // the vault sends 500 LYX to my profile with a data write there
    const inbound = [call(VAULT, execute(0, PROFILE, one, 500n * LYX))];
    for (const simulation of [sim([moved(VAULT, PROFILE, 500n * LYX)]), none, undefined]) {
      const e = explain(inbound, { simulation });
      expect(e.what).toMatch(/^send 500 LYX from 0x1000…0055 to my profile along with the call \(through 0x1000…0055\) and change /);
      expect(x5(e)).toEqual([]);
    }
    // the vault sends 1 LYX on to another account's execute, and the profile sends 5 LYX to the vault: both are named
    const onward = explain([call(VAULT, execute(0, CODE, execute(0, DEX, followMarie), LYX), 5n * LYX)], { simulation: sim([moved(PROFILE, VAULT, 5n * LYX), moved(VAULT, CODE, LYX)]) });
    expect(onward.effects.length).toBeGreaterThan(0);
    expect(onward.what).toBe(`${toVault}, and 2 more steps`);
    expect(explain([call(VAULT, execute(0, CODE, execute(0, DEX, followMarie), LYX))], { simulation: undefined }).what).toBe("send 1 LYX from 0x1000…0055 to 0x1000…0066 along with the call (through 0x1000…0055) and follow 0x1234…5678 (through 0x1000…0066) (through 0x1000…0055)");
    expect(x5(onward)).toEqual([]);
    // what the vault names as its own payment does not cover coins leaving my profile
    const hidden = explain([call(VAULT, execute(0, CODE, execute(0, DEX, followMarie), LYX))], { simulation: sim([moved(PROFILE, CODE, LYX)]) });
    expect(x5(hidden)).toEqual(["The simulation shows assets leaving my profile that the call does not name: send 1 LYX from my profile to 0x1000…0066."]);
    expect(hidden.ordinary).toBeUndefined();
  });

  it("a data write with money attached: on another account, as a batch, and on the profile from my key's gas money", () => {
    const one = encodeFunctionData({ abi: UP_ABI, functionName: "setData", args: [DATA_KEYS.LSP3Profile, "0x1234"] });
    for (const data of [one, setData([DATA_KEYS.LSP3Profile], ["0x1234"])]) {
      for (const simulation of [sim([moved(PROFILE, DEX, 5n * LYX)]), none, undefined]) {
        const e = explain([call(DEX, data, 5n * LYX)], { simulation });
        expect(e.what).toMatch(/^send 5 LYX from my profile to 0x1000…0033 along with the call and change .+ on 0x1000…0033$/);
        expect(x5(e)).toEqual([]);
      }
    }
    // from the agent's key (a plain transaction): the money is the key's gas money, and it is named too
    const fromKey = explain([{ to: PROFILE, value: LYX, data: one }], { simulation: undefined });
    expect(fromKey.what).toMatch(/^send 1 LYX from my key's gas money to my profile along with the call and change /);
    // a control key written on another account, with money: the money is in the sentence and it is not ordinary
    const control = explain([call(DEX, setData([permissionsKey(MARIE)], [toBytes32(ALL_PERMISSIONS)]), 5n * LYX)]);
    expect(control.what).toMatch(/^send 5 LYX from my profile to 0x1000…0033 along with the call and /);
    expect(control.ordinary).toBeUndefined();
    // the profile calling itself moves nothing: nothing is added (as before)
    const self = explain([call(PROFILE, one, LYX)], { simulation: undefined });
    expect(self.what).not.toContain("LYX");
    expect(self).toMatchObject({ severity: "routine", ordinary: true });
  });

  it("an ownership function with money attached names the money next to the change", () => {
    const e = explain([call(DEX, encodeFunctionData({ abi: UP_ABI, functionName: "transferOwnership", args: [MARIE] }), 5n * LYX)]);
    expect(e.what).toBe("start moving ownership of 0x1000…0033 to 0x1234…5678, and also send 5 LYX from my profile to 0x1000…0033 along with the call");
    expect(e.ordinary).toBeUndefined();
  });

  it("a readable call that carries money names who gets it (the contract called), and its preview is matched", () => {
    for (const simulation of [sim([moved(PROFILE, DEX, 5n * LYX)]), none, undefined]) {
      const e = explain([call(DEX, followMarie, 5n * LYX)], { simulation });
      expect(e.what).toBe("follow 0x1234…5678 and send 5 LYX to 0x1000…0033 with it");
      expect(e).toMatchObject({ severity: "routine", ordinary: true, dangers: [] });
    }
    const transfer = encodeFunctionData({ abi: erc20, functionName: "transfer", args: [MARIE, 5_000_000n] });
    expect(explain([call(TOKEN, transfer, 500n * LYX)]).what).toBe("send 5 USDC from my profile to 0x1234…5678 and send 500 LYX to 0x1000…0022 with it");
    expect(explain([call(DEX, followMarie, 5n * LYX)], { simulation: undefined, done: true }).what).toBe("followed 0x1234…5678 and sent 5 LYX to 0x1000…0033 with it");
  });

  it("no reading of a call drops the money it carries: the amount is in the short sentence, with the contract that gets it", () => {
    const fn = (name: string) => ({ functionName: () => name });
    const one = encodeFunctionData({ abi: UP_ABI, functionName: "setData", args: [DATA_KEYS.LSP3Profile, "0x1234"] });
    const transfer = encodeFunctionData({ abi: erc20, functionName: "transfer", args: [MARIE, 5_000_000n] });
    const up = (functionName: "acceptOwnership" | "renounceOwnership") => encodeFunctionData({ abi: UP_ABI, functionName });
    const kmExecute = encodeFunctionData({ abi: parseAbi(["function execute(bytes payload) payable returns (bytes)"]), functionName: "execute", args: [one] });
    const shapes: [string, Hex, number?, Partial<ActionInput>?][] = [
      ["no calldata", "0x"],
      ["a follow", followMarie],
      ["a token transfer", transfer],
      ["setData", one],
      ["setDataBatch", setData([DATA_KEYS.LSP3Profile], ["0x1234"])],
      ["a control key", setData([permissionsKey(MARIE)], [toBytes32(ALL_PERMISSIONS)])],
      ["transferOwnership", encodeFunctionData({ abi: UP_ABI, functionName: "transferOwnership", args: [MARIE] })],
      ["acceptOwnership", up("acceptOwnership")],
      ["renounceOwnership", up("renounceOwnership")],
      ["execute", execute(0, DEX, followMarie)],
      ["execute with nothing inside", execute(0, DEX, "0x")],
      ["executeBatch", executeBatch([[0, DEX, followMarie]])],
      ["an empty executeBatch", executeBatch([])],
      ["batchCalls", batchCalls([execute(0, DEX, followMarie)])],
      ["calls wrapped deeper than they are opened", wrapped(4, execute(0, DEX, followMarie))],
      ["a Key Manager's execute on a contract that is none", kmExecute],
      ["a function with a name", "0x4e71d92d", 0, fn("claim()")],
      ["a function nobody can read", "0xdeadbeef"],
      ["a DELEGATECALL", followMarie, 4],
      ["an unknown operation", followMarie, 9],
      ["a read that carries money", followMarie, 3],
    ];
    for (const [name, data, operation, over] of shapes) for (const simulation of [sim(), none, undefined]) {
      // from the profile, to another contract
      const e = explain([{ to: VAULT, value: 5n * LYX, data, operation: operation ?? 0 }], { simulation, ...over });
      expect(e.sayShort, name).toContain("5 LYX");
      expect(e.sayShort, name).toContain("0x1000…0055");
      expect(e.what, name).toMatch(/\b5 LYX\b/);
      // from the agent's key (a plain transaction), also to the profile itself
      if (operation === undefined) for (const to of [VAULT, PROFILE]) expect(explain([{ to, value: 5n * LYX, data }], { simulation, ...over }).what, `${name}, from my key`).toMatch(/\b5 LYX\b/);
    }
    // a new contract has no address yet: the amount is named
    expect(explain([{ to: NOBODY, value: 5n * LYX, data: "0x6080604052", operation: 1 }]).what).toBe("create a new smart contract from my profile and send 5 LYX with it");
  });

  it("money sent to the zero address along with a call is a danger", () => {
    const e = explain([call(NOBODY, execute(0, DEX, followMarie), 5n * LYX)]);
    // rated a danger, like a plain send to the zero address (the rating keeps it out of the pop-up)
    expect(e.severity).toBe("danger");
    expect(e.what).toMatch(/^send 5 LYX from my profile to 0x0000…0000 along with the call and /);
    expect(e.dangers[0]).toEqual({ id: "X8", tone: "danger", text: "The recipient is the zero address: 5 LYX would be destroyed, not sent to anyone." });
  });

  describe("coins the preview shows leaving the profile", () => {
    const kept = (e: Explanation, texts: string[]) => {
      expect(x5(e)).toEqual(texts.map((x) => `The simulation shows assets leaving my profile that the call does not name: ${x}.`));
      expect(e.ordinary, e.sayShort).toBeUndefined();
      expect("ordinary" in e).toBe(false);
      expect(["caution", "danger"]).toContain(e.severity);
      expect(e.confirmFirst).toBe(true);
    };

    it("an outflow no act names keeps its warning and is never ordinary, whatever else the call is read as", () => {
      const out = "send 500 LYX from my profile to 0x1000…0055";
      const shows = sim([moved(PROFILE, VAULT, 500n * LYX)]);
      // next to a follow, a follow through a vault, a data write, a token transfer and a call with a name
      kept(explain([call(DEX, followMarie)], { simulation: shows }), [out]);
      kept(explain([call(VAULT, execute(0, DEX, followMarie))], { simulation: shows }), [out]);
      kept(explain([call(DEX, setData([DATA_KEYS.LSP3Profile], ["0x1234"]))], { simulation: shows }), [out]);
      kept(explain([call(TOKEN, encodeFunctionData({ abi: erc20, functionName: "transfer", args: [MARIE, 5_000_000n] }))], { simulation: shows }), [out]);
      kept(explain([call(DEX, "0x4e71d92d")], { functionName: () => "claim()", simulation: shows }), [out]);
      // the warning is in the short sentence the human reads
      expect(explain([call(DEX, followMarie)], { simulation: shows }).sayShort).toBe(`⚠️ I'd follow 0x1234…5678 on LUKSO. The simulation shows assets leaving my profile that the call does not name: ${out}.`);
    });

    it("naming some money does not cover other money: another amount, another recipient, or a second move", () => {
      const calls = [call(VAULT, execute(0, DEX, followMarie), 5n * LYX)];
      kept(explain(calls, { simulation: sim([moved(PROFILE, VAULT, 500n * LYX)]) }), ["send 500 LYX from my profile to 0x1000…0055"]);
      kept(explain(calls, { simulation: sim([moved(PROFILE, MARIE, 5n * LYX)]) }), ["send 5 LYX from my profile to 0x1234…5678"]);
      kept(explain(calls, { simulation: sim([moved(PROFILE, VAULT, 5n * LYX), moved(PROFILE, VAULT, 5n * LYX)]) }), ["send 5 LYX from my profile to 0x1000…0055"]);
      // a plain send that the preview shows going somewhere else, or twice
      kept(explain([call(MARIE, "0x", 5n * LYX)], { simulation: sim([moved(PROFILE, DEX, 5n * LYX)]) }), ["send 5 LYX from my profile to 0x1000…0033"]);
      kept(explain([call(MARIE, "0x", 5n * LYX)], { simulation: sim([moved(PROFILE, MARIE, 5n * LYX), moved(PROFILE, MARIE, 5n * LYX)]) }), ["send 5 LYX from my profile to 0x1234…5678"]);
      // coins that move between other accounts, or arrive, are no outflow
      expect(x5(explain(calls, { simulation: sim([moved(PROFILE, VAULT, 5n * LYX), moved(VAULT, MARIE, 5n * LYX), moved(DEX, PROFILE, LYX)]) }))).toEqual([]);
    });

    it("money the skill's own sentences place: a gas deposit on the EntryPoint, and the funding of a new contract", () => {
      const depositTo = encodeFunctionData({ abi: parseAbi(["function depositTo(address account) payable"]), functionName: "depositTo", args: [PROFILE] });
      // the EntryPoint the skill uses: "the gas deposit of my profile" is where the money goes
      const deposit = explain([call(LSP.ENTRYPOINT_V06, depositTo, LYX)], { simulation: sim([moved(PROFILE, LSP.ENTRYPOINT_V06, LYX)]) });
      expect(deposit).toMatchObject({ severity: "routine", ordinary: true, dangers: [], what: "add 1 LYX from my profile to the gas deposit of my profile" });
      // any other contract with a function of that name: the preview's outflow is not what the sentence names
      kept(explain([call(DEX, depositTo, LYX)], { simulation: sim([moved(PROFILE, DEX, LYX)]) }), ["send 1 LYX from my profile to 0x1000…0033"]);
      // a new contract that gets money: named by the act that creates it, when the preview shows that contract created
      const CONTRACT_CREATED = "0xa1fb700aaee2ae4a2ff6f91ce7eba292f89c2f5488b8ec4c5c5c8150692595c3";
      const born: RawLog = { address: PROFILE, topics: [CONTRACT_CREATED, uint(1n), topic(CODE), uint(0n)], data: uint(LYX) };
      const create: PlannedCall = { to: NOBODY, value: LYX, data: "0x6080604052", operation: 1 };
      const funded = explain([create], { simulation: sim([moved(PROFILE, CODE, LYX), born]) });
      expect(funded.effects).toContain("A new contract is created at 0x1000…0066");
      expect(funded).toMatchObject({ severity: "notable", dangers: [] });
      expect(funded.ordinary).toBeUndefined();
      // the same money going anywhere else is not named by it
      kept(explain([create], { simulation: sim([moved(PROFILE, DEX, LYX), born]) }), ["send 1 LYX from my profile to 0x1000…0033"]);
      kept(explain([create], { simulation: sim([moved(PROFILE, CODE, LYX)]) }), ["send 1 LYX from my profile to 0x1000…0066"]);
    });

    it("a plain send from the profile is unchanged: routine, ordinary, no warning", () => {
      const said = "I'll send 5 LYX from my profile to 0x1234…5678 on LUKSO. Off it goes!";
      for (const simulation of [sim([moved(PROFILE, MARIE, 5n * LYX)]), sim(), none, undefined]) {
        const e = explain([call(MARIE, "0x", 5n * LYX)], { simulation });
        expect(e).toMatchObject({ severity: "routine", ordinary: true, dangers: [], sayShort: said, headline: "Send 5 LYX to 0x1234…5678", confirmFirst: false });
      }
      // two sends in one action, each shown by the preview
      const two = explain([call(MARIE, "0x", 5n * LYX), call(DEX, "0x", LYX)], { simulation: sim([moved(PROFILE, MARIE, 5n * LYX), moved(PROFILE, DEX, LYX)]) });
      expect(two).toMatchObject({ severity: "routine", ordinary: true, dangers: [] });
    });
  });
});

// Review D2 re-check 2, finding 2: "create my profile" is said only of the call the skill itself makes: the verb
// `account deploy`, or a call to one of the two LSP23 factories it uses. Any other contract with a function of that
// name is a contract call like any other: it names its target and the money sent with it.
describe("create-profile: only the skill's own factories, or account deploy", () => {
  const init = "0x" as Hex;
  const deploy = encodeFunctionData({
    abi: LSP23_ABI, functionName: "deployERC1167Proxies",
    args: [{ salt: uint(1n) as Hex, fundingAmount: 0n, implementationContract: CODE, initializationCalldata: init }, { fundingAmount: 0n, implementationContract: CODE, initializationCalldata: init, addPrimaryContractAddress: true, extraInitializationParams: init }, NOBODY, init],
  });
  const fromKey = (to: Address, value = 0n): PlannedCall => ({ to, value, data: deploy });
  const named = { functionName: (s: string) => (s === deploy.slice(0, 10) ? "deployERC1167Proxies((bytes32,uint256,address,bytes),(uint256,address,bytes,bool,bytes),address,bytes)" : undefined) };
  const created = "I'll create my Universal Profile and its Key Manager on LUKSO. Off it goes!";

  it.each([["factory V1", LSP.LSP23_FACTORY], ["factory V2", LSP.LSP23_FACTORY_V2]])("a call to the LSP23 %s creates my profile (ordinary), under any verb", (_n, factory) => {
    for (const verb of ["account deploy", "exec send"]) for (const simulation of [sim(), undefined, { report: { method: "none" as const, exact: false, caveats: [] }, logs: [] }]) {
      expect(explain([fromKey(factory)], { verb, simulation, ...named })).toMatchObject({ severity: "routine", ordinary: true, sayShort: created, headline: "Create my profile" });
    }
    // money sent with it names the factory as the one that gets it
    expect(explain([fromKey(factory, 5n * LYX)], named).what).toMatch(/^create my Universal Profile and its Key Manager and send 5 LYX to 0x23.+ with it$/);
  });

  it("account deploy keeps its sentence for the factory its saved record names", () => {
    expect(explain([fromKey(DEX)], { verb: "account deploy", ...named })).toMatchObject({ severity: "routine", ordinary: true, sayShort: created });
  });

  it("the same function on any other contract is a call that names its target and its money, never \"create my profile\"", () => {
    for (const value of [0n, 5n * LYX]) for (const c of [fromKey(DEX, value), call(DEX, deploy, value)]) {
      const money = value ? " and send 5 LYX with it" : "";
      // with a preview: a call with a name
      const e = explain([c], named);
      expect(e.what).toBe(`call "deployERC1167Proxies" on 0x1000…0033${money}`);
      expect(e.severity).toBe("notable");
      expect(e.sayLong).not.toMatch(/create my Universal Profile/);
      // without one it is not taken on its name
      const blind = explain([c], { ...named, simulation: { report: { method: "none", exact: false, caveats: [] }, logs: [] } });
      expect(blind.what).toBe(`call "deployERC1167Proxies" on 0x1000…0033${money}`);
      expect(blind.severity).toBe("caution");
      expect(blind.dangers.map((d) => d.id)).toEqual(["X6"]);
      // and where the function has no name in the registry, it is a function nobody can read
      const unread = explain([c]);
      expect(unread.what).toBe(`call a function I can't read on 0x1000…0033${money}`);
      expect(unread.ordinary).toBeUndefined();
    }
  });
});

// Review D2 re-check 3: a gas deposit is read only on the EntryPoint the skill uses. depositTo and withdrawTo on any
// other contract are calls like any other: they name the contract called and the money sent with it, never "the gas
// deposit of my profile", and they are never the routine, ordinary action a real gas deposit is.
describe("a gas deposit: only on the EntryPoint the skill uses", () => {
  const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" as Address;
  const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const moved = (from: Address, to: Address, amount: bigint): RawLog => ({ address: NATIVE, topics: [TRANSFER, topic(from), topic(to)], data: uint(amount) });
  const none: ActionInput["simulation"] = { report: { method: "none", exact: false, caveats: [] }, logs: [] };
  const ids = (e: Explanation) => e.dangers.map((d) => d.id);
  const x5 = (e: Explanation) => e.dangers.filter((d) => d.id === "X5").map((d) => d.text);
  const EP = LSP.ENTRYPOINT_V06;
  const entryPoint = parseAbi(["function depositTo(address account) payable", "function withdrawTo(address withdrawAddress, uint256 withdrawAmount)"]);
  const depositTo = (account: Address = PROFILE): Hex => encodeFunctionData({ abi: entryPoint, functionName: "depositTo", args: [account] });
  const withdrawTo = (to: Address = PROFILE, amount = 5n * LYX): Hex => encodeFunctionData({ abi: entryPoint, functionName: "withdrawTo", args: [to, amount] });
  /** A call sent from the agent's own key, not through the profile. */
  const fromKey = (to: Address, data: Hex, value = 0n): PlannedCall => ({ to, value, data });
  /** A registry that knows both names (the skill's bundled table knows neither: see the first test). */
  const named = { functionName: (s: string) => (s === depositTo().slice(0, 10) ? "depositTo(address)" : s === withdrawTo().slice(0, 10) ? "withdrawTo(address,uint256)" : undefined) };
  /** Nothing an explanation says may speak of a gas deposit or of withdrawing (the function's own name, "withdrawTo", aside). */
  const noDeposit = (e: Explanation) => expect([e.what, e.headline, e.sayShort, e.sayLong, e.reversibleNote ?? "", ...e.effects, ...e.dangers.map((d) => d.text)].join("\n")).not.toMatch(/gas deposit|\bwithdr(aw|ew)\b/i);
  const D500 = 500n * LYX;

  it("the skill's own function table names neither function, so on another contract each is a call nobody can read", () => {
    expect(skillFunctionName(depositTo().slice(0, 10))).toBeUndefined();
    expect(skillFunctionName(withdrawTo().slice(0, 10))).toBeUndefined();
  });

  it("depositTo(myProfile) with 500 LYX on another contract, without a preview: not routine, not ordinary, the contract and the amount are named", () => {
    for (const c of [call(DEX, depositTo(), D500), fromKey(DEX, depositTo(), D500)]) for (const simulation of [none, undefined]) {
      // as the skill reads it: a function it can't read
      const e = explain([c], { simulation });
      expect(e.what).toBe("call a function I can't read on 0x1000…0033 and send 500 LYX with it");
      expect(e).toMatchObject({ severity: "caution", confirmFirst: true, reversible: "unknown" });
      expect(e.ordinary).toBeUndefined();
      expect(ids(e)).toContain("X1");
      expect(e.sayShort.startsWith("⚠️ I'd call a function I can't read on 0x1000…0033 and send 500 LYX with it on LUKSO.")).toBe(true);
      noDeposit(e);
      // with a registry that knows the name: a call with a name, its target and its money; not taken on its name
      const n = explain([c], { simulation, ...named });
      expect(n.what).toBe("call \"depositTo\" on 0x1000…0033 and send 500 LYX with it");
      expect(n.severity).not.toBe("routine");
      expect(n.reversible).toBe("unknown");
      if (simulation) expect(n).toMatchObject({ severity: "caution", confirmFirst: true });
      if (simulation) expect(ids(n)).toEqual(["X6"]);
      noDeposit(n);
    }
  });

  it("the same with a preview: the coins that leave the profile keep their warning; a deposit sent from my key covers none of the profile's money", () => {
    const out = "The simulation shows assets leaving my profile that the call does not name: send 500 LYX from my profile to 0x1000…0033.";
    for (const over of [{}, named]) {
      // through the profile: the preview shows the money going to that contract
      const e = explain([call(DEX, depositTo(), D500)], { simulation: sim([moved(PROFILE, DEX, D500)]), ...over });
      expect(e.what).toMatch(/ on 0x1000…0033 and send 500 LYX with it$/);
      expect(e).toMatchObject({ severity: "caution", confirmFirst: true });
      expect(e.ordinary).toBeUndefined();
      expect(x5(e)).toEqual([out]);
      noDeposit(e);
      // from my key: the key pays; never routine, the contract and the amount are named
      const k = explain([fromKey(DEX, depositTo(), D500)], { simulation: sim([moved(KEY, DEX, D500)]), ...over });
      expect(k.what).toMatch(/ on 0x1000…0033 and send 500 LYX with it$/);
      expect(k.severity).not.toBe("routine");
      expect(k.confirmFirst).toBe(true);
      noDeposit(k);
      // from my key, and the preview shows the PROFILE's coins leaving: the warning stays
      const p = explain([fromKey(DEX, depositTo(), D500)], { simulation: sim([moved(PROFILE, DEX, D500)]), ...over });
      expect(x5(p)).toEqual([out]);
      expect(p.severity).toBe("caution");
      expect(p.ordinary).toBeUndefined();
    }
    // a function nobody can read stays one under a preview
    expect(explain([fromKey(DEX, depositTo(), D500)], { simulation: sim([moved(KEY, DEX, D500)]) })).toMatchObject({ severity: "caution", what: "call a function I can't read on 0x1000…0033 and send 500 LYX with it" });
    // On the real EntryPoint, a deposit my key pays names my key's money: coins of the profile that leave for the
    // EntryPoint in the same preview are named by no act, so their warning stays.
    const real = explain([fromKey(EP, depositTo(), LYX)], { simulation: sim([moved(PROFILE, EP, LYX)]) });
    expect(real.what).toBe("add 1 LYX from my key's gas money to the gas deposit of my profile");
    expect(x5(real)).toEqual(["The simulation shows assets leaving my profile that the call does not name: send 1 LYX from my profile to 0x5FF1…2789."]);
    expect(real.severity).toBe("caution");
    expect(real.ordinary).toBeUndefined();
    // the same deposit paid by the profile names exactly that money; a second move of the same amount is not covered
    expect(x5(explain([call(EP, depositTo(), LYX)], { simulation: sim([moved(PROFILE, EP, LYX)]) }))).toEqual([]);
    expect(x5(explain([call(EP, depositTo(), LYX)], { simulation: sim([moved(PROFILE, EP, LYX), moved(PROFILE, EP, LYX)]) }))).toHaveLength(1);
  });

  it("withdrawTo on another contract: it names the contract called and never says gas deposit", () => {
    const previews: ActionInput["simulation"][] = [sim(), none, undefined];
    for (const to of [PROFILE, MARIE]) for (const c of [call(DEX, withdrawTo(to)), fromKey(DEX, withdrawTo(to))]) for (const simulation of previews) {
      const e = explain([c], { simulation });
      expect(e.what).toBe("call a function I can't read on 0x1000…0033");
      expect(e).toMatchObject({ severity: "caution", confirmFirst: true, headline: "Call an unknown function on 0x1000…0033" });
      expect(e.ordinary).toBeUndefined();
      expect(ids(e)).toContain("X1");
      expect(ids(e)).not.toContain("X11");
      noDeposit(e);
      const n = explain([c], { simulation, ...named });
      expect(n.what).toBe("call \"withdrawTo\" on 0x1000…0033");
      expect(n.headline).toBe("Call withdrawTo on 0x1000…0033");
      expect(n.severity).not.toBe("routine");
      if (simulation === none) expect(n).toMatchObject({ severity: "caution", confirmFirst: true });
      noDeposit(n);
    }
  });

  it("the real EntryPoint is read as before: a deposit and a withdrawal of my profile's gas deposit", () => {
    const lower = EP.toLowerCase() as Address;
    for (const to of [EP, lower]) {
      // paid by the profile
      for (const simulation of [sim([moved(PROFILE, EP, LYX)]), sim(), none, undefined]) {
        expect(explain([call(to, depositTo(), LYX)], { simulation })).toMatchObject({
          severity: "routine", ordinary: true, dangers: [], confirmFirst: false, reversible: "yes", reversibleNote: "My profile can withdraw its gas deposit again.",
          what: "add 1 LYX from my profile to the gas deposit of my profile", headline: "Add 1 LYX to a gas deposit",
          sayShort: "I'll add 1 LYX from my profile to the gas deposit of my profile on LUKSO. Off it goes!",
        });
      }
      // a withdrawal back to the profile, and one to somebody else
      for (const simulation of [sim([moved(EP, PROFILE, 5n * LYX)]), sim(), none, undefined]) {
        expect(explain([call(to, withdrawTo())], { simulation })).toMatchObject({
          severity: "routine", ordinary: true, dangers: [], confirmFirst: false, reversible: "no", reversibleNote: "It can be paid in again.",
          what: "withdraw 5 LYX from my profile's gas deposit to my profile", headline: "Withdraw 5 LYX from the gas deposit",
        });
        const away = explain([call(to, withdrawTo(MARIE))], { simulation });
        expect(away).toMatchObject({ severity: "caution", confirmFirst: true, what: "withdraw 5 LYX from my profile's gas deposit to 0x1234…5678", confirmReason: "it sends the profile's gas deposit to another address" });
        expect(ids(away)).toEqual(["X11"]);
      }
    }
    // paid by my key (account 4337 enable --deposit-from controller); the preview shows my key's coins, not the profile's
    for (const simulation of [sim([moved(KEY, EP, LYX)]), sim(), none, undefined]) {
      expect(explain([fromKey(EP, depositTo(), LYX)], { simulation })).toMatchObject({ severity: "routine", ordinary: true, dangers: [], reversible: "yes", what: "add 1 LYX from my key's gas money to the gas deposit of my profile" });
    }
    // into another account's gas deposit: a caution, as before
    const other = explain([call(EP, depositTo(MARIE), LYX)], { simulation: sim([moved(PROFILE, EP, LYX)]) });
    expect(other).toMatchObject({ severity: "caution", reversible: "no", what: "add 1 LYX from my profile to the gas deposit of 0x1234…5678", confirmReason: "it pays into another account's gas deposit" });
    expect(ids(other)).toEqual(["X11"]);
  });
});

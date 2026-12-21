// Logs → state changes in human terms (src/explain/changes.ts): the same decoding for an eth_simulateV1 run and for
// a real receipt. The first fixture is a recorded eth_simulateV1 answer of the LUKSO testnet RPC (2026-12-19).
import { describe, expect, it } from "vitest";
import { encodeAbiParameters, getAddress, keccak256, toBytes, type Hex } from "viem";
import { NATIVE_LOG_ADDRESS, stateChangesFromLogs, tokensInLogs } from "../../../src/explain/changes.ts";
import type { Lookup, RawLog } from "../../../src/explain/types.ts";
import { DATA_KEYS, permissionsKey } from "../../../src/lsp/constants.ts";

const PROFILE = getAddress("0x7f88f355fbdaf681c7b8341dffd02375ab5a0ed2");
const A1 = getAddress("0x00000000000000000000000000000000000000a1");
const TOKEN = getAddress("0x1000000000000000000000000000000000000022");
const NFT = getAddress("0x1000000000000000000000000000000000000066");
const DEX = getAddress("0x1000000000000000000000000000000000000033");
const lookup: Lookup = { chainId: 4201, chainName: "LUKSO Testnet", nativeSymbol: "LYXt", profile: PROFILE, names: {}, tokens: { [TOKEN.toLowerCase()]: { symbol: "PT", decimals: 18, standard: "LSP7" }, [NFT.toLowerCase()]: { symbol: "COOL", standard: "LSP8" } } };
const t = (sig: string) => keccak256(toBytes(sig));
const topic = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
const uint = (v: bigint) => `0x${v.toString(16).padStart(64, "0")}`;

/** eth_simulateV1 on https://rpc.testnet.lukso.network: 5 wei sent from 0x…a1 to the fixture profile (traceTransfers). */
const RECORDED: RawLog[] = [
  { address: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", "0x00000000000000000000000000000000000000000000000000000000000000a1", "0x0000000000000000000000007f88f355fbdaf681c7b8341dffd02375ab5a0ed2"], data: "0x0000000000000000000000000000000000000000000000000000000000000005" },
  { address: "0x7f88f355fbdaf681c7b8341dffd02375ab5a0ed2", topics: ["0x9c3ba68eb5742b8e3961aea0afc7371a71bf433c8a67a831803b64c064a178c2", "0x00000000000000000000000000000000000000000000000000000000000000a1", "0x0000000000000000000000000000000000000000000000000000000000000005", "0x9c4705229491d365fb5434052e12a386d6771d976bea61070a8c694e8affea3d"], data: "0x00000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000a00000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000008000000000000000000000000000000000000000000000000000000000000000194c5350313a20747970654964206f7574206f662073636f7065000000000000000000000000000000000000000000000000000000000000000000000000000000" },
];

describe("a recorded eth_simulateV1 answer (LUKSO testnet)", () => {
  it("the synthetic transfer log is a native coin move; the profile's notification is plumbing; the net change follows", () => {
    const c = stateChangesFromLogs(RECORDED, lookup);
    expect(c.map((x) => x.kind)).toEqual(["native", "plumbing", "balance"]);
    expect(c[0]).toMatchObject({ kind: "native", from: A1, to: PROFILE, amount: "5", text: "my profile receives less than 0.000001 LYXt from 0x0000…00A1" });
    expect(c[1]).toMatchObject({ kind: "plumbing", event: "UniversalReceiver", text: "a receiver was notified" });
    expect(c[2]).toMatchObject({ kind: "balance", asset: "native", delta: "5", text: "in total my profile gains less than 0.000001 LYXt" });
  });
});

describe("native coin moves in a receipt (no transfer logs there)", () => {
  const executed = (from: string, to: string, value: bigint): RawLog => ({ address: from, topics: [t("Executed(uint256,address,uint256,bytes4)"), uint(0n), topic(to), `0x${"00".repeat(32)}`], data: uint(value) });
  it("are read from the account's own events: Executed (value out), and the receiver's notification is not counted twice", () => {
    const received: RawLog = { ...RECORDED[1], address: DEX, topics: [RECORDED[1].topics[0], topic(PROFILE), uint(3n * 10n ** 18n), RECORDED[1].topics[3]] };
    const c = stateChangesFromLogs([executed(PROFILE, DEX, 3n * 10n ** 18n), received], lookup, true);
    expect(c.map((x) => x.kind)).toEqual(["native", "plumbing", "plumbing", "balance"]);
    expect(c[0].text).toBe("sent 3 LYXt from my profile to 0x1000…0033");
    expect(c[3]).toMatchObject({ kind: "balance", delta: (-3n * 10n ** 18n).toString() });
  });
  it("a value-received notification alone (coins sent to the profile by a plain account) is a native move in", () => {
    const c = stateChangesFromLogs([RECORDED[1]], lookup, true);
    expect(c[0]).toMatchObject({ kind: "native", from: A1, to: PROFILE, amount: "5" });
  });
  it("with the simulation's transfer logs the events are not read a second time", () => {
    const c = stateChangesFromLogs([RECORDED[0], executed(A1, PROFILE, 5n), RECORDED[1]], lookup);
    expect(c.filter((x) => x.kind === "native")).toHaveLength(1);
  });
});

describe("transfers, approvals and operators", () => {
  it("native coin out, said from the profile's side, planned and done", () => {
    const logs: RawLog[] = [{ address: NATIVE_LOG_ADDRESS, topics: [t("Transfer(address,address,uint256)"), topic(PROFILE), topic(DEX)], data: uint(3n * 10n ** 18n) }];
    expect(stateChangesFromLogs(logs, lookup)[0].text).toBe("send 3 LYXt from my profile to 0x1000…0033");
    expect(stateChangesFromLogs(logs, lookup, true).map((x) => x.text)).toEqual(["sent 3 LYXt from my profile to 0x1000…0033", "in total my profile ended up with 3 LYXt less"]);
  });
  it("an LSP7 transfer and an LSP8 transfer are told apart from ERC-20 and ERC-721 by their event", () => {
    const lsp7: RawLog = { address: TOKEN, topics: [t("Transfer(address,address,address,uint256,bool,bytes)"), topic(PROFILE), topic(PROFILE), topic(DEX)], data: encodeAbiParameters([{ type: "uint256" }, { type: "bool" }, { type: "bytes" }], [2n * 10n ** 18n, true, "0x"]) };
    const lsp8: RawLog = { address: NFT, topics: [t("Transfer(address,address,address,bytes32,bool,bytes)"), topic(PROFILE), topic(DEX), uint(7n)], data: encodeAbiParameters([{ type: "address" }, { type: "bool" }, { type: "bytes" }], [PROFILE, true, "0x"]) };
    const erc721: RawLog = { address: NFT, topics: [t("Transfer(address,address,uint256)"), topic(DEX), topic(PROFILE), uint(9n)], data: "0x" };
    const c = stateChangesFromLogs([lsp7, lsp8, erc721], lookup);
    expect(c[0]).toMatchObject({ kind: "token", standard: "LSP7", amount: (2n * 10n ** 18n).toString(), text: "send 2 PT from my profile to 0x1000…0033" });
    expect(c[1]).toMatchObject({ kind: "token", tokenId: uint(7n), text: "send the NFT #7 of COOL from my profile to 0x1000…0033" });
    expect(c[2]).toMatchObject({ kind: "token", tokenId: "9", text: "my profile receives the NFT #9 of COOL from 0x1000…0033" });
    expect(c.filter((x) => x.kind === "balance").map((x) => x.text)).toEqual(["in total my profile ends up with 2 PT less"]); // one NFT out, one in: no net change
    expect(tokensInLogs([lsp7, lsp8])).toEqual([TOKEN, NFT]);
  });
  it("ERC-20 Approval with an amount, unlimited and zero; LSP7 operators; ERC-721 ApprovalForAll", () => {
    const approval = (v: bigint): RawLog => ({ address: TOKEN, topics: [t("Approval(address,address,uint256)"), topic(PROFILE), topic(DEX)], data: uint(v) });
    const [finite, unlimited, zero] = stateChangesFromLogs([approval(5n * 10n ** 18n), approval(2n ** 256n - 1n), approval(0n)], lookup);
    expect(finite).toMatchObject({ kind: "approval", unlimited: false, revoked: false, text: "0x1000…0033 may take up to 5 PT out of my profile" });
    expect(unlimited).toMatchObject({ unlimited: true });
    expect(unlimited.text).toBe("0x1000…0033 may take an UNLIMITED amount of PT out of my profile: everything there now and everything that arrives later, until it is taken back");
    expect(zero).toMatchObject({ revoked: true, text: "0x1000…0033 may no longer take PT out of my profile" });
    const operator: RawLog = { address: TOKEN, topics: [t("OperatorAuthorizationChanged(address,address,uint256,bytes)"), topic(DEX), topic(PROFILE), uint(10n ** 18n)], data: encodeAbiParameters([{ type: "bytes" }], ["0x"]) };
    expect(stateChangesFromLogs([operator], lookup)[0]).toMatchObject({ kind: "approval", standard: "LSP7", spender: DEX, owner: PROFILE, amount: (10n ** 18n).toString() });
    const all: RawLog = { address: NFT, topics: [t("ApprovalForAll(address,address,bool)"), topic(PROFILE), topic(DEX)], data: uint(1n) };
    expect(stateChangesFromLogs([all], lookup)[0]).toMatchObject({ kind: "approval", all: true, unlimited: true });
  });
});

describe("profile data, ownership, deployments and what cannot be read", () => {
  const dataChanged = (key: Hex, value: Hex, address = PROFILE): RawLog => ({ address, topics: [t("DataChanged(bytes32,bytes)"), key], data: encodeAbiParameters([{ type: "bytes" }], [value]) });
  it("DataChanged keys are named: permissions, the controller list, LSP3, the asset receiver", () => {
    const c = stateChangesFromLogs([dataChanged(permissionsKey(DEX), `0x${"00".repeat(31)}01`), dataChanged(DATA_KEYS["AddressPermissions[]"], "0x00000000000000000000000000000003"), dataChanged(DATA_KEYS.LSP3Profile, "0x1234"), dataChanged(DATA_KEYS.LSP1UniversalReceiverDelegate, "0x"), dataChanged(DATA_KEYS["LSP5ReceivedAssets[]"], "0x01", TOKEN)], lookup);
    expect(c.map((x) => (x.kind === "data" ? [x.keyName, x.class, x.text] : x.kind))).toEqual([
      [`AddressPermissions:Permissions:${DEX.toLowerCase()}`, "controller-permissions", "change 0x1000…0033's permissions"],
      ["AddressPermissions[]", "permissions-array", "change your list of controllers (how many entries it has)"],
      ["LSP3Profile", "data", "change your profile info (name, picture, links)"],
      ["LSP1UniversalReceiverDelegate", "urd", "clear your asset receiver (the code that runs for every incoming asset)"],
      ["LSP5ReceivedAssets[]", "data", "change your received assets list (how many entries it has) on 0x1000…0022 (PT token)".replace(" (PT token)", "")],
    ]);
  });
  it("ownership steps and a contract creation", () => {
    const logs: RawLog[] = [
      { address: PROFILE, topics: [t("OwnershipTransferStarted(address,address)"), topic(DEX), topic(A1)], data: "0x" },
      { address: PROFILE, topics: [t("OwnershipTransferred(address,address)"), topic(DEX), topic(A1)], data: "0x" },
      { address: PROFILE, topics: [t("RenounceOwnershipStarted()")], data: "0x" },
      { address: PROFILE, topics: [t("ContractCreated(uint256,address,uint256,bytes32)"), uint(1n), topic(NFT), uint(0n)], data: uint(0n) },
    ];
    const c = stateChangesFromLogs(logs, lookup);
    expect(c.map((x) => (x.kind === "ownership" ? x.step : x.kind))).toEqual(["transfer-started", "transferred", "renounce-started", "deploy"]);
    expect(c[0].text).toBe("ownership of my profile starts moving to 0x0000…00A1 (it becomes the owner once it accepts)");
    expect(c[3].text).toBe("a new contract is created at 0x1000…0066");
  });
  it("an event the skill can't read is listed, never hidden", () => {
    const c = stateChangesFromLogs([{ address: DEX, topics: [`0x${"ab".repeat(32)}`], data: "0x1234" }, { address: DEX, topics: [], data: "0x" }], lookup);
    expect(c).toEqual([
      { kind: "unknown", address: DEX, topic0: `0x${"ab".repeat(32)}`, text: "an event the skill can't read, from 0x1000…0033" },
      { kind: "unknown", address: DEX, text: "an event the skill can't read, from 0x1000…0033" },
    ]);
  });
});

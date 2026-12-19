// Copy of the mobile app's permission screens ("Risk model and copy" v3, §5 and §8.2), adapted from a confirmation
// window ("you tap Confirm") to a chat ("your AI is about to …"). The meaning of every text is kept; ids are the
// app's (S1–S23 permission names and subtexts, W… warnings, OW/E/U module texts). "Controller" stays "controller":
// the app's rename to "device or app" is not adopted here.
//
// Placeholders: {c} the controller, {P} whose profile it is ("my" for the agent's own profile, "your" for the human's,
// "the" when unknown), {cur} the native coin (LYX, ETH …).
import type { PermissionName } from "../lsp/constants.ts";

export type Level = 0 | 1 | 2 | 3;

export interface PermissionCopy {
  id: string;
  /** The name a human reads ("Super call"). */
  name: string;
  /** One plain line: what the permission lets its holder do. */
  subtext: string;
  /** L3 full control, L2 unrestricted, L1 caution, L0 info (mobile §8.1 plus the 7 December extension decision). */
  level: Level;
}

/** Permission names, subtexts and levels (S1–S23, v3). The level is what the permission adds when it is granted. */
export const PERMISSION_COPY: Record<PermissionName, PermissionCopy> = {
  CHANGEOWNER: { id: "S1", name: "Change ownership", subtext: "Can give {P} whole profile to another owner.", level: 3 },
  ADDCONTROLLER: { id: "S2", name: "Add controllers", subtext: "Can add new controllers with any permissions, including full control.", level: 3 },
  EDITPERMISSIONS: { id: "S3", name: "Edit permissions", subtext: "Can change what any controller may do, including itself.", level: 3 },
  ADDEXTENSIONS: { id: "S4", name: "Add extensions", subtext: "Can add new functions to {P} profile that run code from other contracts.", level: 3 },
  CHANGEEXTENSIONS: { id: "S5", name: "Edit extensions", subtext: "Can replace or remove the functions added to {P} profile.", level: 3 },
  ADDUNIVERSALRECEIVERDELEGATE: { id: "S6", name: "Add notifications & automation", subtext: "Can set a contract that reacts when {P} profile receives assets.", level: 1 },
  CHANGEUNIVERSALRECEIVERDELEGATE: { id: "S7", name: "Edit notifications & automation", subtext: "Can replace or remove the contracts that react to incoming assets.", level: 1 },
  REENTRANCY: { id: "S8", name: "Re-entrancy", subtext: "Can act while another transaction of {P} profile is still running.", level: 1 },
  SUPER_TRANSFERVALUE: { id: "S9", name: "Super transfer {cur}", subtext: "Can transfer any amount of {cur} out of {P} profile, to anyone.", level: 2 },
  TRANSFERVALUE: { id: "S10", name: "Transfer {cur}", subtext: "Can send {cur} only to the addresses on its allowed list.", level: 1 },
  SUPER_CALL: { id: "S11", name: "Super call", subtext: "Can call any smart contract as {P} profile, including its tokens and NFTs, without limits.", level: 2 },
  CALL: { id: "S12", name: "Call", subtext: "Can call only the contracts and functions on its allowed list.", level: 1 },
  SUPER_STATICCALL: { id: "S13", name: "Super static call", subtext: "Can read data from any contract as {P} profile. It can't change anything.", level: 0 },
  STATICCALL: { id: "S14", name: "Static call", subtext: "Can read data only from the contracts on its allowed list. It can't change anything.", level: 0 },
  SUPER_DELEGATECALL: { id: "S15v3", name: "Super delegate call", subtext: "Can run any code inside {P} profile. The current Key Manager blocks this, but a new Key Manager could allow it. Keep it off unless you know exactly why it is needed.", level: 3 },
  DELEGATECALL: { id: "S16v3", name: "Delegate call", subtext: "Can run code from the allowed contracts inside {P} profile. The current Key Manager blocks this, but a new Key Manager could allow it. Keep it off unless you know exactly why it is needed.", level: 3 },
  DEPLOY: { id: "S17", name: "Deploy smart contracts", subtext: "Can create new smart contracts from {P} profile.", level: 1 },
  SUPER_SETDATA: { id: "S18v3", name: "Super profile data", subtext: "Can update the name, picture and other data that apps added to {P} profile, but not its controllers.", level: 1 },
  SETDATA: { id: "S19", name: "Profile data", subtext: "Can change only the profile data on its allowed list.", level: 0 },
  ENCRYPT: { id: "S20", name: "Encrypt", subtext: "Apps may let it encrypt messages for {P} profile. Nothing changes on chain.", level: 0 },
  DECRYPT: { id: "S21", name: "Decrypt", subtext: "Apps may let it read messages encrypted for {P} profile. Nothing changes on chain.", level: 0 },
  SIGN: { id: "S22", name: "Sign", subtext: "Can log in to websites and sign messages as {P} profile. Apps treat these signatures as the profile's own.", level: 1 },
  EXECUTE_RELAY_CALL: { id: "S23", name: "Execute relay call", subtext: "Can send its transactions through a relay service that pays the fee.", level: 0 },
  // not an LSP6 0.15 permission: the skill's opt-in ERC-4337 bit (bit 23). Known, so not "unknown → full control".
  _4337_PERMISSION: { id: "X-4337", name: "Gasless operations (ERC-4337)", subtext: "Can sign gasless operations for {P} profile through its 4337 extension, within its other permissions.", level: 1 },
};

/** SUPER_X makes X redundant (R17): the pair is shown as one row. */
export const SUPER_PAIRS: readonly [PermissionName, PermissionName][] = [
  ["SUPER_CALL", "CALL"],
  ["SUPER_TRANSFERVALUE", "TRANSFERVALUE"],
  ["SUPER_STATICCALL", "STATICCALL"],
  ["SUPER_DELEGATECALL", "DELEGATECALL"],
  ["SUPER_SETDATA", "SETDATA"],
];

/** Warnings and notes. Ids are the mobile app's; X… ids are the skill's own (cases the app has no window for). */
export const WARNING: Record<string, { tone: "danger" | "caution" | "info"; text: string }> = {
  // level warnings
  W1: { tone: "danger", text: "Full control of {P} profile: {c} could take over the profile. Only do this if you fully trust it." },
  W1a: { tone: "danger", text: "It can give {P} profile to someone else." },
  W1b: { tone: "danger", text: "It can add new controllers with any permissions." },
  W1c: { tone: "danger", text: "It can change any controller's permissions, including its own." },
  W1e: { tone: "danger", text: "It can run any code inside {P} profile. The current Key Manager blocks this, but a new Key Manager could allow it. Keep it off unless you know exactly why it is needed." },
  W1x: { tone: "danger", text: "It can add code that moves tokens out of {P} profile (extensions)." },
  W1y: { tone: "danger", text: "It can replace an existing extension with code that moves {P} tokens." },
  W1u: { tone: "danger", text: "It holds a permission the skill does not know, so it is treated as full control." },
  W2a: { tone: "danger", text: "Unrestricted access to {P} assets: {c} can call any smart contract as {P} profile, including its tokens and NFTs." },
  W2b: { tone: "danger", text: "Unrestricted access to {P} assets: {c} can transfer any amount of {cur} out of {P} profile." },
  W2c: { tone: "danger", text: "Unrestricted access to {P} assets: {c} can move all tokens, NFTs and {cur} of {P} profile to anyone." },
  N1: { tone: "info", text: "A controller limited to specific contracts would be safer." },
  W3v3: { tone: "caution", text: "Can change all profile data: {c} can update the name, picture and other data that apps added to {P} profile, but not its controllers." },
  N2: { tone: "info", text: "Limiting it to specific profile data would be safer." },
  W33: { tone: "caution", text: "Can log in to websites: {c} can sign in to websites as {P} profile, and websites will treat it as the profile. Only allow this for a key or app you trust." },
  W5i: { tone: "danger", text: "Never do this unless you started it yourself." },
  W7: { tone: "caution", text: "{c} can act on {P} profile while another of its transactions is still running. Usually only automation contracts need this." },
  W8: { tone: "danger", text: "Wide access: {c} may use any {standard} contract, not just one. With \"any function\" or \"transfer\" that means every {standard} asset the profile owns." },
  W8a: { tone: "danger", text: "Wide access: {c} may use any {standard} contract, not just one. With \"transfer\" that means every NFT the profile owns." },
  W8d: { tone: "caution", text: "One limit allows any {standard} contract. It applies once {c} gets the {permission} permission." },
  W9a: { tone: "info", text: "It has no allowed contracts yet, so it can't call anything with this permission." },
  W9b: { tone: "info", text: "It has no allowed profile data yet, so it can't change any data with this permission." },
  W10: { tone: "caution", text: "One entry allows everything. The Key Manager rejects calls that use it, so it won't work." },
  W10b: { tone: "info", text: "One entry is for delegate calls, which this controller can't make." },
  W11a: { tone: "info", text: "Its allowed list does not apply while it has Super call." },
  W11b: { tone: "info", text: "Its allowed data list does not apply while it has Super profile data." },
  W11c: { tone: "info", text: "No effect: it keeps {permission}." },
  W11d: { tone: "info", text: "These limits apply once it gets the {permission} permission." },
  W13: { tone: "caution", text: "This controller isn't added to the profile's controller list, so it won't show up where controllers are listed. It can still use these permissions." },
  W14: { tone: "caution", text: "{c} can choose the contracts that react when {P} profile receives {cur}, tokens or NFTs. A bad one can stop the profile from receiving them." },
  W15: { tone: "info", text: "Nothing changes: it already has these permissions." },
  W16: { tone: "info", text: "It already has full control of {P} profile." },
  // removals
  W17: { tone: "caution", text: "{c} will lose these permissions. Apps or devices that use them may stop working." },
  W17a: { tone: "caution", text: "{c} will no longer be able to call any contract. An empty list allows nothing; it does not become unrestricted." },
  W17b: { tone: "caution", text: "{c} will no longer be able to change any profile data. An empty list allows nothing." },
  W18: { tone: "caution", text: "Any device or app that uses {c} will lose access to {P} profile. Make sure there is still another way to access it." },
  W18a: { tone: "caution", text: "It stays in the controller list without permissions." },
  W19a: { tone: "caution", text: "My key loses admin rights: I will no longer be able to add controllers. I may not be able to undo this myself." },
  W19b: { tone: "caution", text: "My key loses admin rights: I will no longer be able to edit permissions. I may not be able to undo this myself." },
  W20: { tone: "danger", text: "This might lock everyone out of {P} profile, completely and forever: after it, no controller can add controllers or change permissions, so nobody can repair the profile's access." },
  W20u: { tone: "danger", text: "I couldn't read the current controllers of {P} profile, so this may lock everyone out of it, completely and forever: if no other controller can add controllers or change permissions afterwards, nobody can repair the profile's access. Check the controllers first, or try again when the network answers." },
  W20c: { tone: "info", text: "Other contracts keep admin rights ({list}), but they are not counted as a way back in: they may not be able to act for the profile." },
  W20s: { tone: "info", text: "Checked just now on the network: {count} with admin rights after this change." },
  W21: { tone: "danger", text: "This removes my own key from {P} profile: I will no longer be able to use it." },
  W22: { tone: "caution", text: "{count} can still add controllers, so access can be given back from there." },
  W23: { tone: "danger", text: "No other key or recovery method is authorised. Access to {P} profile would be lost forever." },
  W24: { tone: "caution", text: "This is the profile's Universal Receiver. Without its permissions, the profile stops keeping track of the assets it receives." },
  // validity
  W25: { tone: "danger", text: "This request is invalid: the profile's Key Manager will reject it." },
  W25a: { tone: "danger", text: "Its permissions value is {length} bytes long instead of 32." },
  W25b: { tone: "danger", text: "An allowed-call entry is {length} bytes long instead of 32." },
  W25c: { tone: "danger", text: "The allowed-calls value is cut off." },
  W25d: { tone: "danger", text: "An allowed data key is {length} bytes long; the maximum is 32." },
  W25e: { tone: "danger", text: "The value is {length} bytes long; it must be an address." },
  W25f: { tone: "danger", text: "It writes a controller key that is none of the three kinds the Key Manager knows (permissions, allowed contracts, allowed data), so I can't read this permission change." },
  W26: { tone: "caution", text: "I couldn't read its current permissions, so everything it will have is listed and checked as new." },
  W32: { tone: "info", text: "This changes {count} controllers. Each one is listed." },
  // ownership (LSP14), extensions (LSP17), Universal Receiver (LSP1)
  OW1: { tone: "danger", text: "This gives {P} profile away: it starts moving ownership from its Key Manager to {newOwner}. Once {newOwner} accepts, it controls the profile completely and every controller, mine included, stops working." },
  OW2: { tone: "danger", text: "{P} profile gets a new Key Manager: this starts moving ownership to the Key Manager {newOwner}. Once it accepts, the new Key Manager decides what every controller may do. This is how a Key Manager upgrade starts; only do it when you started it yourself." },
  OW5: { tone: "danger", text: "This starts removing the profile's owner. If it is confirmed again between 200 and 400 blocks from now, nobody will ever be able to change {P} profile again: not you, not me, not any controller. Its assets can't be moved and no controller can be added." },
  OW6: { tone: "danger", text: "This is the final step of removing the profile's owner. After it nobody will ever be able to change {P} profile again; its assets can't be moved. It cannot be undone." },
  OW7: { tone: "caution", text: "{P} profile becomes the owner of {contract}." },
  OW8: { tone: "danger", text: "{P} profile gives {contract} to {newOwner}. Once {newOwner} accepts, the profile no longer controls it." },
  OW9: { tone: "danger", text: "This accepts ownership of {P} profile itself: from then on the accepting contract decides what every controller may do." },
  E1: { tone: "danger", text: "New code runs on {P} profile: calls to {function} on the profile will run code at {extension}. It can't change the profile's data, but {cur} sent with these calls can go to it." },
  E2: { tone: "caution", text: "An extension is removed: calls to {function} on {P} profile stop working." },
  E3: { tone: "danger", text: "This extension would answer {function} for {P} profile: a token transfer, an approval or an ownership function. Code registered there can move tokens or mislead apps. The mobile app blocks this mapping." },
  U1: { tone: "danger", text: "{P} profile's asset receiver changes: {extension} will run every time the profile receives {cur}, tokens or NFTs. A faulty one can stop the profile from receiving them." },
  U2: { tone: "caution", text: "The asset receiver is removed: {P} profile stops keeping track of the assets it receives." },
};

/** Fills {placeholders}; an unknown placeholder is left out rather than shown raw. */
export function fill(text: string, vars: Record<string, string | number | undefined>): string {
  return text.replace(/\{(\w+)\}/g, (_m, k: string) => (vars[k] === undefined ? "" : String(vars[k]))).replace(/ {2,}/g, " ").replace(/^([a-z])/, (m) => m.toUpperCase());
}

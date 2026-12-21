// Universal Profile skill — explain before you act: simulation, consequences, plain sentences, the activity summary (loaded on demand by app.mjs)
// Universal Profile Agent Skill v2.0.0 — MIT-0 — https://github.com/universal-everything/ai-universalprofile-skill
// Built from source fingerprint 8e16506a8132 (sha256 of the bundled src/ modules and build inputs) with `npm ci && npm run build` (esbuild, unminified). Do not edit; edit src/ instead.
import { $s7, $s8, $s10, $s11, $s12, $s13, $s18, $s20, $s25, $s28, $s29, $s32, $s33, $s36, $s37, $s38, $s46 } from "./app.mjs";
import { createRequire as __upCreateRequire } from "node:module";
const require = __upCreateRequire(import.meta.url);


// src/explain/run.ts
import { appendFile, readFile } from "node:fs/promises";
import { decodeFunctionData as decodeFunctionData2, getAddress as getAddress5 } from "./vendor-viem.mjs";
const { configKeys } = $s10;
const { ensureDir, paths: paths2, readJson: readJson2, writeJson: writeJson2 } = $s12;
const { toJson } = $s13;
const { UpError } = $s11;
const { readProfileRecord } = $s18;
const { assertNothingSecretToWrite } = $s20;
const { decodeCalldata } = $s25;
const { UP_ABI: UP_ABI2 } = $s28;
const { DATA_KEYS: DATA_KEYS4, allowedCallsKey, allowedDataKeysKey, permissionsArrayIndexKey, permissionsKey } = $s32;
const { verifyManifest } = $s33;
const { getDataBatch } = $s36;
const { getCode, tryRead } = $s37;
const { classifyDataKey: classifyDataKey4 } = $s38;
const { resolveAsset } = $s46;
import { parseAbi as parseAbi3 } from "./vendor-viem.mjs";

// src/explain/copy.ts
var PERMISSION_COPY = {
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
  _4337_PERMISSION: { id: "X-4337", name: "Gasless operations (ERC-4337)", subtext: "Can sign gasless operations for {P} profile through its 4337 extension, within its other permissions.", level: 1 }
};
var SUPER_PAIRS = [
  ["SUPER_CALL", "CALL"],
  ["SUPER_TRANSFERVALUE", "TRANSFERVALUE"],
  ["SUPER_STATICCALL", "STATICCALL"],
  ["SUPER_DELEGATECALL", "DELEGATECALL"],
  ["SUPER_SETDATA", "SETDATA"]
];
var WARNING = {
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
  W8: { tone: "danger", text: 'Wide access: {c} may use any {standard} contract, not just one. With "any function" or "transfer" that means every {standard} asset the profile owns.' },
  W8a: { tone: "danger", text: 'Wide access: {c} may use any {standard} contract, not just one. With "transfer" that means every NFT the profile owns.' },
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
  U2: { tone: "caution", text: "The asset receiver is removed: {P} profile stops keeping track of the assets it receives." }
};
function fill(text, vars) {
  return text.replace(/\{(\w+)\}/g, (_m, k) => vars[k] === void 0 ? "" : String(vars[k])).replace(/ {2,}/g, " ").replace(/^([a-z])/, (m) => m.toUpperCase());
}

// src/explain/format.ts
var ADDRESS = /^0x[0-9a-fA-F]{40}$/;
function shortAddress(a) {
  return ADDRESS.test(a) ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}
function formatUnits(value, decimals, maxFraction = 6) {
  const neg = value < 0n;
  const v = neg ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = v / base;
  let frac = decimals ? (v % base).toString().padStart(decimals, "0") : "";
  let rounded = false;
  if (frac.length > maxFraction) {
    rounded = /[1-9]/.test(frac.slice(maxFraction));
    frac = frac.slice(0, maxFraction);
  }
  frac = frac.replace(/0+$/, "");
  if (rounded && whole === 0n && frac === "") return { text: `${neg ? "-" : ""}<${`0.${"0".repeat(maxFraction - 1)}1`}`, rounded: true };
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return { text: `${neg ? "-" : ""}${grouped}${frac ? `.${frac}` : ""}`, rounded };
}
var approx = (f) => f.text.startsWith("<") ? `less than ${f.text.slice(1)}` : f.text.startsWith("-<") ? `less than ${f.text.slice(2)}` : `${f.rounded ? "≈ " : ""}${f.text}`;
var UNLIMITED = 2n ** 255n;
function nativeAmount(wei, lookup) {
  return `${approx(formatUnits(BigInt(wei), 18))} ${lookup.nativeSymbol}`;
}
var ESCAPES = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b[@-Z\\-_]/g;
var INVISIBLE = /[\p{Cf}\u034f\u115f\u1160\u17b4\u17b5\u180e\u2065\u3164\ufe00-\ufe0f\uffa0\u{e0000}-\u{e01ef}]/gu;
var CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
var CODE_READING = { alphabet: "23456789ABCDEFGHJKMNPQRSTVWXYZ", length: 6, kinds: ["LIMIT", "LEVEL", "CONFIG", "KEYSTORE", "EXPORT"] };
var isKindWord = (g) => CODE_READING.kinds.includes(g.toUpperCase());
var readsAsCode = (written) => {
  const code = written.replace(/[\s-]+/g, "").toUpperCase();
  return code.length === CODE_READING.length && [...code].every((ch) => CODE_READING.alphabet.includes(ch));
};
var STANDARD_NAME = /^(?:ERC|SHA|AES|RFC)[\s-]?\d{3}$/i;
var CIPHER_MODE = /^(?:GCM|CBC|CTR|CCM|ECB|OFB|CFB)$/i;
var CODE_REMOVED = "(code-like text removed)";
function codeShaped(groups, seps, kind) {
  const joined = groups.join("");
  const hyphens = seps.length > 0 && seps.every((s2) => s2.includes("-"));
  const capitals = !/[a-z]/.test(joined);
  const wordWithNumber = groups.length === 1 && /^(?:[A-Za-z]+\d+|\d+[a-z]+)$/.test(joined);
  if (kind !== void 0) return kind === kind.toUpperCase() || (/\d/.test(joined) ? !wordWithNumber : capitals);
  const mixed = groups.some((g) => /[A-Za-z]/.test(g) && /\d/.test(g));
  if (groups.length === 1) return mixed && !wordWithNumber;
  if (groups.length !== 2 || groups[0].length !== 3) return false;
  return mixed || hyphens && (capitals || /\d/.test(joined));
}
function codeSpans(t2) {
  const groups = [...t2.matchAll(/[A-Za-z0-9]+/g)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }));
  const between = (i) => t2.slice(groups[i].end, groups[i + 1].start);
  const codeFrom = (i) => {
    let n = 0;
    for (let j = i; j < groups.length; j++) {
      if (j > i && !/^[\s-]+$/.test(between(j - 1))) return void 0;
      n += groups[j].text.length;
      if (n >= CODE_READING.length) return n === CODE_READING.length && readsAsCode(t2.slice(groups[i].start, groups[j].end)) ? j : void 0;
    }
    return void 0;
  };
  const shaped = (i, j, kind) => codeShaped(groups.slice(i, j + 1).map((g) => g.text), groups.slice(i, j).map((_g, k) => between(i + k)), kind);
  const spans = [];
  for (let i = 0; i < groups.length; i++) {
    const kind = i + 1 < groups.length && isKindWord(groups[i].text) && /^[\s:]+$/.test(between(i)) ? groups[i].text : void 0;
    const behind = kind === void 0 ? void 0 : codeFrom(i + 1);
    if (behind !== void 0 && shaped(i + 1, behind, kind)) {
      spans.push([groups[i].start, groups[behind].end]);
      i = behind;
      continue;
    }
    const last = codeFrom(i);
    if (last === void 0) continue;
    const standard = STANDARD_NAME.test(t2.slice(groups[i].start, groups[last].end));
    if (!standard && !shaped(i, last)) continue;
    if (!standard) spans.push([groups[i].start, groups[last].end]);
    else if (last > i) {
      const next = codeFrom(last);
      if (next !== void 0 && shaped(last, next) && !CIPHER_MODE.test(groups[next].text)) {
        spans.push([groups[last].start, groups[next].end]);
        i = next;
        continue;
      }
    }
    i = last;
  }
  return spans;
}
var looksLikeCode = (s2) => codeSpans(s2).length > 0;
function removeCodes(t2) {
  let out = "";
  let at = 0;
  for (const [start, end] of codeSpans(t2)) {
    out += t2.slice(at, start) + CODE_REMOVED;
    at = end;
  }
  return out + t2.slice(at);
}
function stripUnsafe(s2, max2 = 400) {
  const t2 = removeCodes(String(s2).slice(0, Math.max(max2 * 4, 2048)).replace(ESCAPES, " ").replace(INVISIBLE, "").replace(CONTROL, " ").replace(/\s+/g, " ").trim());
  return t2.length > max2 ? `${t2.slice(0, max2).trimEnd()}…` : t2;
}
function untrusted(s2, max2 = 200) {
  return stripUnsafe(String(s2 ?? "").replace(/["“”„‟«»`´]/g, "'"), max2);
}
function safeLabel(s2, max2 = 24) {
  if (!s2) return void 0;
  const t2 = s2.replace(INVISIBLE, "").replace(/[^\p{L}\p{N} ._+\-$€£¥]/gu, "").replace(/\s+/g, " ").trim().slice(0, max2).trim();
  if (!t2 || /^0x[0-9a-fA-F]{6,}/.test(t2) || /https?:|www\./i.test(s2) || looksLikeCode(t2)) return void 0;
  return t2;
}
function safeHost(s2, max2 = 80) {
  if (!s2) return void 0;
  const h = String(s2).trim().toLowerCase();
  if (h.length > max2 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::\d{1,5})?$/.test(h) || looksLikeCode(h)) return void 0;
  return h;
}
function tokenName(token, lookup) {
  const f = lookup.tokens[token.toLowerCase()];
  const label = safeLabel(f?.symbol, 12) ?? safeLabel(f?.name);
  if (!label) return `the token at ${shortAddress(token)}`;
  return lookup.nativeSymbol && label.toLowerCase() === lookup.nativeSymbol.toLowerCase() ? `the token "${label}" at ${shortAddress(token)} (not the ${lookup.nativeSymbol} coin)` : label;
}
function tokenAmount(token, amount, lookup) {
  const f = lookup.tokens[token.toLowerCase()];
  const v = BigInt(amount);
  const name = tokenName(token, lookup);
  if (f?.standard === "LSP8" || f?.standard === "ERC721") return `${v} ${v === 1n ? "item" : "items"} of ${name}`;
  if (f?.decimals === void 0) return `${formatUnits(v, 0).text} base units of ${name}`;
  return `${approx(formatUnits(v, f.decimals))} ${name}`;
}
function who(address, lookup) {
  const a = address.toLowerCase();
  if (lookup.profile && a === lookup.profile.toLowerCase()) return "my profile";
  if (lookup.signer && a === lookup.signer.toLowerCase()) return "my key";
  const name = safeLabel(lookup.names[a], 32);
  return name ? `${shortAddress(address)} (${name})` : shortAddress(address);
}
function joinAnd(parts) {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}
var plural = (n, one, many = `${one}s`) => `${n} ${BigInt(n) === 1n ? one : many}`;
var cap = (s2) => s2 ? s2[0].toUpperCase() + s2.slice(1) : s2;
function duration(seconds) {
  const s2 = Number(seconds);
  if (s2 >= 86400 && s2 % 86400 === 0) return plural(s2 / 86400, "day");
  if (s2 >= 3600 && s2 % 3600 === 0 && s2 < 172800) return plural(s2 / 3600, "hour");
  if (s2 < 90) return plural(Math.max(1, Math.round(s2)), "second");
  if (s2 < 5400) return plural(Math.round(s2 / 60), "minute");
  if (s2 < 172800) return plural(Math.round(s2 / 3600), "hour");
  return plural(Math.round(s2 / 86400), "day");
}
function utcTime(unixSeconds) {
  const d = new Date(Number(unixSeconds) * 1e3);
  return Number.isNaN(d.getTime()) ? String(unixSeconds) : `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

// src/explain/activity.ts
var VERB_WORDS = {
  "exec send": "sent a transaction from the profile",
  "exec batch": "sent several calls from the profile",
  "exec relay": "sent a relayed call from the profile",
  "exec userop": "sent a gasless operation from the profile",
  "token transfer": "sent tokens",
  "token approve": "changed who may spend tokens",
  follow: "followed a profile",
  unfollow: "unfollowed a profile",
  "follow batch": "followed several profiles",
  "profile metadata set": "updated the profile's name, pictures or info",
  "account deploy": "created my profile on a network",
  "controller add": "added a controller to the profile",
  "controller edit": "changed a controller's permissions",
  "controller remove": "removed a controller from the profile",
  "sign message": "signed a message",
  "sign typed-data": "signed structured data",
  "x402 pay": "paid for web content",
  "policy set": "changed my limits",
  "policy preset": "changed how much I may do on my own",
  "config set": "changed a setting",
  "backup export": "wrote a backup of my account",
  "key backup": "wrote a backup of my key",
  "backup import": "restored from a backup",
  "contract call": "called a contract"
};
var past = (what) => {
  const irregular = { send: "sent", pay: "paid", make: "made", take: "took", let: "let", write: "wrote", run: "ran", "re-write": "re-wrote", give: "gave", read: "read", put: "put", set: "set", go: "went", withdraw: "withdrew", do: "did", get: "got", keep: "kept", lose: "lost", spend: "spent", hold: "held" };
  const m = /^([a-z-]+)(.*)$/s.exec(what);
  if (!m) return what;
  const v = m[1];
  const done = irregular[v] ?? (v.endsWith("e") ? `${v}d` : /[^aeiou]y$/.test(v) ? `${v.slice(0, -1)}ied` : /^(stop|plan|drop)$/.test(v) ? `${v}${v.slice(-1)}ed` : `${v}ed`);
  return `${done}${m[2]}`;
};
function parseSince(input, now = Date.now()) {
  const day = (ms) => Date.parse(new Date(ms).toISOString().slice(0, 10));
  const v = (input ?? "today").trim().toLowerCase();
  if (v === "today" || v === "") return { since: day(now), until: now };
  if (v === "yesterday") return { since: day(now) - 864e5, until: day(now), wholeDay: true };
  const rel = /^(\d{1,4})\s*(h|d|w)$/.exec(v);
  if (rel) return { since: now - Number(rel[1]) * (rel[2] === "h" ? 36e5 : rel[2] === "d" ? 864e5 : 7 * 864e5), until: now };
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const start = Date.parse(v);
    if (Number.isNaN(start)) throw new Error(`cannot read "${input}" as a date`);
    return start + 864e5 <= now ? { since: start, until: start + 864e5, wholeDay: true } : { since: start, until: now };
  }
  const t2 = Date.parse(input);
  if (Number.isNaN(t2)) throw new Error(`cannot read "${input}" as a time: use today, yesterday, 24h, 7d, a date (2026-12-19) or an ISO time`);
  return { since: t2, until: now };
}
function sentWei(l) {
  const digits = (v) => typeof v === "string" && /^\d{1,78}$/.test(v);
  if (digits(l.totalValue)) return BigInt(l.totalValue);
  const decoded = l.decoded?.totalValue;
  if (digits(decoded)) return BigInt(decoded);
  const verb = String(l.action ?? "");
  if (verb === "account 4337 deposit" && digits(l.amount)) return BigInt(l.amount);
  const deposit = l.deposit?.amount;
  if (verb === "account 4337 enable" && digits(deposit)) return BigInt(deposit);
  return 0n;
}
function buildActivity(lines, period, w, now = Date.now()) {
  const inPeriod = (l) => {
    const t2 = Date.parse(String(l.at ?? ""));
    return !Number.isNaN(t2) && t2 >= period.since && (period.wholeDay ? t2 < period.until : t2 <= period.until);
  };
  const results = lines.map((l, i) => ({ l, i })).filter(({ l }) => (l.event === "done" || l.event === "failed") && typeof l.digest === "string");
  const taken = /* @__PURE__ */ new Set();
  const items = [];
  const events = [];
  const spent = /* @__PURE__ */ new Map();
  lines.forEach((l, i) => {
    if (!inPeriod(l)) return;
    if (l.decision && l.action) {
      const r = results.find((x) => x.i > i && x.l.digest === l.digest && !taken.has(x.i));
      if (r) taken.add(r.i);
      const status = r ? r.l.event === "done" ? "done" : "failed" : l.local === true ? "done" : "started";
      const chain = typeof l.chainId === "number" ? w.chain(l.chainId) : void 0;
      const said = typeof l.what === "string" && l.what ? past(l.what) : typeof l.usdc === "string" && l.action === "x402 pay" ? `paid $${l.usdc} for web content` : VERB_WORDS[l.action.replace(/ \([^)]*\)$/, "")] ?? `ran "${l.action}"`;
      const how = l.decision === "policy" ? "on-my-own" : l.decision === "code" ? "approved" : "allowed";
      const text = `${said[0].toUpperCase()}${said.slice(1)}${chain && !said.includes(chain) ? ` on ${chain}` : ""}`;
      items.push({ at: String(l.at), text, action: l.action, ...chain ? { chain, chainId: l.chainId } : {}, how, status, ...typeof l.severity === "string" ? { severity: l.severity } : {}, ...r && typeof r.l.txHash === "string" ? { txHash: r.l.txHash } : {} });
      const wei = status === "done" && typeof l.chainId === "number" ? sentWei(l) : 0n;
      if (wei > 0n) spent.set(l.chainId, (spent.get(l.chainId) ?? 0n) + wei);
    } else if (l.event && l.event !== "done" && l.event !== "failed") {
      events.push({ at: String(l.at), text: l.code === "AGENT_SECRET_IN_PAID_CONTENT" ? "Stopped paying for web content: something I paid for contained my own key." : `Security note from "${l.action ?? "the skill"}": ${String(l.code ?? l.event).toLowerCase().replace(/_/g, " ")}.` });
    }
  });
  const done = items.filter((x) => x.status !== "failed");
  const onMyOwn = done.filter((x) => x.how === "on-my-own").length;
  const approved = done.length - onMyOwn;
  const failed = items.length - done.length;
  const spentList = [...spent].map(([chainId, wei]) => ({ chainId, chain: w.chain(chainId), amount: `${approx(formatUnits(wei, 18))} ${w.symbol(chainId)}` }));
  const when = (iso) => iso.slice(11, 16);
  const mark = (x) => x.status === "failed" ? " (didn't go through)" : x.status === "started" ? " (started; I have no record that it finished)" : "";
  const howWords = (x) => x.how === "on-my-own" ? "" : x.how === "approved" ? " (you approved it)" : " (you allowed it)";
  const sinceDay = new Date(period.since).toISOString().slice(0, 10);
  const untilDay = new Date(period.wholeDay ? period.until - 1 : period.until).toISOString().slice(0, 10);
  const today = new Date(now).toISOString().slice(0, 10);
  const yesterday = new Date(Date.parse(today) - 864e5).toISOString().slice(0, 10);
  const span = sinceDay === untilDay ? sinceDay === today ? "today" : sinceDay === yesterday && period.wholeDay ? `yesterday (${sinceDay})` : `on ${sinceDay}` : `since ${sinceDay}`;
  const head = !items.length ? `I did nothing that changes anything ${span}.` : `Here's what I did ${span}: ${plural(done.length, "thing")}${done.length ? ` (${onMyOwn} on my own inside my limits, ${approved} you approved)` : ""}${failed ? `, and ${plural(failed, "attempt")} that didn't go through` : ""}.`;
  const multiDay = sinceDay !== untilDay;
  const body = items.slice(-30).map((x) => `- ${multiDay ? `${x.at.slice(0, 10)} ` : ""}${when(x.at)} ${x.text}${howWords(x)}${mark(x)}`);
  const total = spentList.length ? [`In total I sent ${spentList.map((x) => `${x.amount} on ${x.chain}`).join(", ")}.`] : [];
  const notes = events.map((e) => `⚠️ ${e.at.slice(0, 16).replace("T", " ")} ${e.text}`);
  const more = items.length > 30 ? [`(${items.length - 30} earlier ones are in the list, not shown here.)`] : [];
  return {
    since: new Date(period.since).toISOString(),
    until: new Date(period.until).toISOString(),
    count: items.length,
    onMyOwn,
    approved,
    failed,
    spent: spentList,
    items,
    events,
    say: [head, ...more, ...body, ...total, ...notes, ...items.length ? ["Times are UTC."] : []].join("\n")
  };
}

// src/explain/changes.ts
import { decodeEventLog, getAddress as getAddress2, parseAbi, toEventSelector } from "./vendor-viem.mjs";

// src/explain/keys.ts
import { getAddress } from "./vendor-viem.mjs";
const { DATA_KEYS, KNOWN_EXTENSION_SELECTORS } = $s32;
const { classifyDataKey } = $s38;
var L = (h) => h.toLowerCase().replace(/^0x/, "");
var KNOWN_KEYS = [
  { key: DATA_KEYS.LSP3Profile, name: "LSP3Profile", label: "your profile info (name, picture, links)", type: "Singleton" },
  { key: DATA_KEYS["SupportedStandards:LSP3Profile"], name: "SupportedStandards:LSP3Profile", label: "the marker that says this is a Universal Profile", type: "Singleton" },
  { key: DATA_KEYS["LSP5ReceivedAssets[]"], name: "LSP5ReceivedAssets[]", label: "your received assets list", type: "Array" },
  { key: DATA_KEYS.LSP5ReceivedAssetsMapPrefix, name: "LSP5ReceivedAssetsMap:<address>", label: "your received assets list", type: "Mapping" },
  { key: DATA_KEYS["LSP10Vaults[]"], name: "LSP10Vaults[]", label: "your vaults list", type: "Array" },
  { key: DATA_KEYS.LSP10VaultsMapPrefix, name: "LSP10VaultsMap:<address>", label: "your vaults list", type: "Mapping" },
  { key: DATA_KEYS["LSP12IssuedAssets[]"], name: "LSP12IssuedAssets[]", label: "your issued assets list", type: "Array" },
  { key: DATA_KEYS.LSP12IssuedAssetsMapPrefix, name: "LSP12IssuedAssetsMap:<address>", label: "your issued assets list", type: "Mapping" },
  { key: DATA_KEYS.LSP1UniversalReceiverDelegate, name: "LSP1UniversalReceiverDelegate", label: "your asset receiver (the code that runs for every incoming asset)", type: "Singleton" },
  { key: DATA_KEYS.LSP1UniversalReceiverDelegatePrefix, name: "LSP1UniversalReceiverDelegate:<bytes32>", label: "your asset receiver for one kind of notification", type: "Mapping" },
  { key: DATA_KEYS["AddressPermissions[]"], name: "AddressPermissions[]", label: "your list of controllers", type: "Array" },
  { key: DATA_KEYS.AddressPermissionsPermissionsPrefix, name: "AddressPermissions:Permissions:<address>", label: "a controller's permissions", type: "Mapping" },
  { key: DATA_KEYS.AddressPermissionsAllowedCallsPrefix, name: "AddressPermissions:AllowedCalls:<address>", label: "the contracts a controller may call", type: "Mapping" },
  { key: DATA_KEYS.AddressPermissionsAllowedERC725YDataKeysPrefix, name: "AddressPermissions:AllowedERC725YDataKeys:<address>", label: "the profile data a controller may change", type: "Mapping" },
  { key: DATA_KEYS.AddressPermissionsPrefix, name: "AddressPermissions:*", label: "all controller permission keys", type: "Group" },
  { key: DATA_KEYS.LSP17ExtensionPrefix, name: "LSP17Extension:<bytes4>", label: "your extensions (extra functions on your profile)", type: "Mapping" },
  // assets and vaults (seen when the profile calls a token or vault it owns)
  { key: "0xdeba1e292f8ba88238e10ab3c7f88bd4be4fac56cad5194b6ecceaf653468af1", name: "LSP4TokenName", label: "the token's name", type: "Singleton" },
  { key: "0x2f0a68ab07768e01943a599e73362a0e17a63a72e94dd2e384d2c1d4db932756", name: "LSP4TokenSymbol", label: "the token's symbol", type: "Singleton" },
  { key: "0xe0261fa95db2eb3b5439bd033cda66d56b96f92f243a8228fd87550ed7bdfdb3", name: "LSP4TokenType", label: "the token's type (token, NFT, collection)", type: "Singleton" },
  { key: "0x9afb95cacc9f95858ec44aa8c3b685511002e30ae54415823f406128b85b238e", name: "LSP4Metadata", label: "the asset's info (images, links, description)", type: "Singleton" },
  { key: "0x114bd03b3a46d48759680d81ebb2b414fda7d030a7105a851867accf1c2352e7", name: "LSP4Creators[]", label: "the asset's creators list", type: "Array" },
  { key: "0x6de85eaf5d982b4e5da00000", name: "LSP4CreatorsMap:<address>", label: "the asset's creators list", type: "Mapping" },
  { key: "0xf675e9361af1c1664c1868cfa3eb97672d6b1a513aa5b81dec34c9ee330e818d", name: "LSP8TokenIdFormat", label: "the NFT ID format", type: "Singleton" },
  { key: "0x1a7628600c3bac7101f53697f48df381ddc36b9015e7d7c9c5633d1252aa2843", name: "LSP8TokenMetadataBaseURI", label: "the NFT info base address", type: "Singleton" },
  { key: "0x708e7b881795f2e6b6c2752108c177ec89248458de3bf69d0d43480b3e5034e6", name: "LSP8ReferenceContract", label: "the NFT reference contract", type: "Singleton" },
  { key: "0xeafec4d89fa9619884b60000", name: "SupportedStandards:<standard>", label: "a marker that says which standard a contract follows", type: "Mapping" }
];
var SINGLETONS = new Map(KNOWN_KEYS.filter((r) => r.type === "Singleton" || r.type === "Array").map((r) => [L(r.key), r]));
var MAPPINGS = KNOWN_KEYS.filter((r) => r.type === "Mapping");
var ARRAYS = KNOWN_KEYS.filter((r) => r.type === "Array");
var GROUP = L(DATA_KEYS.AddressPermissionsPrefix);
var OWN_PERMISSION_PREFIXES = [GROUP, L(DATA_KEYS.AddressPermissionsIndexPrefix), L(DATA_KEYS.LSP1UniversalReceiverDelegatePrefix), L(DATA_KEYS.LSP17ExtensionPrefix)];
function ownPermission(k, full) {
  if (full) return classifyDataKey(`0x${k}`).admin;
  return OWN_PERMISSION_PREFIXES.some((p) => k.startsWith(p));
}
function describeDataKey(keyOrPrefix) {
  const k = L(keyOrPrefix);
  const full = k.length === 64;
  const cls = full ? classifyDataKey(`0x${k}`).class : "data";
  const base = { class: cls, needsOwnPermission: ownPermission(k, full), wide: !full && k.length < 20 };
  if (!/^([0-9a-f]{2}){1,32}$/.test(k)) return { ...base, label: "data the skill doesn't know", kind: "unknown", needsOwnPermission: false, wide: false };
  const exact = SINGLETONS.get(k);
  if (exact) return { ...base, label: exact.type === "Array" ? `${exact.label} (how many entries it has)` : exact.label, schemaName: exact.name, kind: exact.type === "Array" ? "array-length" : "singleton" };
  for (const a of ARRAYS) {
    const p = L(a.key).slice(0, 32);
    if (k === p) return { ...base, label: `${a.label} (its entries)`, schemaName: a.name, kind: "array-items", needsOwnPermission: a.name === "AddressPermissions[]" };
    if (full && k.startsWith(p)) {
      const n = BigInt(`0x${k.slice(32)}`);
      return { ...base, label: `${a.label}, entry ${n + 1n}`, schemaName: a.name.replace("[]", `[${n}]`), kind: "array-item", part: n.toString() };
    }
  }
  for (const m of MAPPINGS) {
    const p = L(m.key);
    if (k === p) return { ...base, label: `${m.label} (any ${m.name.includes("<bytes4>") ? "function" : m.name.includes("<bytes32>") ? "kind" : m.name.includes("<standard>") ? "standard" : "address"})`, schemaName: m.name, kind: "mapping-prefix" };
    if (k.startsWith(p) && k.length > p.length) {
      const rest = k.slice(p.length);
      if (m.name.includes("<bytes4>")) {
        const sel2 = `0x${rest.slice(0, 8)}`;
        const fn = KNOWN_EXTENSION_SELECTORS[sel2];
        return { ...base, label: fn ? `the extension for the function ${fn.replace(/ \(.*$/, "")}` : "the extension for an unknown function", schemaName: m.name.replace("<bytes4>", sel2), kind: "mapping", part: sel2 };
      }
      if (m.name.includes("<address>") && rest.length === 40) {
        const who2 = getAddress(`0x${rest}`);
        const subject = m.name.startsWith("AddressPermissions:") ? m.label.replace(/^a controller's/, `${shortAddress(who2)}'s`).replace(/a controller may/, `${shortAddress(who2)} may`) : `${m.label}: ${shortAddress(who2)}`;
        return { ...base, label: subject, schemaName: m.name.replace("<address>", who2.toLowerCase()), kind: "mapping", part: who2 };
      }
      return { ...base, label: m.label, schemaName: m.name, kind: full ? "mapping" : "prefix", part: `0x${rest}` };
    }
  }
  if (k === GROUP) return { ...base, label: "all controller permission keys", schemaName: "AddressPermissions:*", kind: "group-prefix", needsOwnPermission: true, wide: true };
  if (full) return { ...base, label: k.startsWith(GROUP) ? "a controller key the Key Manager does not recognise" : "data the skill doesn't know", kind: "unknown" };
  const covers = KNOWN_KEYS.filter((r) => L(r.key).startsWith(k)).map((r) => r.label);
  const unique = [...new Set(covers)];
  return { ...base, label: unique.length ? `${unique.slice(0, 2).join(", ")}${unique.length > 2 ? " and more" : ""}, and other data that starts the same way` : "data the skill doesn't know", kind: "prefix" };
}

// src/explain/changes.ts
const { TYPE_IDS } = $s32;
var NATIVE_LOG_ADDRESS = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
var EVENTS = parseAbi([
  // ERC-20 (and the synthetic native transfer) / ERC-721: same signature, the NFT indexes its third argument
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Approval(address indexed owner, address indexed spender, uint256 value)",
  "event ApprovalForAll(address indexed owner, address indexed operator, bool approved)",
  // ERC-1155
  "event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)",
  "event TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] values)",
  // ERC725Y, ERC725X
  "event DataChanged(bytes32 indexed dataKey, bytes dataValue)",
  "event Executed(uint256 indexed operationType, address indexed target, uint256 value, bytes4 indexed selector)",
  "event ContractCreated(uint256 indexed operationType, address indexed contractAddress, uint256 value, bytes32 indexed salt)",
  // LSP14
  "event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner)",
  "event OwnershipTransferred(address indexed previousOwner, address indexed newOwner)",
  "event RenounceOwnershipStarted()",
  "event OwnershipRenounced()",
  // LSP0 / LSP1 / LSP6
  "event UniversalReceiver(address indexed from, uint256 indexed value, bytes32 indexed typeId, bytes receivedData, bytes returnedValue)",
  "event PermissionsVerified(address indexed signer, uint256 indexed value, bytes4 indexed selector)",
  // LSP26
  "event Follow(address follower, address addr)",
  "event Unfollow(address unfollower, address addr)",
  // LSP23
  "event DeployedERC1167Proxies(address indexed primaryContract, address indexed secondaryContract, (bytes32 salt, uint256 fundingAmount, address implementationContract, bytes initializationCalldata) primaryContractDeploymentInit, (uint256 fundingAmount, address implementationContract, bytes initializationCalldata, bool addPrimaryContractAddress, bytes extraInitializationParams) secondaryContractDeploymentInit, address postDeploymentModule, bytes postDeploymentModuleCalldata)",
  // ERC-4337 EntryPoint v0.6, WETH
  "event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)",
  "event Deposited(address indexed account, uint256 totalDeposit)",
  "event Withdrawn(address indexed account, address withdrawAddress, uint256 amount)",
  "event BeforeExecution()",
  "event Deposit(address indexed dst, uint256 wad)",
  "event Withdrawal(address indexed src, uint256 wad)"
]);
var LSP7_EVENTS = parseAbi([
  "event Transfer(address indexed operator, address indexed from, address indexed to, uint256 amount, bool force, bytes data)",
  "event OperatorAuthorizationChanged(address indexed operator, address indexed tokenOwner, uint256 indexed amount, bytes operatorNotificationData)",
  "event OperatorRevoked(address indexed operator, address indexed tokenOwner, bool indexed notified, bytes operatorNotificationData)"
]);
var LSP8_EVENTS = parseAbi([
  "event Transfer(address operator, address indexed from, address indexed to, bytes32 indexed tokenId, bool force, bytes data)",
  "event OperatorAuthorizationChanged(address indexed operator, address indexed tokenOwner, bytes32 indexed tokenId, bytes operatorNotificationData)",
  "event OperatorRevoked(address indexed operator, address indexed tokenOwner, bytes32 indexed tokenId, bool notified, bytes operatorNotificationData)"
]);
var NFT_EVENTS = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
  "event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId)"
]);
var BY_TOPIC = /* @__PURE__ */ new Map();
for (const [abi, family] of [[EVENTS, "base"], [LSP7_EVENTS, "lsp7"], [LSP8_EVENTS, "lsp8"], [NFT_EVENTS, "nft"]]) {
  for (const item of abi) {
    const t2 = toEventSelector(item).toLowerCase();
    BY_TOPIC.set(t2, [...BY_TOPIC.get(t2) ?? [], { abi: [item], family }]);
  }
}
var PLUMBING = {
  Executed: "the profile ran a call",
  PermissionsVerified: "the Key Manager checked the key's permissions",
  UniversalReceiver: "a receiver was notified",
  UserOperationEvent: "a gasless operation was processed",
  Deposited: "a gas deposit was topped up",
  Withdrawn: "a gas deposit was withdrawn",
  BeforeExecution: "gasless operations started",
  DeployedERC1167Proxies: "the profile factory created a profile and its Key Manager",
  Deposit: "coins were wrapped",
  Withdrawal: "coins were unwrapped"
};
var ZERO = "0x0000000000000000000000000000000000000000";
var VALUE_RECEIVED = TYPE_IDS.LSP0ValueReceived.toLowerCase();
var eq = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
var wellFormed = (log) => !!log && typeof log.address === "string" && Array.isArray(log.topics) && log.topics.length <= 4 && log.topics.every((t2) => typeof t2 === "string" && /^0x[0-9a-fA-F]{64}$/.test(t2)) && typeof log.data === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(log.data);
function decode(log) {
  if (!wellFormed(log)) return void 0;
  const topic0 = log.topics[0]?.toLowerCase();
  if (!topic0) return void 0;
  for (const c of BY_TOPIC.get(topic0) ?? []) {
    try {
      const d = decodeEventLog({ abi: c.abi, data: log.data, topics: log.topics, strict: true });
      return { name: String(d.eventName), args: d.args ?? {}, family: c.family };
    } catch {
    }
  }
  return void 0;
}
function moveText(what, from, to, lookup, past2) {
  const v = (present, done) => past2 ? done : present;
  if (eq(from, lookup.profile)) return `${v("send", "sent")} ${what} from my profile to ${who(to, lookup)}`;
  if (eq(to, lookup.profile)) return `my profile ${v("receives", "received")} ${what} from ${eq(from, ZERO) ? "a new mint" : who(from, lookup)}`;
  if (eq(from, lookup.signer)) return `${v("send", "sent")} ${what} from my key's gas money to ${who(to, lookup)}`;
  if (eq(from, ZERO)) return `${what} ${v("is", "was")} created for ${who(to, lookup)}`;
  if (eq(to, ZERO)) return `${what} of ${who(from, lookup)} ${v("is", "was")} burned`;
  return `${what} ${v("moves", "moved")} from ${who(from, lookup)} to ${who(to, lookup)}`;
}
function stateChangesFromLogs(logs, lookup, past2 = false) {
  const out = [];
  const net = /* @__PURE__ */ new Map();
  const bump = (asset, from, to, amount) => {
    if (!lookup.profile) return;
    if (eq(from, lookup.profile)) net.set(asset, (net.get(asset) ?? 0n) - amount);
    if (eq(to, lookup.profile)) net.set(asset, (net.get(asset) ?? 0n) + amount);
  };
  const v = (present, done) => past2 ? done : present;
  const traced = logs.some((l) => eq(l.address, NATIVE_LOG_ADDRESS));
  const unpaired = /* @__PURE__ */ new Map();
  const nativeMove = (from, to, amount, side) => {
    if (traced || amount === 0n) return;
    const key = `${from.toLowerCase()}|${to.toLowerCase()}|${amount}`;
    const p = unpaired.get(key) ?? { sent: 0, received: 0 };
    unpaired.set(key, p);
    const other = side === "sent" ? "received" : "sent";
    if (p[other] > 0) {
      p[other]--;
      return;
    }
    p[side]++;
    bump("native", from, to, amount);
    out.push({ kind: "native", from: getAddress2(from), to: getAddress2(to), amount: amount.toString(), text: moveText(nativeAmount(amount, lookup), from, to, lookup, past2) });
  };
  for (const log of logs) {
    let address;
    try {
      address = getAddress2(log.address);
    } catch {
      out.push({ kind: "unknown", address: ZERO, text: "an event the skill can't read, from a contract it can't name" });
      continue;
    }
    const d = decode(log);
    if (!d) {
      const topic0 = wellFormed(log) ? log.topics[0] : void 0;
      out.push({ kind: "unknown", address, ...topic0 ? { topic0 } : {}, text: `an event the skill can't read, from ${who(address, lookup)}` });
      continue;
    }
    const a = d.args;
    const native = eq(address, NATIVE_LOG_ADDRESS);
    const std = (fallback) => lookup.tokens[address.toLowerCase()]?.standard ?? fallback;
    switch (d.name) {
      case "Transfer": {
        if (d.family === "base" && native) {
          bump("native", a.from, a.to, a.value);
          out.push({ kind: "native", from: getAddress2(a.from), to: getAddress2(a.to), amount: a.value.toString(), text: moveText(nativeAmount(a.value, lookup), a.from, a.to, lookup, past2) });
        } else if (d.family === "base" || d.family === "lsp7") {
          const amount = d.family === "lsp7" ? a.amount : a.value;
          bump(address.toLowerCase(), a.from, a.to, amount);
          out.push({ kind: "token", token: address, standard: std(d.family === "lsp7" ? "LSP7" : "ERC20"), from: getAddress2(a.from), to: getAddress2(a.to), amount: amount.toString(), text: moveText(tokenAmount(address, amount, lookup), a.from, a.to, lookup, past2) });
        } else {
          const id = d.family === "lsp8" ? String(a.tokenId) : a.tokenId.toString();
          bump(address.toLowerCase(), a.from, a.to, 1n);
          out.push({ kind: "token", token: address, standard: std(d.family === "lsp8" ? "LSP8" : "ERC721"), from: getAddress2(a.from), to: getAddress2(a.to), tokenId: id, text: moveText(`the NFT ${shortId(id)} of ${tokenName(address, lookup)}`, a.from, a.to, lookup, past2) });
        }
        break;
      }
      case "TransferSingle":
      case "TransferBatch": {
        const total = d.name === "TransferSingle" ? a.value : a.values.reduce((t2, x) => t2 + x, 0n);
        bump(address.toLowerCase(), a.from, a.to, total);
        out.push({ kind: "token", token: address, standard: "ERC1155", from: getAddress2(a.from), to: getAddress2(a.to), amount: total.toString(), text: moveText(`${total} ${total === 1n ? "item" : "items"} of ${tokenName(address, lookup)}`, a.from, a.to, lookup, past2) });
        break;
      }
      case "Approval": {
        if (d.family === "nft") {
          const revoked = eq(a.approved, ZERO);
          out.push({ kind: "approval", token: address, standard: std("ERC721"), owner: getAddress2(a.owner), spender: getAddress2(a.approved), tokenId: a.tokenId.toString(), unlimited: false, revoked, text: revoked ? `nobody else may move the NFT ${shortId(String(a.tokenId))} of ${tokenName(address, lookup)} any more` : `${who(a.approved, lookup)} ${v("may", "may now")} move the NFT ${shortId(String(a.tokenId))} of ${tokenName(address, lookup)} out of ${who(a.owner, lookup)}` });
        } else out.push(approval(address, std("ERC20"), a.owner, a.spender, a.value, lookup));
        break;
      }
      case "OperatorAuthorizationChanged": {
        if (d.family === "lsp7") out.push(approval(address, std("LSP7"), a.tokenOwner, a.operator, a.amount, lookup));
        else out.push({ kind: "approval", token: address, standard: std("LSP8"), owner: getAddress2(a.tokenOwner), spender: getAddress2(a.operator), tokenId: String(a.tokenId), unlimited: false, revoked: false, text: `${who(a.operator, lookup)} may move the NFT ${shortId(String(a.tokenId))} of ${tokenName(address, lookup)} out of ${who(a.tokenOwner, lookup)}` });
        break;
      }
      case "OperatorRevoked":
        out.push({ kind: "approval", token: address, standard: std(d.family === "lsp8" ? "LSP8" : "LSP7"), owner: getAddress2(a.tokenOwner), spender: getAddress2(a.operator), ...d.family === "lsp8" ? { tokenId: String(a.tokenId) } : { amount: "0" }, unlimited: false, revoked: true, text: `${who(a.operator, lookup)} may no longer move ${d.family === "lsp8" ? `the NFT ${shortId(String(a.tokenId))} of ` : ""}${tokenName(address, lookup)} out of ${who(a.tokenOwner, lookup)}` });
        break;
      case "ApprovalForAll":
        out.push({ kind: "approval", token: address, standard: std("ERC721"), owner: getAddress2(a.owner), spender: getAddress2(a.operator), unlimited: !!a.approved, revoked: !a.approved, all: true, text: a.approved ? `${who(a.operator, lookup)} may move EVERY item of ${tokenName(address, lookup)} out of ${who(a.owner, lookup)}, now and later, until it is taken back` : `${who(a.operator, lookup)} may no longer move items of ${tokenName(address, lookup)} out of ${who(a.owner, lookup)}` });
        break;
      case "DataChanged": {
        const info = describeDataKey(a.dataKey);
        const value = a.dataValue;
        const cleared = !value || value === "0x";
        const on = eq(address, lookup.profile) ? "" : ` on ${who(address, lookup)}`;
        out.push({ kind: "data", contract: address, key: a.dataKey, value, ...info.schemaName ? { keyName: info.schemaName } : {}, label: info.label, class: info.class, text: `${cleared ? v("clear", "cleared") : v("change", "changed")} ${info.label}${on}` });
        break;
      }
      case "OwnershipTransferStarted":
        out.push({ kind: "ownership", contract: address, step: "transfer-started", from: getAddress2(a.previousOwner), to: getAddress2(a.newOwner), text: `ownership of ${who(address, lookup)} ${v("starts", "started")} moving to ${who(a.newOwner, lookup)} (it becomes the owner once it accepts)` });
        break;
      case "OwnershipTransferred":
        out.push({ kind: "ownership", contract: address, step: "transferred", from: getAddress2(a.previousOwner), to: getAddress2(a.newOwner), text: eq(a.previousOwner, ZERO) ? `${who(address, lookup)} ${v("gets", "got")} its first owner, ${who(a.newOwner, lookup)}` : `${who(a.newOwner, lookup)} ${v("becomes", "became")} the owner of ${who(address, lookup)}` });
        break;
      case "RenounceOwnershipStarted":
        out.push({ kind: "ownership", contract: address, step: "renounce-started", text: `the countdown to remove the owner of ${who(address, lookup)} ${v("starts", "started")}` });
        break;
      case "OwnershipRenounced":
        out.push({ kind: "ownership", contract: address, step: "renounced", text: `${who(address, lookup)} ${v("loses", "lost")} its owner for good` });
        break;
      case "ContractCreated":
        out.push({ kind: "deploy", address: getAddress2(a.contractAddress), by: address, text: `a new contract ${v("is", "was")} created at ${shortAddress(getAddress2(a.contractAddress))}` });
        break;
      case "DeployedERC1167Proxies":
        out.push({ kind: "deploy", address: getAddress2(a.primaryContract), by: address, text: `a new profile ${v("is", "was")} created at ${shortAddress(getAddress2(a.primaryContract))}, with its Key Manager at ${shortAddress(getAddress2(a.secondaryContract))}` });
        break;
      case "Follow":
      case "Unfollow": {
        const follower = d.name === "Follow" ? a.follower : a.unfollower;
        out.push({ kind: "social", action: d.name === "Follow" ? "follow" : "unfollow", who: getAddress2(follower), target: getAddress2(a.addr), text: `${who(follower, lookup)} ${d.name === "Follow" ? v("follows", "followed") : v("unfollows", "unfollowed")} ${who(a.addr, lookup)}` });
        break;
      }
      default:
        if (d.name === "Executed" && a.operationType === 0n) nativeMove(address, a.target, a.value, "sent");
        if (d.name === "UniversalReceiver" && String(a.typeId).toLowerCase() === VALUE_RECEIVED) nativeMove(a.from, address, a.value, "received");
        out.push({ kind: "plumbing", address, event: d.name, text: PLUMBING[d.name] ?? d.name });
    }
  }
  for (const [asset, delta] of net) {
    if (delta === 0n || !lookup.profile) continue;
    const abs = delta < 0n ? -delta : delta;
    const what = asset === "native" ? nativeAmount(abs, lookup) : tokenAmount(asset, abs, lookup);
    out.push({ kind: "balance", account: lookup.profile, asset: asset === "native" ? "native" : getAddress2(asset), delta: delta.toString(), text: `in total my profile ${delta < 0n ? v("ends up with", "ended up with") : v("gains", "gained")} ${what}${delta < 0n ? " less" : ""}` });
  }
  return out;
}
var shortId = (id) => /^0x[0-9a-fA-F]{64}$/.test(id) ? BigInt(id) < 1000000000n ? `#${BigInt(id)}` : `${id.slice(0, 10)}…` : `#${id}`;
function approval(token, standard, owner, spender, amount, lookup) {
  const unlimited = amount >= UNLIMITED;
  const revoked = amount === 0n;
  const text = revoked ? `${who(spender, lookup)} may no longer take ${tokenName(token, lookup)} out of ${who(owner, lookup)}` : unlimited ? `${who(spender, lookup)} may take an UNLIMITED amount of ${tokenName(token, lookup)} out of ${who(owner, lookup)}: everything there now and everything that arrives later, until it is taken back` : `${who(spender, lookup)} may take up to ${tokenAmount(token, amount, lookup)} out of ${who(owner, lookup)}`;
  return { kind: "approval", token, standard, owner: getAddress2(owner), spender: getAddress2(spender), amount: amount.toString(), unlimited, revoked, text };
}
function tokensInLogs(logs) {
  const out = /* @__PURE__ */ new Set();
  for (const log of logs) {
    const d = decode(log);
    if (!d || eq(log.address, NATIVE_LOG_ADDRESS)) continue;
    if (["Transfer", "Approval", "ApprovalForAll", "OperatorAuthorizationChanged", "OperatorRevoked", "TransferSingle", "TransferBatch"].includes(d.name)) out.add(getAddress2(log.address));
  }
  return [...out];
}

// src/explain/explain.ts
import { decodeFunctionData, getAddress as getAddress4, parseAbi as parseAbi2, toFunctionSelector as toFunctionSelector2 } from "./vendor-viem.mjs";
const { DATA_KEYS: DATA_KEYS3 } = $s32;
const { classifyDataKey: classifyDataKey3 } = $s38;
const { UP_ABI } = $s28;
const { LSP } = $s7;

// src/explain/risk.ts
import { getAddress as getAddress3, toFunctionSelector } from "./vendor-viem.mjs";
const { CALLTYPE, DATA_KEYS: DATA_KEYS2, INTERFACE_IDS, PERMISSIONS, PERMISSION_NAMES, WILDCARD_BYTES4, KNOWN_EXTENSION_SELECTORS: KNOWN_EXTENSION_SELECTORS2 } = $s32;
const { decodeAllowedCalls, decodeAllowedDataKeys, isWildcardAddress } = $s29;
const { classifyDataKey: classifyDataKey2 } = $s38;
var P = PERMISSIONS;
var REPAIR_PERMISSIONS = P.ADDCONTROLLER | P.EDITPERMISSIONS;
var KNOWN_BITS = PERMISSION_NAMES.reduce((m, n) => m | P[n], 0n);
var L2 = (h) => h.toLowerCase().replace(/^0x/, "");
var lower = (a) => a.toLowerCase();
var TYPE_BIT = [
  [CALLTYPE.CALL, "CALL", "SUPER_CALL", "Call"],
  [CALLTYPE.VALUE, "TRANSFERVALUE", "SUPER_TRANSFERVALUE", "Transfer"],
  [CALLTYPE.STATICCALL, "STATICCALL", "SUPER_STATICCALL", "Static call"],
  [CALLTYPE.DELEGATECALL, "DELEGATECALL", void 0, "Delegate call"]
];
function activeMask(permissions) {
  let m = 0;
  for (const [type, bit, sup] of TYPE_BIT) if ((permissions & P[bit]) !== 0n && !(sup && (permissions & P[sup]) !== 0n)) m |= type;
  return m;
}
var entryKey = (c) => `${lower(c.address)}|${lower(c.standard)}|${lower(c.selector)}`;
var anyStandard = (c) => lower(c.standard) === WILDCARD_BYTES4;
var anySelector = (c) => lower(c.selector) === WILDCARD_BYTES4;
var isFullWildcard = (c) => isWildcardAddress(c.address) && anyStandard(c) && anySelector(c);
var STANDARD_NAMES = Object.fromEntries(
  Object.entries(INTERFACE_IDS).map(([name, id]) => [id.toLowerCase(), name.replace(/_v0_\d+$/, "").replace(/^(LSP\d+|ERC\d+).*$/, "$1")])
);
var standardName = (id) => STANDARD_NAMES[id.toLowerCase()];
var SCOPE_PHRASES = Object.fromEntries(
  [
    ["function transfer(address,address,uint256,bool,bytes)", "send tokens with"],
    ["function transfer(address,address,bytes32,bool,bytes)", "send NFTs of"],
    ["function transfer(address,uint256)", "send tokens with"],
    ["function transferFrom(address,address,uint256)", "move tokens or NFTs of"],
    ["function approve(address,uint256)", "let others spend"],
    ["function authorizeOperator(address,uint256,bytes)", "let others spend"],
    ["function authorizeOperator(address,bytes32,bytes)", "let others move NFTs of"],
    ["function follow(address)", "follow profiles on"],
    ["function unfollow(address)", "unfollow profiles on"],
    ["function setData(bytes32,bytes)", "change data on"],
    ["function setDataBatch(bytes32[],bytes[])", "change data on"]
  ].map(([sig, phrase]) => [toFunctionSelector(sig).toLowerCase(), phrase])
);
function describeAllowedEntry(c, names) {
  const types = [];
  if (c.callTypes & CALLTYPE.CALL) types.push("call");
  if (c.callTypes & CALLTYPE.VALUE) types.push("send coins");
  if (c.callTypes & CALLTYPE.STATICCALL) types.push("read");
  if (c.callTypes & CALLTYPE.DELEGATECALL) types.push("run code inside the profile (delegate call)");
  const std = anyStandard(c) ? void 0 : standardName(c.standard) ?? `contracts of the standard ${c.standard}`;
  const target = isWildcardAddress(c.address) ? std ? `any ${std} contract` : "any contract" : `${names.who(c.address)}${std ? ` (${std})` : ""}`;
  const onlyRead = c.callTypes === CALLTYPE.STATICCALL;
  const onlyValue = c.callTypes === CALLTYPE.VALUE;
  let action;
  if (anySelector(c)) action = onlyRead ? "read from" : onlyValue ? "send coins to" : "use anything on";
  else {
    const sel2 = lower(c.selector);
    const phrase = SCOPE_PHRASES[sel2];
    const known = names.fn?.(sel2);
    action = phrase ?? (known ? `call ${known.replace(/\(.*$/, "")} on` : `call one function (${c.selector}, which I can't name) on`);
    if (onlyRead) action = `read (${known?.replace(/\(.*$/, "") ?? c.selector}) from`;
  }
  const extra = !onlyRead && !onlyValue && types.length > 1 ? ` (allowed: ${types.join(", ")})` : "";
  return `${action} ${target}${extra}`;
}
var EMPTY_SNAPSHOT = { state: "unavailable", list: [], controllers: {}, data: {} };
function parseState(c, listed) {
  const state = { permissions: 0n, allowedCalls: [], allowedData: [], listed };
  if (!c) return state;
  if (L2(c.permissions).length === 64) state.permissions = BigInt(c.permissions);
  try {
    state.allowedCalls = decodeAllowedCalls(c.allowedCalls);
  } catch {
    state.allowedCalls = "invalid";
  }
  try {
    state.allowedData = decodeAllowedDataKeys(c.allowedData);
  } catch {
    state.allowedData = "invalid";
  }
  return state;
}
var addressOfKey = (key) => getAddress3(`0x${L2(key).slice(24)}`);
var byteLength = (v) => L2(v).length / 2;
var asAddress = (v) => v === "0x" || v === "" ? null : byteLength(v) === 20 ? getAddress3(v) : "invalid";
var GATED_EXTENSION_SELECTORS = new Set(
  [
    "function transfer(address,address,uint256,bool,bytes)",
    "function transfer(address,address,bytes32,bool,bytes)",
    "function transferBatch(address[],address[],uint256[],bool[],bytes[])",
    "function transferBatch(address[],address[],bytes32[],bool[],bytes[])",
    "function authorizeOperator(address,uint256,bytes)",
    "function authorizeOperator(address,bytes32,bytes)",
    "function increaseAllowance(address,uint256,bytes)",
    "function transfer(address,uint256)",
    "function transferFrom(address,address,uint256)",
    "function approve(address,uint256)",
    "function increaseAllowance(address,uint256)",
    "function safeTransferFrom(address,address,uint256)",
    "function safeTransferFrom(address,address,uint256,bytes)",
    "function safeTransferFrom(address,address,uint256,uint256,bytes)",
    "function safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)",
    "function setApprovalForAll(address,bool)",
    "function permit(address,address,uint256,uint256,uint8,bytes32,bytes32)",
    "function transferOwnership(address)"
  ].map((s2) => toFunctionSelector(s2).toLowerCase())
);
var isGatedExtensionSelector = (selector) => GATED_EXTENSION_SELECTORS.has(selector.toLowerCase());
function buildChange(snapshot, writes, opts = {}) {
  const fresh = snapshot.state === "fresh";
  const listBefore = new Set(snapshot.list.map(lower));
  const list2 = [...snapshot.list];
  let length = list2.length;
  const touched = /* @__PURE__ */ new Map();
  const touch = (address) => {
    const a = lower(address);
    if (!touched.has(a)) {
      const b = snapshot.controllers[a];
      touched.set(a, { raw: { permissions: b?.permissions ?? "0x", allowedCalls: b?.allowedCalls ?? "0x", allowedData: b?.allowedData ?? "0x", kind: b?.kind }, writes: { permissions: false, allowedCalls: false, allowedData: false, listChange: "none" }, issues: [] });
    }
    return touched.get(a);
  };
  const modules = [...opts.modules ?? []];
  const invalidList = [];
  const general = [];
  for (const { key, value } of writes) {
    const routing = classifyDataKey2(key);
    const v = (value ?? "0x").toLowerCase();
    switch (routing.class) {
      case "controller-permissions": {
        const t2 = touch(addressOfKey(key));
        t2.writes.permissions = true;
        t2.raw.permissions = v;
        if (v !== "0x" && byteLength(v) !== 32) t2.issues.push({ id: "W25a", length: byteLength(v) });
        break;
      }
      case "allowed-calls": {
        const t2 = touch(addressOfKey(key));
        t2.writes.allowedCalls = true;
        t2.raw.allowedCalls = v;
        try {
          decodeAllowedCalls(v);
        } catch (e) {
          const m = /element length (\d+)/.exec(String(e.message));
          t2.issues.push(m ? { id: "W25b", length: Number(m[1]) } : { id: "W25c" });
        }
        break;
      }
      case "allowed-data-keys": {
        const t2 = touch(addressOfKey(key));
        t2.writes.allowedData = true;
        t2.raw.allowedData = v;
        try {
          decodeAllowedDataKeys(v);
        } catch (e) {
          const m = /element length (\d+)/.exec(String(e.message));
          t2.issues.push({ id: "W25d", ...m ? { length: Number(m[1]) } : {} });
        }
        break;
      }
      case "permissions-array": {
        if (L2(key) === L2(DATA_KEYS2["AddressPermissions[]"])) {
          const n = v === "0x" ? 0 : Number(BigInt(v));
          length = Number.isSafeInteger(n) ? n : length;
          list2.length = Math.min(Math.max(length, 0), 4096);
        } else {
          const index = Number(BigInt(`0x${L2(key).slice(32)}`));
          const a = asAddress(v);
          if (a === "invalid") invalidList.push({ id: "W25e", length: byteLength(v) });
          else if (index < 4096) list2[index] = a;
        }
        break;
      }
      case "urd": {
        const a = asAddress(v);
        const before = snapshot.data[lower(key)];
        const main = L2(key) === L2(DATA_KEYS2.LSP1UniversalReceiverDelegate);
        modules.push({ kind: "receiver", ...main ? {} : { typeId: `0x${L2(key).slice(24)}` }, ...fresh ? { before: before && before !== "0x" && byteLength(before) === 20 ? getAddress3(before) : null } : {}, after: a === "invalid" ? null : a, ...a === "invalid" ? { issue: { id: "W25e", length: byteLength(v) } } : {} });
        break;
      }
      case "extension": {
        const before = snapshot.data[lower(key)];
        const len = byteLength(v);
        const ok = v === "0x" || len === 20 || len === 21;
        modules.push({
          kind: "extension",
          selector: `0x${L2(key).slice(24, 32)}`,
          ...fresh ? { before: before && before !== "0x" && byteLength(before) >= 20 ? getAddress3(`0x${L2(before).slice(0, 40)}`) : null } : {},
          after: ok && v !== "0x" ? getAddress3(`0x${L2(v).slice(0, 40)}`) : null,
          forwardsValue: len === 21 && L2(v).slice(40) === "01",
          ...ok ? {} : { issue: { id: "W25e", length: len } }
        });
        break;
      }
      case "lsp6-unknown":
        if (!general.length) general.push({ id: "W25f" });
        break;
      default:
        break;
    }
  }
  const listAfter = new Set(list2.slice(0, Math.max(length, 0)).filter((x) => !!x).map(lower));
  for (const a of /* @__PURE__ */ new Set([...listBefore, ...listAfter])) if (listBefore.has(a) !== listAfter.has(a)) touch(a).writes.listChange = listAfter.has(a) ? "added" : "removed";
  const controllers = [];
  const after = /* @__PURE__ */ new Map();
  for (const [a, t2] of touched) {
    const beforeState = fresh ? parseState(snapshot.controllers[a], listBefore.has(a)) : null;
    const afterState = parseState(t2.raw, listAfter.has(a));
    after.set(a, afterState.permissions);
    const w = t2.writes;
    if (!w.permissions && !w.allowedCalls && !w.allowedData && w.listChange === "none") continue;
    controllers.push({ address: getAddress3(a), before: beforeState, after: afterState, writes: w, issues: [...t2.issues, ...w.listChange !== "none" ? invalidList.splice(0) : []] });
  }
  if (invalidList.length && controllers[0]) controllers[0].issues.push(...invalidList);
  const adminCapableAfter = [];
  const contractAdminsAfter = [];
  if (fresh) {
    for (const a of /* @__PURE__ */ new Set([...Object.keys(snapshot.controllers), ...touched.keys()])) {
      const perms = after.has(a) ? after.get(a) : parseState(snapshot.controllers[a], true).permissions;
      if ((perms & REPAIR_PERMISSIONS) === 0n) continue;
      const kind = touched.get(a)?.raw.kind ?? snapshot.controllers[a]?.kind ?? "key";
      (kind === "contract" ? contractAdminsAfter : adminCapableAfter).push(getAddress3(a));
    }
  }
  return { context: opts.context ?? "approval", snapshot: snapshot.state, agentKey: opts.agentKey, universalReceiver: snapshot.universalReceiver, controllers, adminCapableAfter, contractAdminsAfter, modules, ...general.length ? { issues: general } : {} };
}
var namesOf = (v) => PERMISSION_NAMES.filter((n) => (v & P[n]) !== 0n);
function collapse(names, held) {
  return names.filter((n) => !SUPER_PAIRS.some(([sup, reg]) => reg === n && (held & P[sup]) !== 0n));
}
var max = (a, b) => a > b ? a : b;
function assessPermissionsChange(input, text) {
  const approval2 = input.context === "approval";
  const vars = (c, more = {}) => ({ c, P: text.P, cur: text.cur, ...more });
  const warn = (id, c, more = {}, key = id) => ({ id, tone: WARNING[key].tone, text: fill(WARNING[key].text, vars(c, more)) });
  const blocks = [];
  const validity = [];
  const selfWarnings = [];
  const levelWarnings = [];
  const removal = [];
  const info = [];
  let level = 0;
  let double = false;
  let reduces = false;
  let lockRisk = false;
  let removesSelf = false;
  for (const i of input.issues ?? []) validity.push(warn(i.id, void 0, { length: i.length }));
  for (const d of input.controllers) {
    const c = text.names.who(d.address);
    const isAgentKey = !!input.agentKey && lower(input.agentKey) === lower(d.address);
    const before = d.before ?? { permissions: 0n, allowedCalls: [], allowedData: [], listed: false };
    const b = before.permissions;
    const a = d.after.permissions;
    const addedBits = a & ~b;
    const removedBits = b & ~a;
    const unknownBits = (addedBits & ~KNOWN_BITS) !== 0n;
    const warnings2 = [];
    let blockLevel = 0;
    for (const i of d.issues) validity.push(warn(i.id, c, { length: i.length }));
    const joined = (list2) => {
      const m = /* @__PURE__ */ new Map();
      for (const e of list2) m.set(entryKey(e), m.has(entryKey(e)) ? { ...e, callTypes: m.get(entryKey(e)).callTypes | e.callTypes } : e);
      return [...m.values()];
    };
    const afterCalls = d.after.allowedCalls === "invalid" ? [] : joined(d.after.allowedCalls);
    const beforeCalls = before.allowedCalls === "invalid" ? [] : joined(before.allowedCalls);
    const afterData = d.after.allowedData === "invalid" ? [] : d.after.allowedData;
    const beforeData = before.allowedData === "invalid" ? [] : before.allowedData;
    const maskAfter = activeMask(a);
    const maskBefore = activeMask(b);
    const beforeActive = new Map(beforeCalls.map((e) => [entryKey(e), e.callTypes & maskBefore]));
    const beforeKeys = new Set(beforeCalls.map(entryKey));
    const afterKeys = new Set(afterCalls.map(entryKey));
    const scopeAdded = [];
    const scopeRemoved = [];
    let scopeGranted = false;
    let scopeLost = false;
    for (const e of afterCalls) {
      const activeNow = e.callTypes & maskAfter;
      const newlyActive = activeNow & ~(beforeActive.get(entryKey(e)) ?? 0);
      const isNew = !beforeKeys.has(entryKey(e));
      if (!newlyActive && !isNew) continue;
      const phrase = describeAllowedEntry(e, text.names);
      const std = anyStandard(e) ? "smart" : standardName(e.standard) ?? e.standard;
      if (isFullWildcard(e)) {
        scopeAdded.push(`${phrase} (rejected: this entry won't work)`);
        info.push(warn("W10", c));
        continue;
      }
      if ((e.callTypes & CALLTYPE.DELEGATECALL) !== 0 && (a & P.DELEGATECALL) === 0n) info.push(warn("W10b", c));
      const wide = isWildcardAddress(e.address);
      if (newlyActive) {
        scopeGranted = true;
        if ((newlyActive & CALLTYPE.DELEGATECALL) !== 0) blockLevel = max(blockLevel, 3);
        if (wide && (newlyActive & (CALLTYPE.CALL | CALLTYPE.VALUE)) !== 0) {
          blockLevel = max(blockLevel, 2);
          const nft = /LSP8|ERC721/.test(std);
          if (approval2) levelWarnings.push([2, warn(nft ? "W8a" : "W8", c, { standard: std })]);
          scopeAdded.push(`${phrase} (wide)`);
        } else {
          if ((newlyActive & (CALLTYPE.CALL | CALLTYPE.VALUE)) !== 0) blockLevel = max(blockLevel, 1);
          scopeAdded.push(wide ? `${phrase} (wide)` : phrase);
        }
      } else {
        const dormantFor = TYPE_BIT.filter(([type]) => (e.callTypes & type) !== 0).map(([, , , name]) => name);
        scopeAdded.push(`${phrase} (not in use yet)`);
        if (wide && (e.callTypes & (CALLTYPE.CALL | CALLTYPE.VALUE)) !== 0) {
          blockLevel = max(blockLevel, 1);
          if (approval2) levelWarnings.push([1, warn("W8d", c, { standard: std, permission: dormantFor[0] ?? "Call" })]);
        } else info.push(warn("W11d", c, { permission: dormantFor[0] ?? "Call" }));
      }
    }
    for (const e of beforeCalls) {
      const was = e.callTypes & maskBefore;
      const now = afterKeys.has(entryKey(e)) ? afterCalls.find((x) => entryKey(x) === entryKey(e)).callTypes & maskAfter : 0;
      if (!afterKeys.has(entryKey(e)) || (was & ~now) !== 0) {
        scopeRemoved.push(describeAllowedEntry(e, text.names));
        if (was & ~now) scopeLost = true;
      }
    }
    if (d.writes.allowedCalls && afterCalls.length && (a & P.SUPER_CALL) !== 0n) info.push(warn("W11a", c));
    if (d.writes.allowedData && afterData.length && (a & P.SUPER_SETDATA) !== 0n) info.push(warn("W11b", c));
    const dataActiveAfter = (a & P.SETDATA) !== 0n && (a & P.SUPER_SETDATA) === 0n;
    const dataActiveBefore = (b & P.SETDATA) !== 0n && (b & P.SUPER_SETDATA) === 0n;
    const beforeDataSet = new Set(beforeData.map(lower));
    const afterDataSet = new Set(afterData.map(lower));
    for (const k of afterData) {
      const isNew = !beforeDataSet.has(lower(k));
      if (!isNew && !(dataActiveAfter && !dataActiveBefore)) continue;
      const info0 = describeDataKey(k);
      const notes = [info0.needsOwnPermission ? "no effect: these keys need their own permission" : "", info0.wide ? "wide" : "", !dataActiveAfter && (a & P.SUPER_SETDATA) === 0n ? "not in use yet" : "", L2(DATA_KEYS2.LSP3Profile).startsWith(L2(k)) && !info0.needsOwnPermission ? "can change the name and picture" : ""].filter(Boolean);
      scopeAdded.push(`change ${info0.label}${notes.length ? ` (${notes.join("; ")})` : ""}`);
      if (dataActiveAfter && !info0.needsOwnPermission) scopeGranted = true;
    }
    for (const k of beforeData) {
      if (afterDataSet.has(lower(k)) && (!dataActiveBefore || dataActiveAfter)) continue;
      scopeRemoved.push(`change ${describeDataKey(k).label}`);
      if (dataActiveBefore) scopeLost = true;
    }
    const added = collapse(namesOf(addedBits), a);
    const removed = namesOf(removedBits).filter((n) => !SUPER_PAIRS.some(([sup, reg]) => reg === n && (a & P[sup]) !== 0n && (b & P[sup]) !== 0n));
    const noEffectRemoved = namesOf(removedBits).filter((n) => SUPER_PAIRS.some(([sup, reg]) => reg === n && (a & P[sup]) !== 0n && (b & P[sup]) !== 0n));
    for (const n of noEffectRemoved) info.push(warn("W11c", c, { permission: fill(PERMISSION_COPY[SUPER_PAIRS.find(([, reg]) => reg === n)[0]].name, vars()) }));
    const activeCallEntries = (type) => afterCalls.some((e) => !isFullWildcard(e) && (e.callTypes & type) !== 0);
    for (const n of added) {
      let l = PERMISSION_COPY[n].level;
      const restricted = TYPE_BIT.find(([, bit]) => bit === n);
      if (restricted && restricted[2] && !activeCallEntries(restricted[0])) {
        l = 0;
        if (approval2 && !info.some((w) => w.id === "W9a")) info.push(warn("W9a", c));
      }
      if (n === "SETDATA" && !afterData.length) {
        l = 0;
        if (approval2) info.push(warn("W9b", c));
      }
      blockLevel = max(blockLevel, l);
    }
    if (unknownBits) blockLevel = 3;
    const hadAccess = b !== 0n;
    const blind = d.before === null;
    const blindWipe = blind && d.writes.permissions && a === 0n;
    const blindListCleared = blind && (d.writes.allowedCalls && !afterCalls.length || d.writes.allowedData && !afterData.length);
    let action;
    let edit;
    if (isAgentKey && (hadAccess || blindWipe) && a === 0n && d.writes.permissions) action = "remove-self";
    else if ((hadAccess || blindWipe) && a === 0n) action = "remove";
    else if (!hadAccess && (a !== 0n || d.writes.listChange === "added")) action = "add";
    else {
      action = "edit";
      const grants = addedBits !== 0n || scopeGranted || scopeAdded.length > 0 && !scopeRemoved.length;
      const revokes = removed.length > 0 || scopeLost || scopeRemoved.length > 0 && !scopeAdded.length;
      edit = grants && revokes ? "mixed" : grants ? "grant" : revokes ? "revoke" : scopeAdded.length || scopeRemoved.length || d.writes.listChange !== "none" ? "restrictions" : "noop";
      if (edit === "restrictions" && scopeAdded.length && scopeRemoved.length) edit = "mixed";
      if (blindListCleared && edit !== "mixed") edit = grants ? "mixed" : "revoke";
      else if (blind && edit === "noop") edit = "restrictions";
    }
    if (approval2) {
      const l3 = added.filter((n) => PERMISSION_COPY[n].level === 3);
      if (l3.length || unknownBits) {
        const reasons = [
          added.includes("CHANGEOWNER") ? "W1a" : "",
          added.includes("ADDCONTROLLER") ? "W1b" : "",
          added.includes("EDITPERMISSIONS") ? "W1c" : "",
          added.includes("SUPER_DELEGATECALL") || added.includes("DELEGATECALL") ? "W1e" : "",
          added.includes("ADDEXTENSIONS") ? "W1x" : "",
          added.includes("CHANGEEXTENSIONS") ? "W1y" : "",
          unknownBits ? "W1u" : ""
        ].filter(Boolean);
        levelWarnings.push([3, { ...warn("W1", c), text: [warn("W1", c).text, ...reasons.map((r) => warn(r, c).text)].join(" ") }]);
      }
      const sc = added.includes("SUPER_CALL");
      const stv = added.includes("SUPER_TRANSFERVALUE");
      if (sc || stv) {
        const w = warn(sc && stv ? "W2c" : sc ? "W2a" : "W2b", c);
        levelWarnings.push([2, afterCalls.length ? w : { ...w, text: `${w.text} ${warn("N1", c).text}` }]);
      }
      if (added.includes("SUPER_SETDATA")) levelWarnings.push([1, { ...warn("W3v3", c), text: `${warn("W3v3", c).text} ${warn("N2", c).text}` }]);
      if (added.includes("SIGN")) levelWarnings.push([1, warn("W33", c)]);
      if (added.includes("ADDUNIVERSALRECEIVERDELEGATE") || added.includes("CHANGEUNIVERSALRECEIVERDELEGATE")) levelWarnings.push([1, warn("W14", c)]);
      if (added.includes("REENTRANCY")) levelWarnings.push([1, warn("W7", c)]);
      if ((b & (P.CHANGEOWNER | REPAIR_PERMISSIONS)) !== 0n && action === "edit" && edit !== "noop" && edit !== "revoke") info.push(warn("W16", c));
      if (a !== 0n && !d.after.listed && (action === "add" || d.writes.listChange === "removed")) warnings2.push(warn("W13", c));
      if (action === "remove") {
        removal.push(warn("W18", c));
        if (d.after.listed) removal.push(warn("W18a", c));
        if (input.universalReceiver && lower(input.universalReceiver) === lower(d.address)) removal.push(warn("W24", c));
      } else if (action === "edit" && (edit === "revoke" || edit === "mixed")) {
        if (removed.length) removal.push(warn("W17", c));
        if (d.writes.allowedCalls && !afterCalls.length && (blind || beforeCalls.some((e) => (e.callTypes & maskBefore) !== 0))) removal.push(warn("W17a", c));
        if (d.writes.allowedData && !afterData.length && (blind || beforeData.length && dataActiveBefore)) removal.push(warn("W17b", c));
      }
      if (isAgentKey && action !== "remove-self") {
        if ((removedBits & P.ADDCONTROLLER) !== 0n) selfWarnings.push(warn("W19a", c));
        if ((removedBits & P.EDITPERMISSIONS) !== 0n) selfWarnings.push(warn("W19b", c));
      }
      if (action === "edit" && edit === "noop" && !d.issues.length && !blind) info.push(warn("W15", c));
      if (blind) info.push(warn("W26", c));
    }
    if (action === "remove-self") removesSelf = true;
    const reducing = action === "remove" || action === "remove-self" || edit === "revoke" || edit === "mixed" || d.writes.listChange === "removed" && a !== 0n;
    if (reducing) reduces = true;
    if (blind ? d.writes.permissions && (a & REPAIR_PERMISSIONS) === 0n : reducing) lockRisk = true;
    if (action === "add" || added.some((n) => PERMISSION_COPY[n].level === 3 || n.startsWith("SUPER_") && n !== "SUPER_STATICCALL") || unknownBits) double = true;
    level = max(level, blockLevel);
    blocks.push({ address: d.address, isAgentKey, action, edit, added, removed, final: namesOf(a), unknownBits, level: blockLevel, scopeAdded, scopeRemoved, warnings: warnings2 });
  }
  const moduleTexts = [];
  const moduleWarnings = [];
  for (const m of input.modules) {
    if (m.kind === "ownership") {
      const contract = text.names.who(m.contract);
      const newOwner = m.newOwner ? text.names.who(m.newOwner) : "the pending owner";
      let w;
      if (m.fn === "transferOwnership") w = m.onProfile ? warn(m.newOwnerIsKeyManager ? "OW2" : "OW1", void 0, { newOwner }) : warn("OW8", void 0, { contract, newOwner });
      else if (m.fn === "acceptOwnership") w = m.onProfile ? warn("OW9") : warn("OW7", void 0, { contract });
      else w = m.onProfile ? warn(m.renounceFinal === false ? "OW5" : "OW6") : { id: "OW6", tone: "danger", text: `This gives up ${text.P} profile's ownership of ${contract} for good. Nobody will be able to manage it again.` };
      moduleWarnings.push(w);
      moduleTexts.push({ kind: "ownership", text: w.text });
      if (m.fn !== "acceptOwnership" || m.onProfile) level = 3;
      else level = max(level, 1);
      double = true;
    } else if (m.kind === "extension") {
      const fn = KNOWN_EXTENSION_SELECTORS2[m.selector.toLowerCase()]?.replace(/ \(.*$/, "") ?? text.names.fn?.(m.selector)?.replace(/\(.*$/, "") ?? "an unknown function";
      if (m.issue) validity.push(warn(m.issue.id, void 0, { length: m.issue.length }));
      const w = m.after === null ? warn("E2", void 0, { function: fn }) : warn("E1", void 0, { function: fn, extension: text.names.who(m.after) });
      moduleWarnings.push(w);
      if (m.after !== null && isGatedExtensionSelector(m.selector)) moduleWarnings.unshift(warn("E3", void 0, { function: fn }));
      moduleTexts.push({ kind: "extension", text: `${m.after === null ? "Remove" : m.before ? "Replace" : "Add"} the extension for ${fn}${m.after ? `: ${text.names.who(m.after)}${m.forwardsValue ? ` (${text.cur} sent with these calls is forwarded to it)` : ""}` : ""}` });
      level = max(level, m.after === null ? 1 : 3);
      double = true;
    } else {
      if (m.issue) validity.push(warn(m.issue.id, void 0, { length: m.issue.length }));
      const w = m.after === null ? warn("U2") : warn("U1", void 0, { extension: text.names.who(m.after) });
      moduleWarnings.push(w);
      moduleTexts.push({ kind: "receiver", text: `${m.after === null ? "Remove" : "Change"} the asset receiver${m.typeId ? " for one kind of notification" : ""}${m.after ? `: ${text.names.who(m.after)}` : ""}` });
      level = max(level, m.after === null ? 1 : 3);
      double = true;
    }
  }
  const lockout = approval2 && lockRisk && input.adminCapableAfter.length === 0;
  const lock = [];
  if (lockout) {
    lock.push(warn(input.snapshot === "fresh" ? "W20" : "W20u"));
    if (removesSelf && input.snapshot === "fresh") lock.push(warn("W23"));
    if (input.contractAdminsAfter?.length) lock.push(warn("W20c", void 0, { list: input.contractAdminsAfter.map((x) => text.names.who(x)).join(", ") }));
  } else if (approval2 && reduces && input.snapshot === "fresh") {
    const n = input.adminCapableAfter.length;
    info.push(warn(removesSelf ? "W22" : "W20s", void 0, { count: `${n} ${n === 1 ? "controller" : "controllers"}` }));
  }
  if (removesSelf && approval2) selfWarnings.unshift(warn("W21"));
  if (reduces || lockRisk) double = true;
  const invalid = validity.length > 0;
  if (invalid) validity.unshift(warn("W25"));
  levelWarnings.sort((x, y) => y[0] - x[0]);
  const self = selfWarnings.map((w) => lockout && w.id.startsWith("W19") ? { ...w, tone: "danger" } : w);
  const several = blocks.length > 1 && approval2 ? [warn("W32", void 0, { count: blocks.length })] : [];
  const lockLate = lockout && input.snapshot !== "fresh" && !blocks.some((b) => b.action === "remove" || b.action === "remove-self");
  const all = [...validity, ...lockLate ? [] : lock, ...self, ...moduleWarnings, ...levelWarnings.map(([, w]) => w), ...lockLate ? lock : [], ...removal, ...several, ...info];
  const warnings = approval2 ? all : validity;
  if (approval2 && warnings.some((w) => w.tone === "danger") && !invalid) warnings.splice(warnings.findLastIndex((w) => w.tone === "danger") + 1, 0, warn("W5i"));
  const seen = /* @__PURE__ */ new Set();
  const unique = warnings.filter((w) => seen.has(w.text) ? false : (seen.add(w.text), true));
  const permissionWrite = blocks.length > 0 || (input.issues?.length ?? 0) > 0;
  let severity;
  if (invalid || lockout || level >= 2 || removesSelf) severity = "danger";
  else if (level === 1 || reduces) severity = "caution";
  else severity = permissionWrite || input.modules.length ? "notable" : "routine";
  const unreadable = (input.issues ?? []).some((i) => i.id === "W25f");
  return { level, severity, tag: unreadable && !blocks.length && !input.modules.length ? "Unreadable permission change" : tagOf(blocks, input.modules), blocks, modules: moduleTexts, warnings: unique, lockout, invalid, confirm: double || unreadable ? "double" : "single", permissionWrite, ...unreadable ? { unreadable } : {} };
}
function tagOf(blocks, modules) {
  const own = modules.find((m) => m.kind === "ownership");
  if (own && own.kind === "ownership") return own.fn === "transferOwnership" ? "Transfer ownership" : own.fn === "acceptOwnership" ? "Accept ownership" : "Renounce ownership";
  if (!blocks.length) {
    const m = modules[0];
    if (!m) return "No change";
    if (m.kind === "extension") return m.after === null ? "Remove extension" : m.before ? "Change extension" : "Add extension";
    return m.kind === "receiver" && m.after === null ? "Remove asset receiver" : "Change asset receiver";
  }
  const many = blocks.length > 1;
  const actions = new Set(blocks.map((b) => b.action));
  if (actions.has("remove-self")) return "Remove my own key";
  if (actions.size > 1) return "Update controllers";
  const [a] = [...actions];
  if (a === "remove") return many ? "Remove controllers" : "Remove controller";
  if (a === "add") return many ? "Add controllers" : "Add controller";
  const edits = new Set(blocks.map((b) => b.edit));
  if (edits.has("mixed") || edits.has("grant") && edits.has("revoke")) return "Change permissions";
  if (edits.has("revoke") && edits.size === 1) return "Remove permissions";
  return "Update permissions";
}
function permissionRows(names, text, finalValue) {
  return names.map((n) => {
    const c = PERMISSION_COPY[n];
    const pair = SUPER_PAIRS.find(([sup, reg]) => sup === n && finalValue !== void 0 && (finalValue & P[reg]) !== 0n);
    return `${fill(c.name, { ...text })}: ${fill(c.subtext, { ...text })}${pair ? ` Includes ${fill(PERMISSION_COPY[pair[1]].name, { ...text })}.` : ""}`;
  });
}
var ALL_REGULAR_NOTE = "All regular permissions: everything except re-entrancy and delegate calls.";

// src/explain/explain.ts
const { PERMISSIONS: PERMISSIONS2 } = $s32;

// src/explain/types.ts
var SEVERITY_ORDER = { routine: 0, notable: 1, caution: 2, danger: 3 };
var SEVERITY_EMOJI = { routine: "", notable: "ℹ️", caution: "⚠️", danger: "🛑" };

// src/explain/explain.ts
var ACTION_ABI = parseAbi2([
  // LSP7 / LSP8
  "function transfer(address from, address to, uint256 amount, bool force, bytes data)",
  "function transfer(address from, address to, bytes32 tokenId, bool force, bytes data)",
  "function transferBatch(address[] from, address[] to, uint256[] amount, bool[] force, bytes[] data)",
  "function transferBatch(address[] from, address[] to, bytes32[] tokenId, bool[] force, bytes[] data)",
  "function authorizeOperator(address operator, uint256 amount, bytes data)",
  "function authorizeOperator(address operator, bytes32 tokenId, bytes data)",
  "function increaseAllowance(address operator, uint256 addedAmount, bytes data)",
  "function revokeOperator(address operator, address tokenOwner, bool notify, bytes data)",
  "function revokeOperator(address operator, bytes32 tokenId, bool notify, bytes data)",
  "function decreaseAllowance(address operator, address tokenOwner, uint256 subtractedAmount, bytes data)",
  // ERC-20 / ERC-721 / ERC-1155
  "function transfer(address to, uint256 amount)",
  "function transferFrom(address from, address to, uint256 amount)",
  "function approve(address spender, uint256 amount)",
  "function increaseAllowance(address spender, uint256 addedValue)",
  "function decreaseAllowance(address spender, uint256 subtractedValue)",
  "function safeTransferFrom(address from, address to, uint256 tokenId)",
  "function safeTransferFrom(address from, address to, uint256 tokenId, bytes data)",
  "function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)",
  "function setApprovalForAll(address operator, bool approved)",
  // ERC-4337 EntryPoint: the profile's gas deposit
  "function withdrawTo(address withdrawAddress, uint256 withdrawAmount)",
  "function depositTo(address account) payable",
  // LSP26
  "function follow(address addr)",
  "function unfollow(address addr)",
  "function followBatch(address[] addresses)",
  "function unfollowBatch(address[] addresses)",
  // LSP23 (the agent's own profile)
  "function deployERC1167Proxies((bytes32 salt, uint256 fundingAmount, address implementationContract, bytes initializationCalldata) primaryContractDeploymentInit, (uint256 fundingAmount, address implementationContract, bytes initializationCalldata, bool addPrimaryContractAddress, bytes extraInitializationParams) secondaryContractDeploymentInit, address postDeploymentModule, bytes postDeploymentModuleCalldata)"
]);
var TOKEN_SELECTORS = new Set(
  ACTION_ABI.filter((f) => f.type === "function" && !/^(follow|unfollow|followBatch|unfollowBatch|deployERC1167Proxies|withdrawTo|depositTo)$/.test(f.name)).map((f) => toFunctionSelector2(f).toLowerCase())
);
var isTokenCall = (data) => TOKEN_SELECTORS.has(data.slice(0, 10).toLowerCase());
var t = (will, did) => ({ will, did });
var ORDINARY_ACTS = /* @__PURE__ */ new Set(["send", "revoke", "social", "data", "create-profile", "known-call", "read"]);
var ZERO2 = "0x0000000000000000000000000000000000000000";
var eq2 = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
var sel = (data) => data && data.length >= 10 ? data.slice(0, 10).toLowerCase() : "0x";
var NO_UNDO_SEND = "A transfer can't be taken back. Only the recipient can send it back.";
var KM_EXECUTE = parseAbi2(["function execute(bytes payload) payable returns (bytes)"]);
var KM_EXECUTE_SELECTOR = "0x09c5eabe";
var ACCEPT_OWNERSHIP = "0x79ba5097";
var MAX_SAME_DANGER = 5;
function readCall(c, input, depth, out, holder = "my profile") {
  const L3 = input.lookup;
  const fromKey = c.operation === void 0;
  const source = fromKey ? "my key's gas money" : "my profile";
  const target = who(c.to, L3);
  const valueNote = c.value > 0n ? ` and send ${nativeAmount(c.value, L3)} with it` : "";
  const push = (a) => out.acts.push(a);
  if (c.operation !== void 0 && (![0, 1, 2, 3].includes(c.operation) || c.operation === 3 && c.value > 0n)) {
    const unreadable = { kind: "unknown-call", severity: "danger", reversible: "no", reversibleNote: "Nobody can take back what this does with the account." };
    if (c.operation === 4) push({
      ...unreadable,
      title: `Run the code of ${target} with a DELEGATECALL`,
      line: t(`run the code of ${target} with a DELEGATECALL${valueNote}`, `ran the code of ${target} with a DELEGATECALL`),
      dangers: [{ id: "X14", tone: "danger", text: `This is a DELEGATECALL: it runs someone else's code with full control of ${holder}. That code can take everything in it and change who owns it, and no preview can show all it does.` }],
      reason: `it runs someone else's code with full control of ${holder}`
    });
    else push({
      ...unreadable,
      title: `Make a call of a kind I don't know to ${target}`,
      line: t(`make a call of a kind I don't know to ${target}${valueNote}`, `made a call of a kind I don't know to ${target}`),
      dangers: [{ id: "X15", tone: "danger", text: c.operation === 3 ? `This is marked as a read but carries ${nativeAmount(c.value, L3)}. A standard account refuses that, so I can't say what it does with ${holder}.` : `This asks ${holder} for a kind of call I don't know (not a call, a read or a new contract), so I can't say what it does.` }],
      reason: "it is a kind of call I can't read"
    });
    return;
  }
  if (c.operation === 1 || c.operation === 2) {
    push({ kind: "deploy", title: "Create a new contract", line: t(`create a new smart contract from my profile${valueNote}`, `created a new smart contract from my profile`), severity: "notable", dangers: [], reversible: "no", reversibleNote: "A contract that exists can't be removed again.", reason: "it creates a new contract from the profile", ...c.value > 0n ? { sends: { amount: c.value } } : {} });
    return;
  }
  if (c.operation === 3) {
    push({ kind: "read", title: `Read from ${target}`, line: t(`read from ${target} (nothing changes)`, `read from ${target} (nothing changed)`), severity: "routine", dangers: [], reversible: "yes", reversibleNote: "Reading changes nothing." });
    return;
  }
  const s2 = sel(c.data);
  if (s2 === "0x" && c.value === 0n) {
    push({ kind: "known-call", title: `Make an empty call to ${target}`, line: t(`make an empty call to ${target} (it sends nothing)`, `made an empty call to ${target} (it sent nothing)`), severity: "notable", dangers: [], reversible: "unknown", reversibleNote: "It depends on how the receiving contract reacts.", reason: "it calls a contract without saying what for" });
    return;
  }
  if (s2 === "0x") {
    const amount = nativeAmount(c.value, L3);
    const dangers = [];
    if (eq2(c.to, ZERO2)) dangers.push({ id: "X8", tone: "danger", text: `The recipient is the zero address: ${amount} would be destroyed, not sent to anyone.` });
    push({
      kind: "send",
      title: `Send ${amount} to ${target}`,
      line: t(`send ${amount} from ${source} to ${target}`, `sent ${amount} from ${source} to ${target}`),
      severity: dangers.length ? "danger" : "routine",
      dangers,
      reversible: "no",
      reversibleNote: NO_UNDO_SEND,
      ...dangers.length ? { reason: "the coins would be destroyed" } : {},
      change: { kind: "native", from: (fromKey ? L3.signer : L3.profile) ?? c.to, to: c.to, amount: c.value.toString(), text: `send ${amount} from ${source} to ${target}` },
      sends: { to: c.to, amount: c.value }
    });
    return;
  }
  const onProfile = eq2(c.to, L3.profile);
  const along = (at) => {
    const mine = fromKey || holder === "my profile";
    if (c.value === 0n || onProfile && mine && !fromKey) return;
    const amount = nativeAmount(c.value, L3);
    const text = `send ${amount} from ${mine ? source : holder} to ${target} along with the call`;
    const burned = eq2(c.to, ZERO2);
    out.acts.splice(at, 0, {
      kind: "known-call",
      title: `Send ${amount} to ${target}`,
      line: t(text, text.replace("send", "sent")),
      severity: burned ? "danger" : "notable",
      dangers: burned ? [{ id: "X8", tone: "danger", text: `The recipient is the zero address: ${amount} would be destroyed, not sent to anyone.` }] : [],
      reversible: "no",
      reversibleNote: NO_UNDO_SEND,
      reason: `it sends ${amount} to ${target} along with a call`,
      ...mine ? { change: { kind: "native", from: (fromKey ? L3.signer : L3.profile) ?? c.to, to: c.to, amount: c.value.toString(), text }, sends: { to: c.to, amount: c.value } } : {}
    });
  };
  if (!onProfile && L3.profile && depth < 3 && s2 === KM_EXECUTE_SELECTOR) {
    const owner = input.facts?.keyManagers?.some((k) => eq2(k, c.to)) === true;
    const pending = eq2(input.facts?.pendingKeyManager, c.to);
    let payload;
    if (owner || pending) try {
      payload = decodeFunctionData({ abi: KM_EXECUTE, data: c.data }).args[0];
    } catch {
    }
    if (payload !== void 0 && (owner || payload.toLowerCase() === ACCEPT_OWNERSHIP)) {
      const before = out.acts.length;
      readCall({ to: L3.profile, value: 0n, data: payload, operation: 0 }, input, depth + 1, out);
      if (c.value > 0n) {
        const amount = nativeAmount(c.value, L3);
        out.acts.splice(before, 0, {
          kind: "known-call",
          title: `Send ${amount} through the Key Manager`,
          line: t(`send ${amount} from ${source} along with a call through the Key Manager ${target}`, `sent ${amount} from ${source} along with a call through the Key Manager ${target}`),
          severity: "notable",
          dangers: [],
          reversible: "no",
          reversibleNote: NO_UNDO_SEND,
          reason: "it sends money along with a call through the Key Manager",
          sends: { to: c.to, amount: c.value }
        });
      }
      return;
    }
  }
  let up;
  try {
    up = decodeFunctionData({ abi: UP_ABI, data: c.data });
  } catch {
  }
  if (up) {
    const a = up.args ?? [];
    if (up.functionName === "setData" || up.functionName === "setDataBatch") {
      const keys = up.functionName === "setData" ? [a[0]] : a[0];
      const values = up.functionName === "setData" ? [a[1]] : a[1];
      const before = out.acts.length;
      keys.forEach((key, i) => {
        const value = values[i] ?? "0x";
        const routing = classifyDataKey3(key);
        if (onProfile && routing.admin) {
          out.writes.push({ key, value });
          return;
        }
        const info = describeDataKey(key);
        const where = onProfile ? "" : ` on ${target}`;
        const plain = onProfile && [DATA_KEYS3.LSP3Profile].some((k) => eq2(k, key));
        push({
          // a controller, permission, allowed-list, extension or receiver key of ANOTHER account (a vault, a second
          // profile): the same sentence, but a change of control there, so never part of an ordinary action
          kind: routing.admin ? "admin" : "data",
          title: `Change ${info.label}`,
          line: t(`${value === "0x" ? "clear" : "change"} ${info.label}${where}`, `${value === "0x" ? "cleared" : "changed"} ${info.label}${where}`),
          severity: plain ? "routine" : "notable",
          dangers: [],
          reversible: "yes",
          reversibleNote: "Data can be changed again later.",
          ...plain ? {} : { reason: onProfile ? "it changes data stored on the profile" : `it changes data stored on ${target}` },
          change: { kind: "data", contract: c.to, key, value, ...info.schemaName ? { keyName: info.schemaName } : {}, label: info.label, class: routing.class, text: `change ${info.label}${where}` }
        });
      });
      along(before);
      return;
    }
    if (up.functionName === "transferOwnership" || up.functionName === "acceptOwnership" || up.functionName === "renounceOwnership") {
      out.modules.push({ kind: "ownership", fn: up.functionName, contract: c.to, onProfile, ...up.functionName === "transferOwnership" ? { newOwner: getAddress4(a[0]), newOwnerIsKeyManager: input.facts?.newOwnerIsKeyManager } : {}, ...up.functionName === "renounceOwnership" && onProfile ? { renounceFinal: input.facts?.renounceFinal } : {} });
      along(out.acts.length);
      return;
    }
    if (up.functionName === "batchCalls" && depth < 3 && c.value === 0n) {
      for (const data of a[0]) readCall({ ...c, data }, input, depth + 1, out, holder);
      return;
    }
    if ((up.functionName === "execute" || up.functionName === "executeBatch") && depth < 3) {
      const inner = up.functionName === "execute" ? [{ operation: Number(a[0]), to: getAddress4(a[1]), value: BigInt(a[2]), data: a[3] }] : a[0].map((op, i) => ({ operation: Number(op), to: getAddress4(a[1][i]), value: BigInt(a[2][i]), data: a[3][i] }));
      const before = out.acts.length;
      for (const x of inner) readCall(x, input, depth + 1, out, onProfile ? void 0 : target);
      if (!onProfile) for (const act of out.acts.slice(before)) {
        act.line = t(`${act.line.will} (through ${target})`, `${act.line.did} (through ${target})`);
        if (act.severity === "routine") {
          act.severity = "notable";
          act.reason = `it acts through another account, ${target}`;
        }
      }
      along(before);
      return;
    }
    if (up.functionName === "execute" || up.functionName === "executeBatch" || up.functionName === "batchCalls") {
      push({
        kind: "unknown-call",
        title: `Make calls I can't open on ${target}`,
        line: t(`make calls on ${target} that are wrapped in a way I can't open${valueNote}`, `made calls on ${target} that were wrapped in a way I couldn't open`),
        severity: "danger",
        dangers: [{ id: "X16", tone: "danger", text: "These calls are wrapped in more layers than I open, so they could hide anything, also code that takes an account over." }],
        reversible: "unknown",
        reversibleNote: "I can't tell whether this can be undone.",
        reason: "its calls are wrapped in a way I can't open"
      });
      return;
    }
  }
  let d;
  try {
    d = decodeFunctionData({ abi: ACTION_ABI, data: c.data });
  } catch {
  }
  if (d) {
    const a = d.args ?? [];
    const token = c.to;
    const tk = tokenName(token, L3);
    const facts = L3.tokens[token.toLowerCase()];
    const nftByFacts = facts?.standard === "ERC721" || facts?.standard === "LSP8";
    const bytes32 = (x) => typeof x === "string" && /^0x[0-9a-fA-F]{64}$/.test(x);
    const id = (x) => bytes32(x) ? BigInt(x) < 1000000000n ? `#${BigInt(x)}` : `${x.slice(0, 10)}…` : `#${x}`;
    const sendAct = (from, to, what, change) => {
      const dangers = [];
      if (eq2(to, ZERO2)) dangers.push({ id: "X8", tone: "danger", text: `The recipient is the zero address: ${what} would be destroyed, not sent to anyone.` });
      if (eq2(to, token)) dangers.push({ id: "X9", tone: "danger", text: `The recipient is the token's own contract. Tokens sent there are usually lost for good.` });
      const mine = eq2(from, L3.profile) || eq2(from, L3.signer);
      if (!mine) dangers.push({ id: "X10", tone: "caution", text: `This moves ${what} that belongs to ${who(from, L3)}, not to my profile, using a right it gave earlier.` });
      const line = mine ? t(`send ${what} from my profile to ${who(to, L3)}`, `sent ${what} from my profile to ${who(to, L3)}`) : t(`move ${what} from ${who(from, L3)} to ${who(to, L3)}`, `moved ${what} from ${who(from, L3)} to ${who(to, L3)}`);
      const severity = dangers.some((x) => x.tone === "danger") ? "danger" : dangers.length ? "caution" : "routine";
      return { kind: "send", title: `Send ${what} to ${who(to, L3)}`, line, severity, dangers, reversible: "no", reversibleNote: NO_UNDO_SEND, ...dangers[0] ? { reason: "it is not a plain transfer from my own profile" } : {}, change };
    };
    const grantAct = (spender, amount, tokenId) => {
      const sp = who(spender, L3);
      if (amount !== void 0 && amount === 0n) return revokeAct(spender);
      const unlimited = amount !== void 0 && amount >= UNLIMITED;
      const what = tokenId !== void 0 ? `the NFT ${tokenId} of ${tk}` : unlimited ? `an unlimited amount of ${tk}` : `up to ${tokenAmount(token, amount, L3)}`;
      const danger = unlimited ? { id: "X3", tone: "danger", text: `${sp} could take everything: all ${tk} in my profile now and all that arrives later, whenever it wants, without asking again. It stays that way until the right is taken back.` } : { id: "X4", tone: "caution", text: `${sp} can take ${what} out of my profile whenever it wants, without asking again, until it is used up or taken back.` };
      return {
        kind: "approval",
        title: `Let ${sp} take ${what}`,
        line: t(`let ${sp} take ${what} out of my profile`, `let ${sp} take ${what} out of my profile`),
        severity: unlimited ? "danger" : "caution",
        dangers: [danger],
        reversible: "yes",
        reversibleNote: "The right can be taken back later; until then it stays.",
        reason: "it lets someone else take assets out of the profile later",
        change: { kind: "approval", token, standard: facts?.standard ?? "token", owner: L3.profile ?? token, spender: getAddress4(spender), ...tokenId !== void 0 ? { tokenId } : { amount: amount.toString() }, unlimited, revoked: false, text: `${sp} may take ${what} out of my profile` }
      };
    };
    const revokeAct = (spender) => ({
      kind: "revoke",
      title: `Take back ${who(spender, L3)}'s right over ${tk}`,
      line: t(`take back the right of ${who(spender, L3)} to move ${tk} out of my profile`, `took back the right of ${who(spender, L3)} to move ${tk} out of my profile`),
      severity: "routine",
      dangers: [],
      reversible: "yes",
      reversibleNote: "The right can be given again later."
    });
    const tokenChange = (from, to, amount, tokenId) => ({ kind: "token", token, standard: facts?.standard ?? "token", from: getAddress4(from), to: getAddress4(to), ...amount !== void 0 ? { amount: amount.toString() } : {}, ...tokenId !== void 0 ? { tokenId } : {}, text: "" });
    const act = (() => {
      switch (d.functionName) {
        case "transfer":
          if (a.length === 5) return bytes32(a[2]) ? sendAct(a[0], a[1], `the NFT ${id(a[2])} of ${tk}`, tokenChange(a[0], a[1], void 0, String(a[2]))) : sendAct(a[0], a[1], tokenAmount(token, a[2], L3), tokenChange(a[0], a[1], a[2]));
          return sendAct(L3.profile ?? token, a[0], tokenAmount(token, a[1], L3), tokenChange(L3.profile ?? token, a[0], a[1]));
        case "transferBatch": {
          const froms = a[0];
          const tos = a[1];
          const amounts = a[2];
          const n = Math.max(froms.length, tos.length, amounts.length);
          const nft = amounts.every(bytes32);
          const total = nft ? `${plural(tos.length, "NFT")} of ${tk}` : tokenAmount(token, amounts.reduce((x, y) => x + BigInt(y), 0n), L3);
          const each = Array.from({ length: n }, (_x, i) => {
            const one = amounts[i] === void 0 ? "an item" : nft ? `the NFT ${id(amounts[i])} of ${tk}` : tokenAmount(token, amounts[i], L3);
            return sendAct(froms[i] ?? ZERO2, tos[i] ?? ZERO2, one, tokenChange(froms[i] ?? ZERO2, tos[i] ?? ZERO2));
          });
          const first = each[0] ?? sendAct(ZERO2, ZERO2, total, tokenChange(ZERO2, ZERO2));
          const seenText = /* @__PURE__ */ new Set();
          const all = each.flatMap((x) => x.dangers).filter((x) => seenText.has(x.text) ? false : (seenText.add(x.text), true));
          const dangers = [];
          for (const idOf of ["X8", "X9", "X10"]) {
            const same = all.filter((x) => x.id === idOf);
            dangers.push(...same.slice(0, MAX_SAME_DANGER));
            if (same.length > MAX_SAME_DANGER) dangers.push({ id: idOf, tone: same[0].tone, text: `The same goes for ${plural(same.length - MAX_SAME_DANGER, "more item")} of this batch.` });
          }
          if (froms.length !== tos.length || tos.length !== amounts.length) dangers.push({ id: "X13", tone: "caution", text: "The lists of this batch do not have the same length, so I can't match every amount to its recipient." });
          const severity = dangers.some((x) => x.tone === "danger") ? "danger" : dangers.length ? "caution" : "routine";
          const uniqueTos = [...new Set(tos.map((x) => x.toLowerCase()))];
          const allMine = froms.every((f) => eq2(f, L3.profile) || eq2(f, L3.signer));
          const where = uniqueTos.length === 1 ? who(uniqueTos[0], L3) : plural(uniqueTos.length, "recipient");
          const { reason: _r, ...rest } = first;
          return {
            ...rest,
            severity,
            dangers,
            ...dangers[0] ? { reason: "it is not a plain transfer from my own profile" } : {},
            title: `Send ${total} to ${plural(uniqueTos.length, "recipient")}`,
            line: allMine ? t(`send ${total} from my profile to ${where}`, `sent ${total} from my profile to ${where}`) : t(`move ${total} to ${where}, some of it from other accounts`, `moved ${total} to ${where}, some of it from other accounts`)
          };
        }
        case "transferFrom":
        case "safeTransferFrom":
          if (a.length === 5) return sendAct(a[0], a[1], `${a[3]} ${a[3] === 1n ? "item" : "items"} of ${tk}`, tokenChange(a[0], a[1], a[3]));
          return nftByFacts || d.functionName === "safeTransferFrom" ? sendAct(a[0], a[1], `the NFT #${a[2]} of ${tk}`, tokenChange(a[0], a[1], void 0, String(a[2]))) : sendAct(a[0], a[1], tokenAmount(token, a[2], L3), tokenChange(a[0], a[1], a[2]));
        case "authorizeOperator":
          return bytes32(a[1]) ? grantAct(a[0], void 0, id(a[1])) : grantAct(a[0], a[1]);
        case "approve":
          return nftByFacts ? eq2(a[0], ZERO2) ? revokeAct(a[0]) : grantAct(a[0], void 0, `#${a[1]}`) : grantAct(a[0], a[1]);
        case "increaseAllowance": {
          const g = grantAct(a[0], a[1]);
          return a[1] >= UNLIMITED ? g : { ...g, line: t(`raise by ${tokenAmount(token, a[1], L3)} what ${who(a[0], L3)} may take out of my profile`, `raised by ${tokenAmount(token, a[1], L3)} what ${who(a[0], L3)} may take out of my profile`) };
        }
        case "revokeOperator":
        case "decreaseAllowance":
          return revokeAct(a[0]);
        case "setApprovalForAll":
          if (!a[1]) return revokeAct(a[0]);
          return {
            kind: "approval",
            title: `Let ${who(a[0], L3)} move every item of ${tk}`,
            line: t(`let ${who(a[0], L3)} move every item of ${tk} out of my profile`, `let ${who(a[0], L3)} move every item of ${tk} out of my profile`),
            severity: "danger",
            dangers: [{ id: "X3", tone: "danger", text: `${who(a[0], L3)} could take everything: every item of ${tk} in my profile now and every one that arrives later, whenever it wants. It stays that way until the right is taken back.` }],
            reversible: "yes",
            reversibleNote: "The right can be taken back later; until then it stays.",
            reason: "it lets someone else take assets out of the profile later",
            change: { kind: "approval", token, standard: facts?.standard ?? "ERC721", owner: L3.profile ?? token, spender: getAddress4(a[0]), unlimited: true, revoked: false, all: true, text: `${who(a[0], L3)} may move every item of ${tk} out of my profile` }
          };
        case "withdrawTo": {
          if (!eq2(c.to, LSP.ENTRYPOINT_V06)) return void 0;
          const amount = nativeAmount(a[1], L3);
          const away = !eq2(a[0], L3.profile);
          return {
            kind: "send",
            title: `Withdraw ${amount} from the gas deposit`,
            line: t(`withdraw ${amount} from my profile's gas deposit to ${who(a[0], L3)}`, `withdrew ${amount} from my profile's gas deposit to ${who(a[0], L3)}`),
            severity: away ? "caution" : "routine",
            dangers: away ? [{ id: "X11", tone: "caution", text: `The money leaves my profile's gas deposit to another address, ${who(a[0], L3)}, not back to my profile.` }] : [],
            reversible: "no",
            reversibleNote: away ? NO_UNDO_SEND : "It can be paid in again.",
            ...away ? { reason: "it sends the profile's gas deposit to another address" } : {}
          };
        }
        case "depositTo": {
          if (!eq2(c.to, LSP.ENTRYPOINT_V06)) return void 0;
          const amount = nativeAmount(c.value, L3);
          const away = !eq2(a[0], L3.profile);
          return {
            kind: "send",
            title: `Add ${amount} to a gas deposit`,
            line: t(`add ${amount} from ${source} to the gas deposit of ${who(a[0], L3)}`, `added ${amount} from ${source} to the gas deposit of ${who(a[0], L3)}`),
            severity: away ? "caution" : "routine",
            dangers: away ? [{ id: "X11", tone: "caution", text: `The money goes into the gas deposit of another account, ${who(a[0], L3)}, not my profile's. Only that account can take it out again.` }] : [],
            reversible: away ? "no" : "yes",
            reversibleNote: away ? "Only the account that owns that gas deposit can withdraw it; my profile can't get it back." : "My profile can withdraw its gas deposit again.",
            ...away ? { reason: "it pays into another account's gas deposit" } : {},
            // "the gas deposit of X" names the profile's money only when the profile pays: paid by my key, it covers
            // no coins a preview shows leaving the profile
            ...fromKey ? {} : { sends: { to: c.to, amount: c.value } }
          };
        }
        case "follow":
        case "unfollow":
          return { kind: "social", title: `${cap(d.functionName)} ${who(a[0], L3)}`, line: t(`${d.functionName} ${who(a[0], L3)}`, `${d.functionName}ed ${who(a[0], L3)}`), severity: "routine", dangers: [], reversible: "yes", reversibleNote: d.functionName === "follow" ? "A follow can be undone any time." : "You can follow again any time." };
        case "followBatch":
        case "unfollowBatch": {
          const verb = d.functionName === "followBatch" ? "follow" : "unfollow";
          return { kind: "social", title: `${cap(verb)} ${plural(a[0].length, "profile")}`, line: t(`${verb} ${plural(a[0].length, "profile")}`, `${verb}ed ${plural(a[0].length, "profile")}`), severity: "routine", dangers: [], reversible: "yes", reversibleNote: "Follows can be changed any time." };
        }
        case "deployERC1167Proxies":
          if (input.verb !== "account deploy" && !eq2(c.to, LSP.LSP23_FACTORY) && !eq2(c.to, LSP.LSP23_FACTORY_V2)) return void 0;
          return { kind: "create-profile", title: "Create my profile", line: t("create my Universal Profile and its Key Manager", "created my Universal Profile and its Key Manager"), severity: "routine", dangers: [], reversible: "no", reversibleNote: "A profile that exists stays; it costs nothing to leave it unused." };
        default:
          return void 0;
      }
    })();
    if (act) {
      if (c.value > 0n && d.functionName !== "depositTo") {
        act.line = t(`${act.line.will} and send ${nativeAmount(c.value, L3)} to ${target} with it`, `${act.line.did} and sent ${nativeAmount(c.value, L3)} to ${target} with it`);
        act.sends = { to: c.to, amount: c.value };
      }
      push(act);
      return;
    }
  }
  const name = input.functionName?.(s2)?.replace(/\(.*$/, "");
  if (name) {
    push({
      kind: "known-call",
      title: `Call ${name} on ${target}`,
      line: t(`call "${name}" on ${target}${valueNote}`, `called "${name}" on ${target}${c.value > 0n ? ` and sent ${nativeAmount(c.value, L3)} with it` : ""}`),
      severity: "notable",
      dangers: [],
      reversible: "unknown",
      reversibleNote: "I can't tell whether this can be undone; it depends on the contract.",
      reason: `I know the function's name (${name}) but can't say everything it does`
    });
    return;
  }
  push({
    kind: "unknown-call",
    title: `Call an unknown function on ${target}`,
    line: t(`call a function I can't read on ${target}${valueNote}`, `called a function I can't read on ${target}${c.value > 0n ? ` and sent ${nativeAmount(c.value, L3)} with it` : ""}`),
    severity: "caution",
    dangers: [{ id: "X1", tone: "caution", text: "A function I can't read can move assets or give rights away, so I can't promise what this does." }],
    reversible: "unknown",
    reversibleNote: "I can't tell whether this can be undone.",
    reason: "I can't read what this function does"
  });
}
var worst = (a, b) => SEVERITY_ORDER[a] >= SEVERITY_ORDER[b] ? a : b;
var TONE_RANK = { danger: 0, caution: 1, info: 2 };
function explainAction(input) {
  const L3 = input.lookup;
  const P2 = input.profileWord ?? "the";
  const done = input.done === true;
  const parts = { acts: [], writes: [], modules: [] };
  const calls = [...input.calls, ...input.payload && L3.profile ? [{ to: L3.profile, value: 0n, data: input.payload, operation: 0 }] : []];
  for (const c of calls) readCall(c, input, 0, parts);
  const sim = input.simulation;
  const previewed = sim?.report.method === "eth_simulateV1" || sim?.report.method === "receipt";
  const allChanges = sim && previewed && !sim.report.reverted ? stateChangesFromLogs(sim.logs, L3, done) : [];
  const MAX_CHANGES = 80;
  const noise = (c) => c.kind === "plumbing" || c.kind === "unknown";
  const listed = allChanges.filter((c) => c.kind !== "balance");
  const cut = listed.length > MAX_CHANGES ? listed.length - MAX_CHANGES : 0;
  const kept = cut ? new Set([...listed.filter((c) => !noise(c)), ...listed.filter(noise)].slice(0, MAX_CHANGES)) : void 0;
  const simChanges = kept ? [...listed.filter((c) => kept.has(c)), ...allChanges.filter((c) => c.kind === "balance")] : allChanges;
  const cutUnread = kept ? listed.filter((c) => !kept.has(c) && c.kind === "unknown").length : 0;
  const simWrites = allChanges.filter((c) => c.kind === "data" && eq2(c.contract, L3.profile) && classifyDataKey3(c.key).admin).map((c) => ({ key: c.key, value: c.value ?? "0x" }));
  for (const w of simWrites) {
    if (w.value.length !== 2 + 512) continue;
    const planned = parts.writes.findLast((p) => eq2(p.key, w.key));
    if (planned && planned.value.length > w.value.length && planned.value.toLowerCase().startsWith(w.value.toLowerCase())) w.value = planned.value;
  }
  const writes = simWrites.length ? simWrites : parts.writes;
  const undeclared = simWrites.length > 0 && parts.writes.length === 0;
  let assessment;
  if (writes.length || parts.modules.length) {
    const change = buildChange(input.snapshot ?? EMPTY_SNAPSHOT, writes, { agentKey: L3.signer, context: done ? "activity" : "approval", modules: parts.modules });
    assessment = assessPermissionsChange(change, { P: P2, cur: L3.nativeSymbol, names: { who: (a) => who(a, L3), fn: input.functionName } });
  }
  let severity = "routine";
  let ordinary = parts.acts.length > 0 && parts.acts.every((a) => ORDINARY_ACTS.has(a.kind)) && !assessment && !writes.length && !parts.modules.length;
  const dangers = [];
  const effects = [];
  const reasons = [];
  const line = (x) => done ? x.did : x.will;
  for (const a of parts.acts) {
    severity = worst(severity, a.severity);
    dangers.push(...a.dangers);
    if (a.reason) reasons.push(a.reason);
  }
  if (assessment) {
    severity = worst(severity, assessment.severity);
    for (const b of assessment.blocks) {
      const c = b.isAgentKey ? b.action === "edit" ? "my key" : "my own key" : `the controller ${who(b.address, L3)}`;
      const gone = b.action === "remove" || b.action === "remove-self";
      effects.push(b.action === "add" ? `${done ? "Added" : "Add"} ${c} to ${P2} profile` : gone ? `${done ? "Removed" : "Remove"} ${c} from ${P2} profile` : `${done ? "Changed" : "Change"} what ${c} may do on ${P2} profile`);
      const finalValue = b.final.reduce((m, n) => m | PERMISSIONS2[n], 0n);
      if (b.added.length) {
        effects.push(`  It gets: ${finalValue === 0x7f3f7fn && b.action === "add" ? ALL_REGULAR_NOTE : ""}`.trimEnd());
        for (const row of permissionRows(b.added, { P: P2, cur: L3.nativeSymbol }, finalValue)) effects.push(`    - ${row}`);
      }
      if (b.removed.length && gone && b.removed.length > 3) {
        effects.push(`  It loses all ${b.removed.length} of its permissions: ${b.removed.map((n) => permissionRows([n], { P: P2, cur: L3.nativeSymbol })[0].split(":")[0]).join(", ")}.`);
      } else if (b.removed.length) {
        effects.push("  It loses:");
        for (const row of permissionRows(b.removed, { P: P2, cur: L3.nativeSymbol })) effects.push(`    - ${row}`);
      }
      if (b.scopeAdded.length) {
        effects.push("  It may only (everything else stays blocked):");
        for (const s2 of b.scopeAdded) effects.push(`    - ${s2}`);
      }
      if (b.scopeRemoved.length) {
        effects.push("  It may no longer:");
        for (const s2 of b.scopeRemoved) effects.push(`    - ${s2}`);
      }
      dangers.push(...b.warnings);
    }
    for (const m of assessment.modules) if (!effects.includes(m.text)) effects.push(m.text);
    dangers.push(...assessment.warnings);
    reasons.push(assessment.lockout ? "it could lock everyone out of the profile" : assessment.invalid ? assessment.unreadable ? "I can't read this permission change" : "the profile's Key Manager would reject it" : parts.modules.some((m) => m.kind === "ownership") ? "it changes who owns the profile" : assessment.permissionWrite ? "it changes who may act for the profile and what they may do" : "it changes code that runs for the profile");
    if (undeclared && !done) {
      severity = "danger";
      dangers.unshift({ id: "X2", tone: "danger", text: `The call does not say so, but the simulation shows it changes who controls ${P2} profile. Treat it as a takeover attempt unless you started this yourself.` });
    }
  }
  const shown = simChanges.filter((c) => c.kind !== "plumbing" && !(c.kind === "data" && assessment && eq2(c.contract, L3.profile) && classifyDataKey3(c.key).admin));
  const visible = shown.filter((c) => c.kind !== "unknown" && c.kind !== "balance");
  if (visible.length) for (const c of shown) effects.push(cap(c.text));
  else {
    for (const a of parts.acts) effects.push(cap(line(a.line)));
    for (const c of shown) effects.push(cap(c.text));
  }
  if (cut) effects.push(`…and ${plural(cut, "more change")} that ${cut === 1 ? "is" : "are"} not listed here${!cutUnread ? "" : cut === 1 ? " (an event I can't read)" : ` (${cutUnread === cut ? "all" : cutUnread} of them events I can't read)`}. Everything was checked, also what is not listed.`);
  if (sim?.report.reverted && !done) {
    severity = worst(severity, "caution");
    dangers.unshift({ id: "X0", tone: "caution", text: `Right now it would fail (${stripUnsafe(sim.report.reverted, 260)}), and nothing would change.` });
    reasons.unshift("it would fail right now");
  }
  if (sim?.report.incomplete && !done) {
    severity = worst(severity, "caution");
    dangers.push({ id: "X12", tone: "caution", text: `${sim.report.incomplete} Something may be missing from this explanation.` });
    reasons.push("the preview was too large to read completely");
  }
  if (!done) {
    const planned = parts.acts.map((a) => a.change).filter((c) => !!c);
    const announced = (c) => planned.some((p) => p.kind === c.kind && (p.kind !== "approval" || c.kind === "approval" && eq2(p.spender, c.spender) && eq2(p.token, c.token)) && (p.kind !== "token" || c.kind === "token" && eq2(p.token, c.token)));
    const rights = [];
    const leaving = [];
    let ownershipChange = false;
    const named = parts.acts.flatMap((a) => a.sends ? [a.sends] : []);
    const created = allChanges.flatMap((c) => c.kind === "deploy" && eq2(c.by, L3.profile) ? [c.address] : []);
    for (const c of allChanges) {
      if (c.kind === "approval" && !c.revoked && eq2(c.owner, L3.profile) && !announced(c)) rights.push(c);
      if (c.kind === "token" && eq2(c.from, L3.profile) && !announced(c)) leaving.push(c);
      if (c.kind === "native" && eq2(c.from, L3.profile)) {
        const i = named.findIndex((n) => n.amount === BigInt(c.amount) && (n.to ? eq2(n.to, c.to) : created.some((a) => eq2(a, c.to))));
        if (i < 0) leaving.push(c);
        else named.splice(i, 1);
      }
      if (c.kind === "ownership" && eq2(c.contract, L3.profile) && !parts.modules.some((m) => m.kind === "ownership")) ownershipChange = true;
    }
    if (rights.length || leaving.length || ownershipChange || allChanges.some((c) => c.kind === "ownership" || c.kind === "data" && classifyDataKey3(c.key).admin)) ordinary = false;
    if (rights.length) {
      const unlimited = rights.filter((c) => c.kind === "approval" && c.unlimited);
      severity = worst(severity, unlimited.length ? "danger" : "caution");
      const ordered2 = [...unlimited, ...rights.filter((c) => !unlimited.includes(c))];
      for (const c of ordered2.slice(0, MAX_SAME_DANGER)) {
        const u = c.kind === "approval" && c.unlimited;
        dangers.push({ id: u ? "X3" : "X4", tone: u ? "danger" : "caution", text: `The simulation shows a right the call did not announce: ${c.text}.` });
      }
      if (ordered2.length > MAX_SAME_DANGER) dangers.push({ id: unlimited.length > MAX_SAME_DANGER ? "X3" : "X4", tone: unlimited.length > MAX_SAME_DANGER ? "danger" : "caution", text: `The simulation shows ${plural(ordered2.length - MAX_SAME_DANGER, "more right")} like these that the call did not announce.` });
      reasons.push("it lets someone else take assets out of the profile later");
    }
    if (leaving.length) {
      severity = worst(severity, "caution");
      for (const c of leaving.slice(0, MAX_SAME_DANGER)) dangers.push({ id: "X5", tone: "caution", text: `The simulation shows assets leaving my profile that the call does not name: ${c.text}.` });
      if (leaving.length > MAX_SAME_DANGER) dangers.push({ id: "X5", tone: "caution", text: `The simulation shows ${plural(leaving.length - MAX_SAME_DANGER, "more move")} like these out of my profile that the call does not name.` });
    }
    if (ownershipChange) {
      severity = "danger";
      dangers.unshift({ id: "X2", tone: "danger", text: `The call does not say so, but the simulation shows it changes who owns ${P2} profile.` });
    }
    const unread = allChanges.filter((c) => c.kind === "unknown").length;
    if (unread) dangers.push({ id: "X7", tone: "info", text: `${plural(unread, "event")} in the simulation ${unread === 1 ? "is" : "are"} of a kind I can't read, so I can't tell you everything this does.` });
    if (sim && !previewed && parts.acts.some((a) => a.kind === "unknown-call" || a.kind === "known-call")) {
      dangers.push({ id: "X6", tone: "caution", text: "The effects could not be previewed, so I can only tell you what the call says, not what it really does." });
      severity = worst(severity, "caution");
    }
  }
  const seen = /* @__PURE__ */ new Set();
  const ordered = dangers.filter((d) => seen.has(d.text) ? false : (seen.add(d.text), true)).map((d, i) => ({ d, i })).sort((x, y) => TONE_RANK[x.d.tone] - TONE_RANK[y.d.tone] || x.i - y.i).map((x) => x.d);
  if (ordered.some((d) => d.tone === "danger")) severity = "danger";
  const where = L3.chainName;
  const first = parts.acts[0];
  let headline;
  let core;
  if (assessment && (assessment.permissionWrite || parts.modules.length || writes.length)) {
    headline = assessment.tag;
    const b = assessment.blocks[0];
    const ownership = parts.modules.find((m) => m.kind === "ownership");
    if (ownership && ownership.kind === "ownership") {
      const c = eq2(ownership.contract, L3.profile) ? `${P2} profile` : who(ownership.contract, L3);
      core = ownership.fn === "transferOwnership" ? `${done ? "started" : "start"} moving ownership of ${c} to ${who(ownership.newOwner ?? ZERO2, L3)}` : ownership.fn === "acceptOwnership" ? `${done ? "accepted" : "accept"} ownership of ${c}` : `${done ? "took" : "take"} a step to remove the owner of ${c} for good`;
    } else if (b) {
      const c = b.isAgentKey ? "my own key" : who(b.address, L3);
      const many = assessment.blocks.length > 1 ? ` and ${plural(assessment.blocks.length - 1, "more controller")}` : "";
      const names = (n) => joinAnd(n.slice(0, 3).map((x) => x.split(":")[0])) + (n.length > 3 ? ` and ${n.length - 3} more` : "");
      const got = permissionRows(b.added, { P: P2, cur: L3.nativeSymbol });
      const lost = permissionRows(b.removed, { P: P2, cur: L3.nativeSymbol });
      if (b.action === "add") core = `${done ? "added" : "add"} ${c}${many} as a controller of ${P2} profile${got.length ? ` with ${got.length > 8 ? "full permissions" : names(got)}` : ""}`;
      else if (b.action === "remove" || b.action === "remove-self") core = `${done ? "removed" : "remove"} ${c}${many} from ${P2} profile's controllers`;
      else if (b.edit === "noop") core = `${done ? "re-wrote" : "re-write"} the permissions of ${c} without changing them`;
      else core = `${done ? "changed" : "change"} what ${c}${many} may do on ${P2} profile${got.length ? `: it gets ${names(got)}` : ""}${lost.length ? `${got.length ? ";" : ":"} it loses ${names(lost)}` : ""}${!got.length && !lost.length ? " (its allowed list)" : ""}`;
    } else if (!parts.modules.length && !assessment.modules.length) core = `${done ? "wrote" : "write"} a controller key I can't read on ${P2} profile`;
    else core = `${done ? "changed" : "change"} code that runs for ${P2} profile (${assessment.tag.toLowerCase()})`;
    if (parts.acts.length === 1) core += `, and also ${line(parts.acts[0].line)}`;
    else if (parts.acts.length) core += `, and ${plural(parts.acts.length, "more thing")}`;
  } else if (first) {
    headline = parts.acts.length > 1 ? `${first.title}, and ${plural(parts.acts.length - 1, "more step")}` : first.title;
    core = parts.acts.length <= 2 ? joinAnd(parts.acts.map((a) => line(a.line))) : `${line(first.line)}, and ${plural(parts.acts.length - 1, "more step")}`;
  } else {
    headline = cap(input.verb);
    core = done ? `ran "${input.verb}"` : `run "${input.verb}"`;
  }
  const routine = severity === "routine";
  const top = ordered.find((d) => d.tone !== "info");
  let sayShort;
  if (done) sayShort = routine ? `Done ✅ I ${core} on ${where}. Off it went!` : `Done: I ${core} on ${where}.`;
  else if (routine) sayShort = `I'll ${core} on ${where}. Off it goes!`;
  else sayShort = `${SEVERITY_EMOJI[severity]} I'd ${core} on ${where}.${top ? ` ${top.text}` : ""}`.trim();
  const reversible = (() => {
    if (assessment?.lockout) return { reversible: "no", reversibleNote: "If it locks the profile, nobody can undo it." };
    const own = parts.modules.find((m) => m.kind === "ownership");
    if (own && own.kind === "ownership") return own.fn === "renounceOwnership" ? { reversible: "no", reversibleNote: "Once the owner is removed for good, nothing can bring it back." } : { reversible: "partly", reversibleNote: "Until the new owner accepts, another transfer can replace it. After that only the new owner can give it back." };
    if (assessment?.permissionWrite || parts.modules.length) return { reversible: assessment.level >= 3 ? "partly" : "yes", reversibleNote: assessment.level >= 3 ? "It can be changed back, but a controller with full control could remove the others first." : "It can be changed back later by a controller with admin rights." };
    const order = { no: 0, unknown: 1, partly: 2, yes: 3 };
    const a = [...parts.acts].sort((x, y) => order[x.reversible] - order[y.reversible])[0];
    return a ? { reversible: a.reversible, reversibleNote: a.reversibleNote } : { reversible: "unknown", reversibleNote: "I can't tell whether this can be undone." };
  })();
  const report = sim?.report ?? { method: "none", exact: true, caveats: [] };
  const long = [sayShort];
  if (effects.length) long.push("", done ? "What happened:" : "What it does:", ...effects.map((e) => e.startsWith(" ") ? e : `- ${e}`));
  if (ordered.length && !done) long.push("", "What could go wrong:", ...ordered.map((d) => `- ${d.text}`));
  if (!done) long.push("", `Can it be undone? ${reversible.reversible === "yes" ? "Yes." : reversible.reversible === "partly" ? "Partly." : reversible.reversible === "no" ? "No." : "Unknown."} ${reversible.reversibleNote}`);
  if (!done && (report.note || report.caveats.length)) long.push("", ...[report.note, ...report.caveats].filter((x) => !!x));
  const confirmFirst = !done && !routine;
  return {
    severity,
    emoji: SEVERITY_EMOJI[severity],
    headline,
    what: core,
    effects,
    dangers: ordered,
    ...reversible,
    sayShort,
    sayLong: long.join("\n"),
    confirmFirst,
    ...confirmFirst ? { confirmReason: reasons[0] ?? top?.text ?? "it is more than a routine action" } : {},
    simulation: report,
    stateChanges: simChanges.length ? simChanges : parts.acts.map((a) => a.change).filter((c) => !!c && c.text !== ""),
    done,
    ...parts.acts.some((a) => a.kind === "unknown-call" || a.kind === "known-call") ? { unread: parts.acts.filter((a) => a.kind === "unknown-call" || a.kind === "known-call").length } : {},
    ...ordinary ? { ordinary: true } : {}
  };
}

// src/explain/say.ts
var coins = (wei, chainId, w) => `${approx(formatUnits(BigInt(wei), 18))} ${w.symbol(chainId)}`;
var tokenOf = (token, amount, w) => tokenAmount(token, amount, { tokens: w.tokens ?? {} });
function whyInWords(r, w) {
  const c = r.chainId ?? w.defaultChain ?? "*";
  switch (r.code) {
    case "native-per-day":
      if (!r.cap || r.cap === "0") return "you haven't given me a daily amount to spend on my own";
      return `that's above your daily limit of ${coins(r.cap, c, w)}${r.used && r.used !== "0" ? ` (${coins(r.used, c, w)} already used today)` : ""}`;
    case "native-per-tx":
      if (!r.cap || r.cap === "0") return "you haven't given me an amount I may send on my own";
      return `that's above the ${coins(r.cap, c, w)} I may send in one go`;
    case "token-no-budget":
      return "this token has no budget yet";
    case "token-per-tx":
      return r.token && r.cap ? `that's above what I may move of this token in one go (${tokenOf(r.token, r.cap, w)})` : "that's above what I may move of this token in one go";
    case "token-per-day":
      return r.token && r.cap ? `that's above this token's daily budget of ${tokenOf(r.token, r.cap, w)}${r.used && r.used !== "0" ? ` (${tokenOf(r.token, r.used, w)} already used today)` : ""}` : "that's above this token's daily budget";
    case "unlimited-grant":
      return "an unlimited allowance always needs your OK";
    case "actions-per-day":
      return r.cap === "0" ? "I'm set to ask you for every action" : `I've used today's ${r.cap ?? ""} actions`.replace("  ", " ");
    case "chain":
      return `${r.chainId !== void 0 ? w.chain(r.chainId) : "this network"} isn't a network I may act on alone`;
    case "target":
      return "this address isn't on my list of contracts I may use alone";
    case "function":
      return "this kind of call isn't on my list of things I may do alone";
    case "relay-unlimited":
      return "the signed call would stay valid without an end";
    case "relay-window":
      return `the signed call would stay valid for ${duration(Number(r.amount ?? 0))}, longer than my limit of ${duration(Number(r.cap ?? 0))}`;
    case "fee-ceiling":
      return `its fee could reach ${coins(r.amount ?? "0", c, w)}, above my usual ceiling of ${coins(r.cap ?? "0", c, w)}`;
    case "uncounted":
      return "it moves assets in a way I can't count against a budget";
    case "admin":
      return "changing who controls the profile, or what its controllers may do, always needs your OK";
    case "limits":
      return "any change to my limits needs your OK, also one that only lowers them";
    default:
      return "it is outside what I may do on my own";
  }
}
var UNSHOWN_SITE = "a website whose name I can't show safely";
var TYPED_DATA_REASON = ") can authorise actions off-chain: ";
function isolateNames(text) {
  const typed = text.lastIndexOf(TYPED_DATA_REASON);
  if (text.startsWith('"') && typed > 0) return `this structured data${text.slice(typed + 1)}`;
  const described = text.lastIndexOf('" typed data (hash 0x');
  if (text.startsWith('sign "') && described > 0) return `sign "${safeLabel(text.slice(6, described), 40) ?? "unknown"}${text.slice(described)}`;
  const site = (name) => {
    const end = /[;,.]*$/.exec(name)[0];
    return `${safeHost(name.slice(0, name.length - end.length)) ?? UNSHOWN_SITE}${end}`;
  };
  return text.replace(/^sign-in for (\S+)(?= which is not in policy\.signing\.siweDomains: )/, (_m, d) => `sign-in for ${site(d)}`).replace(/^the sign-in message's URI host \(([^]*)\) is not its domain (\S+)/, (_m, h, d) => `the sign-in message's URI host (${safeHost(h) ?? "one I can't show safely"}) is not its domain ${site(d)}`);
}
function plainReason(text, w) {
  if (/removes the LAST controller/.test(text)) return "this removes the last controller that can change permissions or ownership: nobody could change controllers again, so nobody could ever repair or recover the profile's access";
  return untrusted(isolateNames(String(text)), 400).replace(/\bon chain (\d+)\b/g, (_m, id) => `on ${w.chain(id)}`).replace(/\bchain (\d+)\b/g, (_m, id) => w.chain(id)).replace(/\s*\((?:drop it|use|run|pass)[^)]*\)/g, "").replace(/--([a-z][a-z0-9-]*)/g, (_m, f) => `the "${f.replace(/-/g, " ")}" option`).replace(/\(([0-9.]+) of x402MonthlyUSDC ([0-9.]+) USDC\)/g, "($1 USDC left of the $2 USDC monthly limit)").replace(/ x402MaxPerPaymentUSDC| x402MonthlyUSDC/g, "").replace(/policy\.json/g, "my limits").replace(/\[/g, "(").replace(/\]/g, ")");
}
var LEVEL_WORDS = {
  look: { name: "Look only", means: "I can look but never change or send anything", worstCase: "nothing can be moved or signed" },
  social: { name: "Social", means: "I can follow people and update the profile's name and pictures", worstCase: "an odd follow or a changed picture" },
  "ask-me": { name: "Ask me", means: "I ask you for every action", worstCase: "only what you ticked when you let me in" },
  budget: { name: "Budget", means: "I have my own profile and spend only what you give it", worstCase: "the money in my profile plus any allowance you gave it" },
  "own-account": { name: "Own account", means: "this profile is mine and I act on my own inside my daily limits", worstCase: "everything in this profile, and the profile itself" },
  custom: { name: "Custom", means: "my limits were set by hand", worstCase: "depends on the limits below and on what my key is allowed on the network" }
};
var perChainWords = (m, w, each) => Object.entries(m).filter(([, v]) => v !== "0").map(([k, v]) => k === "*" ? `${coins(v, w.defaultChain ?? "*", w)} ${each}${w.defaultChain === void 0 ? " on each network" : ""}` : `${coins(v, k, w)} ${each} on ${w.chain(k)}`);
var tokenBudgetWords = (key, b, w) => {
  const [chain, token] = key.split(":");
  const where = chain === "*" ? "" : ` on ${w.chain(chain)}`;
  if (token === "*") return b.perDay === "unlimited" ? `any amount of any token${where}, unlimited allowances included` : `up to ${b.perDay} units of each token a day${where}`;
  const name = safeLabel((w.tokens ?? {})[token.toLowerCase()]?.symbol, 12) ?? `the token ${shortAddress(token)}`;
  if (b.perDay === "unlimited") return `any amount of ${name}${where}, unlimited allowances included`;
  return `up to ${tokenOf(token, b.perDay, w)} a day${where}${b.perTx ? ` (${tokenOf(token, b.perTx, w)} in one go)` : ""}`;
};
function x402Words(p) {
  const set = (v) => !!v && !/^0*(\.0*)?$/.test(v);
  const per = set(p.x402MaxPerPaymentUSDC);
  const month = set(p.x402MonthlyUSDC);
  if (per && month) return { alone: true, half: false, text: `up to $${p.x402MaxPerPaymentUSDC} per item and $${p.x402MonthlyUSDC} a month` };
  if (month) return { alone: false, half: true, text: `$${p.x402MonthlyUSDC} a month is set, but the amount per item is 0` };
  if (per) return { alone: false, half: true, text: `$${p.x402MaxPerPaymentUSDC} per item is set, but the monthly amount is 0` };
  return { alone: false, half: false, text: "" };
}
function limitsInWords(p, w) {
  const out = [];
  if (p.maxTxPerDay === 0) return ["I ask you for every action"];
  out.push(`do up to ${plural(p.maxTxPerDay, "action")} a day${p.chains.includes("*") ? "" : ` on ${joinAnd(p.chains.map((c) => w.chain(c)))}`}`);
  const eff = (m, k) => m[k] ?? m["*"] ?? "0";
  const nets = [.../* @__PURE__ */ new Set([...Object.keys(p.maxValuePerDay), ...Object.keys(p.maxValuePerTx)])];
  const usable = nets.filter((k) => eff(p.maxValuePerDay, k) !== "0" && eff(p.maxValuePerTx, k) !== "0");
  const half = nets.filter((k) => eff(p.maxValuePerDay, k) !== "0" !== (eff(p.maxValuePerTx, k) !== "0"));
  const only = (m) => Object.fromEntries(usable.map((k) => [k, eff(m, k)]));
  const missing = half.some((k) => eff(p.maxValuePerTx, k) === "0") ? "a daily amount is set, but the amount for one transaction is 0" : "an amount for one transaction is set, but the daily amount is 0";
  if (usable.length) {
    out.push(`spend up to ${joinAnd(perChainWords(only(p.maxValuePerDay), w, "a day"))}`);
    out.push(`send at most ${joinAnd(perChainWords(only(p.maxValuePerTx), w, "in one go"))}`);
    if (half.length) out.push(`spend no coins ${half.includes("*") ? "on the other networks" : `on ${joinAnd(half.map((k) => w.chain(k)))}`} without asking you (${missing})`);
  } else out.push(`spend no coins without asking you${half.length ? ` (${missing})` : ""}`);
  const budgets = Object.entries(p.tokenBudgets);
  if (budgets.length) for (const [k, b] of budgets) out.push(`move ${tokenBudgetWords(k, b, w)}`);
  else out.push("move no tokens without asking you");
  if (!p.targets.includes("*")) out.push(`use only ${plural(p.targets.length, "listed contract")}`);
  if (!p.selectors.includes("*")) out.push(`make only ${plural(p.selectors.length, "listed kind", "listed kinds")} of call`);
  if (p.signing.siweDomains.length) out.push(p.signing.siweDomains.includes("*") ? "sign in to any website" : `sign in to ${joinAnd(p.signing.siweDomains.slice(0, 4))}${p.signing.siweDomains.length > 4 ? " and more" : ""}`);
  const pay = x402Words(p);
  if (pay.alone) out.push(`pay for web content: ${pay.text} in USDC`);
  else if (pay.half) out.push(`pay for no web content without asking you (${pay.text})`);
  if (p.allowAdmin) out.push("change controllers and permissions without asking you");
  return out;
}
function limitChangesInWords(before, after, w) {
  const out = [];
  const was = (s2) => ` (was ${s2})`;
  if (before.maxTxPerDay !== after.maxTxPerDay) out.push(`at most ${plural(after.maxTxPerDay, "action")} a day${was(String(before.maxTxPerDay))}`);
  const amounts = (label, b, a) => {
    for (const k of /* @__PURE__ */ new Set([...Object.keys(b), ...Object.keys(a)])) {
      const x = b[k] ?? b["*"] ?? "0";
      const y = a[k] ?? a["*"] ?? "0";
      if (x !== y) out.push(`${label(y, k)}${was(coins(x, k === "*" ? w.defaultChain ?? "*" : k, w))}`);
    }
  };
  const where = (k) => k === "*" ? w.defaultChain === void 0 ? " on each network" : "" : ` on ${w.chain(k)}`;
  amounts((v, k) => `spend up to ${coins(v, k === "*" ? w.defaultChain ?? "*" : k, w)} a day${where(k)}`, before.maxValuePerDay, after.maxValuePerDay);
  amounts((v, k) => `send at most ${coins(v, k === "*" ? w.defaultChain ?? "*" : k, w)} in one go${where(k)}`, before.maxValuePerTx, after.maxValuePerTx);
  for (const k of /* @__PURE__ */ new Set([...Object.keys(before.tokenBudgets), ...Object.keys(after.tokenBudgets)])) {
    const x = before.tokenBudgets[k];
    const y = after.tokenBudgets[k];
    if (JSON.stringify(x) === JSON.stringify(y)) continue;
    out.push(y ? `move ${tokenBudgetWords(k, y, w)}${x ? was(tokenBudgetWords(k, x, w)) : " (new)"}` : `no budget any more for ${tokenBudgetWords(k, x, w).replace(/^up to |^any amount of /, "")}`);
  }
  const x402 = (p) => {
    const y = x402Words(p);
    return y.alone ? y.text : y.half ? `nothing yet (${y.text})` : "nothing";
  };
  if (x402(before) !== x402(after)) out.push(`pay for web content on my own: ${x402(after)} in USDC on Base${was(x402(before))}`);
  const list2 = (xs, name) => xs.includes("*") ? "any" : xs.length ? joinAnd(xs.slice(0, 4).map(name)) + (xs.length > 4 ? " and more" : "") : "none";
  if (JSON.stringify(before.chains) !== JSON.stringify(after.chains)) out.push(`networks I may act on alone: ${list2(after.chains, (c) => w.chain(c))}${was(list2(before.chains, (c) => w.chain(c)))}`);
  if (JSON.stringify(before.targets) !== JSON.stringify(after.targets)) out.push(`contracts I may use alone: ${list2(after.targets, (t2) => shortAddress(String(t2)))}${was(list2(before.targets, (t2) => shortAddress(String(t2))))}`);
  if (JSON.stringify(before.selectors) !== JSON.stringify(after.selectors)) out.push(`kinds of call I may make alone: ${after.selectors.includes("*") ? "any" : plural(after.selectors.length, "listed kind")}${was(before.selectors.includes("*") ? "any" : String(before.selectors.length))}`);
  if (JSON.stringify(before.signing) !== JSON.stringify(after.signing)) out.push(`websites I may sign in to alone: ${list2(after.signing.siweDomains, String)}${was(list2(before.signing.siweDomains, String))}`);
  if (before.maxRelayValiditySeconds !== after.maxRelayValiditySeconds) out.push(`signed calls may stay valid for up to ${duration(after.maxRelayValiditySeconds)}${was(duration(before.maxRelayValiditySeconds))}`);
  if (before.allowAdmin !== after.allowAdmin) out.push(after.allowAdmin ? "change controllers and permissions without asking you (was: always ask)" : "always ask before changing controllers and permissions (was: on my own)");
  if (JSON.stringify(before.budget) !== JSON.stringify(after.budget)) out.push(after.budget ? `my allowances come from ${shortAddress(after.budget.sourceProfile)}` : "no allowance source any more");
  return out;
}
function levelSentence(level, policy, w) {
  const l = LEVEL_WORDS[level];
  const alone = policy.maxTxPerDay === 0 ? "" : ` On my own I may ${joinAnd(limitsInWords(policy, w))}.`;
  return `switch to ${l.name}: ${l.means}.${alone} Worst case if I make a mistake: ${l.worstCase}`;
}
function autonomySay(policy, today, w, role = "unknown", onChain, unchosen = false) {
  const l = LEVEL_WORDS[policy.level];
  const spent = Object.entries(today.nativeSpent).filter(([, v]) => v !== "0").map(([k, v]) => `${coins(v, k, w)} on ${w.chain(k)}`);
  const yours = `this profile is yours, not mine: on it I can only do what you allowed when you let me in${onChain?.length ? ` (${joinAnd(onChain)})` : ""}`;
  const head = unchosen ? role === "joined" ? `You haven't picked a level for me yet, and ${yours}.` : "No level is set for me yet: that happens once my profile exists or you pick one." : role === "joined" ? `Right now I'm on ${l.name}, and ${yours}.` : `Right now I'm on ${l.name}: ${l.means}.`;
  const alone = policy.maxTxPerDay === 0 ? "I ask you for every action." : `${unchosen ? "Until then, on" : "On"} my own I may ${joinAnd(limitsInWords(policy, w))}.`;
  const left = policy.maxTxPerDay === 0 ? "" : ` Today: ${plural(today.actionsLeft, "action")} left${spent.length ? `, ${joinAnd(spent)} spent` : ""}.`;
  const worst2 = role === "joined" ? "what you allowed me on your profile" : unchosen ? "what my profile holds and what its key is allowed to do" : l.worstCase;
  return `${head} ${alone}${left} For anything above that I'll ask you for a code. Worst case if I make a mistake: ${worst2}.`;
}
var KEY_STORE_WORDS = {
  "macos-keychain": "this Mac's keychain",
  "linux-secret-service": "this computer's desktop keyring",
  "linux-systemd-creds": "this computer's protected credential store",
  "windows-dpapi": "this Windows account's protected store",
  "protected-file": "a plain file on this computer",
  "vm-protected-file": "a plain file inside this cloud computer",
  env: "a variable set by this computer's operator",
  memory: "memory only (a test key)"
};
var keyStoreWords = (id) => KEY_STORE_WORDS[String(id)] ?? `the "${untrusted(String(id), 40)}" key store`;
var host = (v) => {
  const s2 = String(v ?? "");
  let h = s2;
  try {
    h = new URL(/^[a-z]+:\/\//i.test(s2) ? s2 : `https://${s2}`).host || s2;
  } catch {
  }
  return safeHost(h) ?? "an address I can't show safely";
};
var s = (v) => typeof v === "string" && v.trim() ? v.trim() : void 0;
var list = (v) => Array.isArray(v) ? v : [];
function whatInWords(req, w) {
  const a = req.verbArgs ?? {};
  const b = req.body ?? {};
  const m = req.summary ?? {};
  const chain = req.chainId !== void 0 ? w.chain(req.chainId) : void 0;
  switch (req.verb.replace(/ \([^)]*\)$/, "")) {
    case "config set": {
      const key = s(m.key) ?? s(a.key);
      const value = s(m.value) ?? s(a.value) ?? "";
      const replaces = s(m.replaces);
      if (key === "default-profile") return { what: `make ${shortAddress(value)} the profile I act for by default${replaces ? ` (instead of ${shortAddress(replaces)})` : ""}`, note: "From then on, everything I do without naming a profile happens with this one." };
      if (key === "alias") {
        const [name, addr2] = value.split("=");
        const label = safeLabel(name, 32);
        return { what: `remember ${shortAddress(addr2 ?? "")} ${label ? `under the name "${label}"` : "under a name I can't show safely"}${replaces ? ` (it replaces ${shortAddress(replaces.split("=")[1] ?? "")})` : ""}`, note: "When you use that name, I'll act on that address." };
      }
      if (key === "ipfs-provider") return { what: value === "(removed)" ? "go back to the standard service for uploading profile pictures and info" : `upload profile pictures and info through ${safeLabel(value, 24) ?? "another service"}` };
      if (key === "ipfs-gateway") return { what: value === "(removed)" ? "go back to the standard address for reading profile pictures and info" : `read profile pictures and info through ${host(value)}`, note: "It serves what I show you about profiles, so only use one you trust." };
      if (key === "kubo-url") return { what: value === "(removed)" ? "stop using my own upload server" : `upload profile pictures and info to the server at ${host(value)}` };
      return void 0;
    }
    case "relayer add": {
      const chains = list(m.chains).length ? list(m.chains) : list(b.chainIds);
      return { what: `use the relayer at ${host(m.host ?? b.baseUrl)} for ${joinAnd(chains.map((c) => w.chain(c))) || "my relayed actions"}`, note: `It will see what I do there and pay the gas; it can't change anything I sign.${m.warning ? " It is not one of the relayers the skill knows, so only use it if you trust it." : ""}` };
    }
    case "relayer remove":
      return { what: `stop using the relayer "${safeLabel(s(a.name) ?? s(m.relayer), 40) ?? "you named"}"` };
    case "chains rpc set": {
      const hosts = list(m.hosts).map(host);
      return hosts.length ? { what: `use ${joinAnd(hosts)} to talk to ${chain ?? "this network"}`, note: "It answers every balance and permission question I ask, so only use a provider you trust." } : { what: `go back to the standard connection for ${chain ?? "this network"}` };
    }
    case "bundler set":
      return s(m.bundler) ? { what: `send my gasless operations on ${chain ?? "this network"} through ${host(m.bundler)}`, note: "It sees every gasless operation it carries and can delay or drop it." } : { what: `stop using a bundler on ${chain ?? "this network"}` };
    case "profile join": {
      const profile = s(m.profile) ?? "";
      const effect = s(m.effect) ?? "";
      const parts = [/default profile/.test(effect) ? `make ${shortAddress(profile)} the profile I act for by default` : "", /alias (\S+)/.test(effect) ? `remember it under ${safeLabel(/alias (\S+)/.exec(effect)[1], 32) ? `the name "${safeLabel(/alias (\S+)/.exec(effect)[1], 32)}"` : "a name I can't show safely"}` : ""].filter(Boolean);
      return parts.length ? { what: joinAnd(parts) } : void 0;
    }
    case "profile link": {
      if (s(b.unlink)) return { what: `stop treating ${shortAddress(String(b.unlink))} as your profile on ${chain ?? "this network"}` };
      if (s(b.link)) return { what: `treat ${shortAddress(String(b.link))} as your profile on ${chain ?? "this network"}`, note: "On that network I will act with that address instead of the usual one." };
      return void 0;
    }
    case "init":
    case "start":
      return { what: `create my signing key in ${keyStoreWords(b.backend ?? m.keyStore)}`, ...s(m.protection) ? { note: s(m.protection) } : {} };
    case "key new-candidate":
      return { what: "create a spare signing key for me", note: "It does nothing until you approve switching to it." };
    case "key activate": {
      const to = shortAddress(String(b.to ?? m.to ?? ""));
      return { what: b.toDefault ? `use my usual signing key again on ${chain ?? "this network"}` : `switch my signing key to ${to}${chain ? ` on ${chain} only` : ""}`, note: "Only the key I sign with changes. Nothing changes on the network, so the new key must already be allowed on the profile." };
    }
    case "key rebind":
      return { what: "tie my signing key to this setup folder", note: "It will no longer load from the folder it was made in. The key itself stays the same." };
    case "backup export": {
      const profiles = list(m.profiles).length;
      const keys = Number(m.keyCount ?? list(m.keyAddresses).length);
      return { what: `write a backup of my account (${plural(profiles, "profile")}, ${plural(keys, "key")}) to ${fileWords(m.destination)}` };
    }
    case "key backup":
      return { what: `write a password-locked copy of my signing key ${shortAddress(String(m.controller ?? b.key ?? ""))} to ${fileWords(m.path ?? b.file)}` };
    case "backup import": {
      const keys = list(b.keys).length;
      const profiles = list(b.profiles).length;
      return { what: `restore ${plural(profiles, "profile")} and ${plural(keys, "key")} from the backup file${b.keyStore ? ` into ${keyStoreWords(b.keyStore)}` : ""}`, note: `Keys are only added; none is replaced or deleted.${b.offline ? " The check on the networks is skipped, so it is not confirmed that these keys control the profiles." : ""}` };
    }
    case "nonce channel create":
      return { what: "set up a new numbering channel for my relayed actions", note: "It changes nothing on the network." };
    case "account manifest export":
      return { what: `write my profile's public deployment record to ${fileWords(b.file)}`, note: "It holds no key." };
    default:
      return void 0;
  }
}
function fileWords(v) {
  const p = untrusted(String(v ?? ""), 200).replace(/\\/g, "/");
  if (!p || /default name/.test(p)) return "my backups folder";
  const parts = p.split("/").filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : p;
}
function approvalWhat(i) {
  const { req, words } = i;
  const chain = req.chainId !== void 0 ? words.chain(req.chainId) : void 0;
  const own = whatInWords(req, words);
  let what;
  let note;
  const verbSays = s(req.describe) ?? s(req.summary?.effect);
  if (own) ({ what, note } = own);
  else if (i.explain?.what && !(i.explain.unread && verbSays)) what = `${i.explain.what}${chain ? ` on ${chain}` : ""}`;
  else if (verbSays) {
    const text = plainReason(verbSays, words).replace(/ \(hash 0x[0-9a-fA-F]+\)/, "");
    what = `${text}${chain && !text.includes(chain) ? ` on ${chain}` : ""}`;
  } else {
    const m = req.summary ?? {};
    const effect = s(m.action) ?? s(m.description);
    what = effect ? `${plainReason(effect, words)}${chain && !effect.includes(chain) ? ` on ${chain}` : ""}` : `do this${chain ? ` on ${chain}` : ""}`;
  }
  if (req.relayValidity !== void 0 && req.relayValidity !== "unlimited") what += `, as a signed call that stays valid for ${duration(Number(req.relayValidity))}`;
  if (req.relayValidity === "unlimited") what += ", as a signed call that never runs out";
  if (req.feeCeiling !== void 0 && req.chainId !== void 0) what += `, with a fee of at most ${coins(req.feeCeiling, req.chainId, words)} from the profile's gas deposit`;
  const bundler = req.summary?.bundlerOverride?.bundler;
  if (typeof bundler === "string") what += `, through the bundler ${host(bundler)} for this one time`;
  return { what, ...note ? { note } : {} };
}
function popupTitle(i, name) {
  const who2 = safeLabel(name, 40) ?? "Your AI";
  const what = approvalWhat(i).what.replace(/\bmy\b/g, "its").replace(/\bI\b/g, "it").replace(/\bme\b/g, "it");
  const title = `${who2} wants to ${what}`;
  return title.length > 160 ? `${title.slice(0, 159)}…` : title;
}
function approvalSay(i) {
  const { req, kind, words } = i;
  const { what, note } = approvalWhat(i);
  const head = kind === "action" || !i.kindSentence ? "" : `${i.kindSentence} `;
  const reasons = [i.why, req.needsHuman ? plainReason(req.needsHuman, words) : void 0, req.outside ? plainReason(req.outside, words) : void 0].filter((x) => !!x);
  const why = reasons.length ? ` I'm asking because ${reasons.join("; ")}.` : "";
  const dangers = (i.explain?.dangers ?? []).filter((d) => d.tone !== "info").slice(0, 2).map((d) => d.text);
  const danger = dangers.length ? ` ${dangers.join(" ")}` : "";
  const pw = i.password ? ` The backup password will be ${i.password} (write it down now; I will not repeat it with the file).${i.passwordReplaces ? " It replaces the password I showed you before for this backup: cross that one out and use this one." : ""}` : "";
  const end = i.reply ? `If that's OK, reply \`${i.reply}\` (it works once, only for this, for 5 minutes).` : "Allow this once?";
  return `${head}I'd like to ${what}.${note ? ` ${note}` : ""}${why}${danger}${pw} ${end}`;
}
function failureSay(code, details, w) {
  const reason = s(details?.reason);
  switch (code) {
    case "KEY_BOUND_ELSEWHERE":
      return "My key belongs to a different setup folder on this computer, so I won't use it from here. If you moved me on purpose, I can switch it over with your OK (a KEYSTORE code).";
    case "SIGNER_LOCKED":
      return "I can't open my key right now: the computer's key store is locked or not reachable. Logging in to the computer once usually fixes it; I'll try again then.";
    case "NO_SIGNER":
      return "I don't have a signing key here yet, so I can't do this. Setting me up creates one.";
    case "NOT_DEPLOYED": {
      const chain = details?.chainId !== void 0 ? w.chain(details.chainId) : "that network";
      return `My profile isn't on ${chain} yet. I can add it there for a small gas fee.`;
    }
    case "APPROVAL_CODE_INVALID":
      if (reason === "expired") return "That code ran out. I'll get a new one.";
      if (reason === "used") return "That code was already used; each one works once. I'll get a new one if this still needs doing.";
      if (reason === "replaced-by-newer") return "That was an older code; a newer one replaced it. Please use the newest one.";
      if (reason === "cleared-after-wrong-attempts") return "Too many wrong codes, so I cleared them for safety. I'll get a new one.";
      if (reason === "wrong-kind") return "That code needs its word in front (for example LIMIT K7M-4QX). Please send it exactly as shown.";
      return "That code didn't match. I'll get a fresh one.";
    case "APPROVAL_CODE_REQUIRED":
      return "For this I need the short code from my last message, not a yes. It protects against my own mistakes.";
    case "POLICY_DENIED":
      if (reason === "X402_SUSPENDED") return "I've stopped paying for web content: something I paid for contained my own key, so the key may have leaked. It needs replacing before I pay again.";
      return void 0;
    case "RPC_UNAVAILABLE":
    case "NETWORK_ERROR":
      return "I can't reach the network right now. Nothing was sent; I'll try again in a moment.";
    case "RELAYER_ERROR":
      return "The service that pays my gas didn't take this. Nothing is confirmed yet; I'm checking before I try anything again.";
    case "SIMULATION_REVERTED":
      return "I checked this first and it would fail, so I didn't send anything.";
    case "TX_FAILED":
      return details?.hash ? "The transaction was sent but I have no confirmation yet. I won't send it twice; I'll check on it." : "It didn't go through. Nothing was changed.";
    default:
      return void 0;
  }
}

// src/explain/signature.ts
function parseSiwe(message) {
  const lines = message.split(/\r?\n/);
  const head = /^(?:[a-z][a-z0-9+.-]*:\/\/)?([^\s/]+) wants you to sign in with your Ethereum account:$/.exec(lines[0] ?? "");
  if (!head || !/^0x[0-9a-fA-F]{40}$/.test(lines[1] ?? "")) return void 0;
  const field = (name) => lines.find((l) => l.startsWith(`${name}: `))?.slice(name.length + 2).trim();
  const firstField = lines.findIndex((l, i) => i > 1 && /^(URI|Version|Chain ID|Nonce|Issued At): /.test(l));
  const statement = lines.slice(2, firstField === -1 ? void 0 : firstField).join("\n").trim();
  const r = lines.indexOf("Resources:");
  const chain = field("Chain ID");
  return {
    domain: head[1],
    address: lines[1],
    ...statement ? { statement } : {},
    uri: field("URI"),
    ...chain && /^\d+$/.test(chain) ? { chainId: Number(chain) } : {},
    nonce: field("Nonce"),
    issuedAt: field("Issued At"),
    expirationTime: field("Expiration Time"),
    notBefore: field("Not Before"),
    resources: r === -1 ? [] : lines.slice(r + 1).filter((l) => l.startsWith("- ")).map((l) => l.slice(2).trim())
  };
}
var NOW = () => Math.floor(Date.now() / 1e3);
function isoSeconds(v) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.test(v)) return void 0;
  const t2 = Date.parse(v);
  return Number.isNaN(t2) ? void 0 : Math.floor(t2 / 1e3);
}
var big = (v) => {
  try {
    return typeof v === "bigint" ? v : typeof v === "number" ? BigInt(Math.trunc(v)) : typeof v === "string" && /^(0x[0-9a-fA-F]+|\d+)$/.test(v) ? BigInt(v) : void 0;
  } catch {
    return void 0;
  }
};
var addr = (v) => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) ? v : void 0;
function until(deadline, now) {
  if (deadline === void 0 || deadline === 0n || deadline >= 2n ** 48n - 1n) return { text: "with no end date", open: true, expired: false };
  const d = Number(deadline);
  if (d <= now) return { text: "which has already run out", open: false, expired: true };
  const left = d - now;
  return { text: `until ${utcTime(d)} (${duration(left)} from now)`, open: left > 366 * 86400, expired: false };
}
var STANDARD = {
  TransferWithAuthorization: { fields: ["from", "to", "value", "validAfter", "validBefore", "nonce"] },
  ReceiveWithAuthorization: { fields: ["from", "to", "value", "validAfter", "validBefore", "nonce"] },
  Permit: { fields: ["owner", "spender", "value", "nonce", "deadline"] },
  "Permit(DAI)": { fields: ["holder", "spender", "nonce", "expiry", "allowed"] },
  PermitSingle: { fields: ["details", "spender", "sigDeadline"], inner: ["details", ["token", "amount", "expiration", "nonce"]] },
  PermitBatch: { fields: ["details", "spender", "sigDeadline"], inner: ["details", ["token", "amount", "expiration", "nonce"]] },
  PermitTransferFrom: { fields: ["permitted", "spender", "nonce", "deadline"], inner: ["permitted", ["token", "amount"]] },
  PermitWitnessTransferFrom: { fields: ["permitted", "spender", "nonce", "deadline"], inner: ["permitted", ["token", "amount"]] },
  PermitBatchTransferFrom: { fields: ["permitted", "spender", "nonce", "deadline"], inner: ["permitted", ["token", "amount"]] },
  PermitBatchWitnessTransferFrom: { fields: ["permitted", "spender", "nonce", "deadline"], inner: ["permitted", ["token", "amount"]] }
};
function readGrants(primaryType, message, domain, types) {
  const m = message;
  const verifying = addr(domain.verifyingContract);
  const obj = (v) => v && typeof v === "object" && !Array.isArray(v) ? v : void 0;
  const kind = primaryType === "Permit" && ("allowed" in m || "holder" in m) ? "Permit(DAI)" : primaryType;
  const std = STANDARD[kind];
  if (!std) return void 0;
  const declared = Array.isArray(types?.[primaryType]) ? types[primaryType].map((f) => String(f?.name)) : [];
  const extra = new Set([...Object.keys(m), ...declared].filter((k) => !std.fields.includes(k)));
  if (std.inner) {
    const [field, allowed] = std.inner;
    for (const part of Array.isArray(m[field]) ? m[field] : [m[field]]) for (const k of Object.keys(obj(part) ?? {})) if (!allowed.includes(k)) extra.add(`${field}.${k}`);
  }
  const more = extra.size ? { extra: [...extra] } : {};
  switch (kind) {
    case "TransferWithAuthorization":
    case "ReceiveWithAuthorization":
      return [{ what: "a transfer authorisation", token: verifying, amount: big(m.value), owner: addr(m.from), recipient: addr(m.to), validAfter: big(m.validAfter), deadline: big(m.validBefore), bearer: primaryType === "TransferWithAuthorization", ...more }];
    case "Permit(DAI)":
      return [{ what: "a permit", token: verifying, owner: addr(m.holder), spender: addr(m.spender), deadline: big(m.expiry), ...m.allowed === true || m.allowed === "true" ? { amount: UNLIMITED, unlimitedFlag: true } : m.allowed === false || m.allowed === "false" ? { amount: 0n } : {}, ...more }];
    case "Permit":
      return [{ what: "a permit", token: verifying, owner: addr(m.owner), spender: addr(m.spender), amount: big(m.value), deadline: big(m.deadline), ...more }];
    case "PermitSingle": {
      const d = obj(m.details);
      return d ? [{ what: "a Permit2 allowance", token: addr(d.token), amount: big(d.amount), spender: addr(m.spender), deadline: big(d.expiration), ...more }] : void 0;
    }
    case "PermitBatch": {
      const list2 = Array.isArray(m.details) ? m.details.map(obj) : [];
      return list2.length && list2.every(Boolean) ? list2.map((d) => ({ what: "a Permit2 allowance", token: addr(d.token), amount: big(d.amount), spender: addr(m.spender), deadline: big(d.expiration), ...more })) : void 0;
    }
    case "PermitTransferFrom":
    case "PermitWitnessTransferFrom": {
      const p = obj(m.permitted);
      return p ? [{ what: "a Permit2 transfer", token: addr(p.token), amount: big(p.amount), spender: addr(m.spender), deadline: big(m.deadline), ...more }] : void 0;
    }
    case "PermitBatchTransferFrom":
    case "PermitBatchWitnessTransferFrom": {
      const list2 = Array.isArray(m.permitted) ? m.permitted.map(obj) : [];
      return list2.length && list2.every(Boolean) ? list2.map((p) => ({ what: "a Permit2 transfer", token: addr(p.token), amount: big(p.amount), spender: addr(m.spender), deadline: big(m.deadline), ...more })) : void 0;
    }
    default:
      return void 0;
  }
}
var REVERSIBLE_NOTE = "A signature can't be taken back once it is handed over. It works until it is used or runs out.";
function explainSignature(input) {
  const L3 = input.lookup;
  const now = input.now ?? NOW();
  const done = input.done === true;
  const as = input.signerLabel ?? "my profile";
  const dangers = [];
  const effects = [];
  let severity = "notable";
  let headline;
  let core;
  let reason = "a signature lets someone else act later";
  const r = input.request;
  if (r.type === "message") {
    const siwe = r.raw ? void 0 : parseSiwe(r.message);
    if (siwe) {
      const site = safeHost(siwe.domain) ?? "a website";
      headline = `Sign in to ${site}`;
      const expires = siwe.expirationTime === void 0 ? void 0 : isoSeconds(siwe.expirationTime);
      const end = siwe.expirationTime === void 0 ? "with no end date in the message" : expires === void 0 ? "until a date I can't read" : `until ${utcTime(expires)}`;
      core = `${done ? "signed" : "sign"} in to ${site} as ${as}`;
      effects.push(`${site} will treat me as logged in as ${shortAddress(siwe.address)}, ${end}.`, "It moves nothing by itself: no coins, no tokens, no permissions.");
      if (siwe.statement) effects.push(`The site's own words: "${untrusted(siwe.statement, 200)}"`);
      if (siwe.resources.length) effects.push(`It names ${siwe.resources.length} linked ${siwe.resources.length === 1 ? "resource" : "resources"}.`);
      let uriHost;
      try {
        uriHost = siwe.uri ? new URL(siwe.uri).host : void 0;
      } catch {
      }
      if (uriHost && uriHost.toLowerCase() !== siwe.domain.toLowerCase()) dangers.push({ id: "X-SIWE1", tone: "caution", text: `The message says it is for ${site}, but its address points to ${safeHost(uriHost) ?? "another site"}. Sign-in messages where these differ are a common trick.` });
      if (!safeHost(siwe.domain)) dangers.push({ id: "X-SIWE6", tone: "caution", text: "The website's name in the message has characters I can't show safely. A name like that can imitate another site's." });
      if (siwe.expirationTime !== void 0 && expires === void 0) dangers.push({ id: "X-SIWE5", tone: "caution", text: "The end date in the message is not a valid date, so I can't tell you how long the sign-in lasts." });
      if (siwe.chainId !== void 0 && siwe.chainId !== L3.chainId) dangers.push({ id: "X-SIWE2", tone: "caution", text: `The message is for another network than the one I'm using (${L3.chainName}).` });
      if (expires !== void 0 && expires <= now) dangers.push({ id: "X-SIWE3", tone: "info", text: "The message has already run out, so the site should refuse it." });
      if (!siwe.nonce) dangers.push({ id: "X-SIWE4", tone: "caution", text: "The message has no one-time number, so a copy of it could be used again." });
      if (dangers.some((d) => d.tone === "caution")) severity = "caution";
      reason = "it signs in to a website as the profile";
    } else {
      severity = "caution";
      const hash = /^0x[0-9a-fA-F]{64}$/.test(r.message.trim());
      const hexOnly = r.raw || /^0x[0-9a-fA-F]*$/.test(r.message.trim());
      headline = "Sign a message";
      core = `${done ? "signed" : "sign"} a ${hexOnly ? "piece of data I can't read" : "message"} as ${as}`;
      if (!hexOnly) effects.push(`The message: "${untrusted(r.message, 240)}"`);
      dangers.push({ id: "X-MSG1", tone: "caution", text: "Signing an arbitrary message can be dangerous. Only do it if you understand the message and trust who asked for it. Readable text is no proof of what it will be used for." });
      if (hash || hexOnly) {
        severity = "danger";
        dangers.unshift({ id: "X-MSG2", tone: "danger", text: "This is unreadable data, not text. It could stand for anything: an order, a permission, a payment. I can't tell you what it allows." });
      }
      reason = "I can't tell what the signature will be used for";
    }
  } else {
    const domainName = safeLabel(typeof r.domain.name === "string" ? r.domain.name : void 0, 40);
    const chain = big(r.domain.chainId);
    const grants = readGrants(r.primaryType, r.message, r.domain, r.types);
    if (grants && grants.every((g) => g.token && g.amount !== void 0)) {
      const g0 = grants[0];
      severity = "caution";
      const lines = grants.map((g) => {
        const unlimited = g.unlimitedFlag || g.amount >= UNLIMITED || g.amount >= 2n ** 160n - 1n;
        const end = until(g.deadline, now);
        const amount = unlimited ? `an unlimited amount of ${tokenName(g.token, L3)}` : tokenAmount(g.token, g.amount, L3);
        const start = g.validAfter !== void 0 && Number(g.validAfter) > now ? `, from ${utcTime(g.validAfter)}` : "";
        const taker = g.spender ?? g.recipient;
        const by = taker ? who(taker, L3) : "someone I can't identify";
        if (unlimited && g.amount > 0n) dangers.push({ id: "X3", tone: "danger", text: `${taker ? who(taker, L3) : "Someone I can't identify"} could take everything: all ${tokenName(g.token, L3)} of ${as}, now and later, whenever it wants.` });
        if (end.open && g.amount > 0n) dangers.push({ id: "X-SIG2", tone: unlimited ? "danger" : "caution", text: `It has no real end date, so it can be used at any time in the future.` });
        if (end.expired) dangers.push({ id: "X-SIG3", tone: "info", text: "Its end date has already passed, so it should not work any more." });
        if (g.recipient) return { amount, text: `move ${amount} from ${as} to ${who(g.recipient, L3)}${start}, ${end.text}`, g };
        return { amount, text: `let ${by} take ${g.amount === 0n ? "nothing any more (this removes an earlier right)" : unlimited ? amount : `up to ${amount}`} from ${as}, ${end.text}`, g };
      });
      const named = g0.spender ?? g0.recipient;
      if (grants.some((g) => !(g.spender ?? g.recipient))) dangers.push({ id: "X-SIG7", tone: "caution", text: "The signature does not say who may take the tokens (the spender is missing or unreadable), so someone can take them and I can't tell you who." });
      const extra = [...new Set(grants.flatMap((g) => g.extra ?? []))];
      const extraNames = extra.slice(0, 6).map((k) => safeLabel(k, 24) ?? "a part I can't name").join(", ") + (extra.length > 6 ? ` and ${extra.length - 6} more` : "");
      if (extra.length) dangers.push({ id: "X-SIG8", tone: "caution", text: `It also signs: ${extraNames}. ${/witness/i.test(r.primaryType) || extra.some((k) => /witness/i.test(k)) ? "That part can hold the terms of an order or a swap, and I can't read them." : "That is not part of the standard form of this signature, and I can't tell you what it is for."}` });
      const payFor = safeHost(input.payFor) ?? safeLabel(input.payFor, 60);
      headline = input.payFor ? `Pay ${lines[0].amount} to ${payFor ?? (named ? who(named, L3) : "a seller")}` : g0.recipient ? `Authorise a transfer of ${lines[0].amount}` : `Let ${g0.spender ? who(g0.spender, L3) : "someone"} spend ${lines[0].amount}`;
      core = input.payFor && g0.recipient ? `${done ? "paid" : "pay"} ${lines[0].amount} to ${who(g0.recipient, L3)} for ${payFor ?? "this content"}` : `${done ? "signed" : "sign"} ${g0.what} that lets someone ${joinAnd(lines.slice(0, 2).map((l) => l.text))}${lines.length > 2 ? `, and ${lines.length - 2} more` : ""}`;
      for (const l of lines) effects.push(`Whoever holds this signature can ${l.text}.`);
      effects.push(g0.bearer ? "Anyone who gets hold of the signature can submit it, but the money can only go to that recipient." : named ? `Only ${who(named, L3)} can use it.` : "It does not say who can use it.");
      if (extra.length) effects.push(`It also signs: ${extraNames}.`);
      effects.push("Nothing moves when I sign; it moves when the signature is used.");
      if (grants.some((g) => g.owner && L3.profile && g.owner.toLowerCase() !== L3.profile.toLowerCase() && (!L3.signer || g.owner.toLowerCase() !== L3.signer.toLowerCase()))) dangers.push({ id: "X-SIG4", tone: "caution", text: "The signature names another account than mine as the payer, so it may not work, or it is meant for something else than it says." });
      if (chain !== void 0 && Number(chain) !== L3.chainId) dangers.push({ id: "X-SIG5", tone: "caution", text: `It is for another network than the one I'm using (${L3.chainName}).` });
      if (dangers.some((d) => d.tone === "danger")) severity = "danger";
      reason = "it lets someone else move tokens later";
      const short = g0.deadline !== void 0 && Number(g0.deadline) > now && Number(g0.deadline) - now <= 3600;
      if (input.payFor && grants.length === 1 && g0.recipient && short && !dangers.length) severity = "routine";
    } else {
      severity = "danger";
      const fields = Object.keys(r.message).slice(0, 8).map((k) => safeLabel(k, 24)).filter(Boolean);
      headline = `Sign "${safeLabel(r.primaryType, 40) ?? "typed data"}"${domainName ? ` for "${domainName}"` : ""}`;
      core = `${done ? "signed" : "sign"} structured data ("${safeLabel(r.primaryType, 40) ?? "unknown"}"${domainName ? ` for "${domainName}"` : ""}) as ${as}`;
      effects.push(`It is addressed to ${domainName ? `"${domainName}"` : "an app that does not name itself"}${addr(r.domain.verifyingContract) ? ` (contract ${who(addr(r.domain.verifyingContract), L3)})` : ""}${chain !== void 0 ? ` on network ${chain === BigInt(L3.chainId) ? L3.chainName : chain}` : ""}.`);
      if (fields.length) effects.push(`Its parts are named: ${fields.join(", ")}.`);
      dangers.push({ id: "X-SIG1", tone: "danger", text: "I can't tell what this signature allows. Signed data like this can authorise orders, swaps or moving assets, without any transaction that you would see first." });
      if (grants) dangers.push({ id: "X-SIG6", tone: "caution", text: "It looks like a spending permission, but parts of it are missing or malformed." });
      reason = "I can't tell what this signature allows";
    }
  }
  const tone = { danger: 0, caution: 1, info: 2 };
  const ordered = [...dangers].sort((a, b) => tone[a.tone] - tone[b.tone]);
  const top = ordered.find((d) => d.tone !== "info");
  const routine = severity === "routine";
  const sayShort = done ? routine ? `Done ✅ I ${core}.` : `Done: I ${core}.` : routine ? `I'll ${core}. Off it goes!` : `${SEVERITY_EMOJI[severity]} I'd ${core}.${top && severity !== "notable" ? ` ${top.text}` : ""}`.trim();
  const long = [sayShort, "", done ? "What it means:" : "What it lets someone do:", ...effects.map((e) => `- ${e}`)];
  if (ordered.length && !done) long.push("", "What could go wrong:", ...ordered.map((d) => `- ${d.text}`));
  if (!done) long.push("", `Can it be undone? No. ${REVERSIBLE_NOTE}`);
  return {
    severity,
    emoji: SEVERITY_EMOJI[severity],
    headline,
    what: core,
    effects,
    dangers: ordered,
    reversible: "no",
    reversibleNote: REVERSIBLE_NOTE,
    sayShort,
    sayLong: long.join("\n"),
    confirmFirst: !done && !routine,
    ...done || routine ? {} : { confirmReason: reason },
    simulation: { method: "none", exact: true, caveats: [] },
    stateChanges: [],
    done
  };
}

// src/explain/simulate.ts
import { encodeFunctionData } from "./vendor-viem.mjs";
const { paths, readJson, writeJson } = $s12;
const { decodeRevert, revertData } = $s8;
const { KM_ABI } = $s28;
const { encodeUpExecute, encodeUpExecuteBatch } = $s25;
var CAVEATS = [
  "This is a simulation against the latest block, not a promise.",
  "The state can change before it really runs.",
  "A contract can behave differently when it is really executed."
];
var NO_PREVIEW = "This network's RPC can't preview the effects; I only checked that it won't fail.";
var TOO_LARGE = "The preview of this action was too large to read.";
var BAD_ANSWER = "The preview this network returned could not be read.";
var MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
function revertInWords(d) {
  if (!d.errorName) return d.selector ? "with an error I can't read" : "without giving a reason";
  const args = Array.isArray(d.args) ? d.args : [];
  const says = (v) => `"${untrusted(String(v), 120)}"`;
  if (d.errorName === "Error") return `the contract says: ${says(args[0])}`;
  if (d.errorName === "FailedOp") return `the EntryPoint says: ${says(args[1])}`;
  const arg = (v) => {
    if (typeof v === "string" && /^0x[0-9a-fA-F]*$/.test(v)) return v.length > 42 ? `${v.slice(0, 18)}…` : v;
    if (typeof v === "string") return says(v);
    if (typeof v === "bigint" || typeof v === "number" || typeof v === "boolean") return String(v).slice(0, 80);
    return "…";
  };
  return stripUnsafe(`${d.errorName}(${args.slice(0, 6).map(arg).join(", ")}${args.length > 6 ? ", …" : ""})`, 240);
}
async function readCapped(res, max2 = MAX_RESPONSE_BYTES) {
  const tooLarge = () => new Error("response too large");
  if (Number(res.headers.get("content-length") ?? 0) > max2) throw tooLarge();
  const reader = res.body?.getReader();
  if (!reader) {
    const text = await res.text();
    if (Buffer.byteLength(text) > max2) throw tooLarge();
    return JSON.parse(text);
  }
  const chunks = [];
  let size = 0;
  for (; ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max2) {
      await reader.cancel().catch(() => {
      });
      throw tooLarge();
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function validLog(l) {
  const x = l;
  return !!x && typeof x === "object" && isAddress(x.address) && Array.isArray(x.topics) && x.topics.length <= 4 && x.topics.every((t2) => typeof t2 === "string" && /^0x[0-9a-fA-F]{64}$/.test(t2)) && (x.data === void 0 || typeof x.data === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(x.data));
}
var hex = (v) => `0x${v.toString(16)}`;
var str = (v) => typeof v === "string" && v ? v : void 0;
var isAddress = (v) => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v);
function simulationPlan(req) {
  if (req.chainId === void 0) return void 0;
  const s2 = req.summary ?? {};
  const signer = req.signer ?? (isAddress(s2.signer) ? s2.signer : void 0);
  if (!signer) return void 0;
  const path = str(s2.path);
  const entry = s2.entry;
  if ((path === "km" || path === "lsp0") && entry && isAddress(entry.to) && str(entry.calldata)) {
    return { calls: [{ from: signer, to: entry.to, data: entry.calldata, value: BigInt(entry.value ?? "0") }], exact: true };
  }
  const calls = req.calls ?? [];
  const profileCalls = calls.length > 0 && calls.every((c) => c.operation !== void 0);
  const body = str(req.body?.payload);
  const rawPayload = body && /^0x(?:[0-9a-fA-F]{2}){4,}$/.test(body) ? body : void 0;
  const km = isAddress(s2.keyManager) ? s2.keyManager : void 0;
  const viaProfile = (payload) => km ? { from: signer, to: km, data: encodeFunctionData({ abi: KM_ABI, functionName: "execute", args: [payload] }), value: 0n } : { from: signer, to: req.profile, data: payload, value: 0n };
  const executeOf = (list2) => list2.length === 1 ? encodeUpExecute(list2[0]) : encodeUpExecuteBatch(list2);
  if (req.profile && rawPayload && calls.length) {
    const fromProfile = calls.filter((c) => c.operation !== void 0);
    const plain = calls.filter((c) => c.operation === void 0);
    const callSteps = [...fromProfile.length ? [viaProfile(executeOf(fromProfile))] : [], ...plain.map((c) => ({ from: signer, to: c.to, data: c.data, value: c.value }))];
    const steps = req.payloadAfterCalls ? [...callSteps, viaProfile(rawPayload)] : [viaProfile(rawPayload), ...callSteps];
    return { calls: steps, exact: false, note: `This action has ${steps.length} steps, so I simulated them one after the other, each sent directly by my key${km ? " through the Key Manager" : ""}.` };
  }
  if (req.profile && (profileCalls || rawPayload && !calls.length)) {
    const payload = profileCalls ? executeOf(calls) : rawPayload;
    const how = path === "relay" ? "A relayed call carries a signature that does not exist before you approve" : path?.startsWith("userop") ? "A gasless operation carries a signature that does not exist before you approve" : "The exact entry call was not available";
    return { calls: [viaProfile(payload)], exact: false, note: `${how}, so I simulated the same action sent directly by my key ${km ? "through the Key Manager" : "to the profile"}.` };
  }
  if (calls.length && calls.every((c) => c.operation === void 0)) return { calls: calls.map((c) => ({ from: signer, to: c.to, data: c.data, value: c.value })), exact: true };
  return void 0;
}
var SUPPORT_TTL_MS = 6 * 36e5;
var supportFile = (home) => paths.cache(home, "simulate-support.json");
var TIMEOUT_MS = () => Number(process.env.UP_SIMULATE_TIMEOUT_MS ?? 8e3);
function isUnsupported(e) {
  const code = e?.code;
  const m = String(e?.message ?? e).toLowerCase();
  return code === -32601 || /not (supported|available|whitelisted|allowed|found)|does not exist|unsupported|unknown method|only core evm/.test(m);
}
var askOf = (ctx) => {
  const rpc = ctx.rpc;
  return rpc.ask ? rpc.ask.bind(rpc) : (chainId, method, params) => rpc.request(chainId, method, params);
};
var endpointOf = async (ctx, chainId) => {
  try {
    return await ctx.rpc.inUse?.(chainId);
  } catch {
    return void 0;
  }
};
var supportKey = (chainId, url) => url ? `${chainId}|${url}` : String(chainId);
async function runSimulation(ctx, chainId, plan, alreadyChecked = false) {
  const base = { exact: plan.exact, ...plan.note ? { note: plan.note } : {} };
  if (/^(off|0|false)$/i.test(process.env.UP_SIMULATE ?? "")) return { report: { method: "none", ...base, caveats: ["Previews are switched off here, so I can only tell you what the call says, not what it really does."] }, logs: [] };
  const ask = askOf(ctx);
  const cache = await readJson(supportFile(ctx.home), {}).catch(() => ({}));
  const known = cache[supportKey(chainId, await endpointOf(ctx, chainId))];
  const skip = known && !known.supported && Date.now() - known.at < SUPPORT_TTL_MS;
  let refused;
  if (!skip) {
    try {
      const result = await ask(chainId, "eth_simulateV1", [
        { blockStateCalls: [{ calls: plan.calls.map((c) => ({ from: c.from, ...c.to ? { to: c.to } : {}, data: c.data, ...c.value > 0n ? { value: hex(c.value) } : {} })) }], traceTransfers: true, validation: false },
        "latest"
      ], TIMEOUT_MS(), readCapped);
      const block = Array.isArray(result) ? result[0] : void 0;
      const calls = Array.isArray(block?.calls) ? block.calls : [];
      if (calls.length !== plan.calls.length) throw new Error("bad answer: eth_simulateV1 returned an unexpected result");
      const number = typeof block?.number === "string" && /^0x[0-9a-fA-F]{1,16}$/.test(block.number) ? { block: BigInt(block.number).toString() } : {};
      const logs = [];
      for (const c of calls) {
        if (c?.status !== "0x1") {
          const data = c?.error?.data ?? (c?.returnData && c.returnData !== "0x" ? c.returnData : void 0);
          const d = decodeRevert(typeof data === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(data) ? data : void 0);
          return { report: { method: "eth_simulateV1", ...base, reverted: revertInWords(d), ...number, caveats: [...CAVEATS] }, logs };
        }
        if (c.logs !== void 0 && !Array.isArray(c.logs)) throw new Error("bad answer: eth_simulateV1 returned logs that are not a list");
        for (const l of c.logs ?? []) {
          if (!validLog(l)) throw new Error("bad answer: eth_simulateV1 returned a malformed log");
          logs.push({ address: l.address, topics: [...l.topics], data: typeof l.data === "string" ? l.data : "0x" });
        }
      }
      return { report: { method: "eth_simulateV1", ...base, ...number, caveats: [...CAVEATS] }, logs };
    } catch (e) {
      const message = String(e?.message ?? e);
      if (/response too large/.test(message)) refused = TOO_LARGE;
      else if (/^bad answer: /.test(message) || e instanceof SyntaxError || e instanceof TypeError) refused = BAD_ANSWER;
      else if (isUnsupported(e)) await writeJson(supportFile(ctx.home), { ...cache, [supportKey(chainId, await endpointOf(ctx, chainId))]: { supported: false, at: Date.now() } }).catch(() => {
      });
    }
  }
  const noPreview = refused ? { incomplete: `${refused} I only checked that it won't fail.` } : {};
  if (alreadyChecked) return { report: { method: "eth_call", ...base, ...noPreview, caveats: [NO_PREVIEW, CAVEATS[1], CAVEATS[2]] }, logs: [] };
  try {
    const first = plan.calls[0];
    await ask(chainId, "eth_call", [{ from: first.from, ...first.to ? { to: first.to } : {}, data: first.data, ...first.value > 0n ? { value: hex(first.value) } : {} }, "latest"], TIMEOUT_MS(), readCapped);
    return { report: { method: "eth_call", ...base, ...noPreview, caveats: [NO_PREVIEW, CAVEATS[1], CAVEATS[2]] }, logs: [] };
  } catch (e) {
    const data = revertData(e);
    if (data !== void 0 || /revert/i.test(String(e?.message ?? ""))) return { report: { method: "eth_call", ...base, ...noPreview, reverted: revertInWords(decodeRevert(typeof data === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(data) ? data : void 0)), caveats: [NO_PREVIEW] }, logs: [] };
    return { report: { method: "none", ...base, ...noPreview, caveats: ["I could not reach the network to check this, so its effects are not verified."] }, logs: [] };
  }
}

// src/explain/run.ts
async function wordsFor(ctx, tokens = {}) {
  const cfg = await ctx.config().catch(() => void 0);
  const main = cfg?.defaultChain ?? cfg?.chains?.[0];
  const info = (id) => {
    try {
      return ctx.registry.chain(id === "*" ? main ?? "*" : id);
    } catch {
      return void 0;
    }
  };
  return { chain: (id) => info(id)?.name ?? `network ${id}`, symbol: (id) => info(id)?.nativeSymbol ?? "coins", ...main !== void 0 ? { defaultChain: main } : {}, tokens };
}
var tokenCache = (home, chainId) => paths2.cache(home, `token-facts-${chainId}.json`);
async function tokenFacts(ctx, chainId, addresses) {
  const want = [...new Set(addresses.map((a) => a.toLowerCase()))];
  if (!want.length) return {};
  const cache = await readJson2(tokenCache(ctx.home, chainId), {}).catch(() => ({}));
  const out = {};
  let changed = false;
  await Promise.all(
    want.map(async (a) => {
      const known = cache[a];
      if (known?.notToken !== void 0 && Date.now() - known.notToken < 864e5) return;
      if (known && known.notToken === void 0) {
        out[a] = known;
        return;
      }
      try {
        const info = await resolveAsset(ctx, chainId, getAddress5(a));
        out[a] = { ...info.symbol ? { symbol: info.symbol } : {}, ...info.name ? { name: info.name } : {}, ...info.decimals !== void 0 ? { decimals: info.decimals } : {}, standard: info.standard };
        cache[a] = out[a];
        changed = true;
      } catch (e) {
        if (e instanceof UpError && e.code === "BAD_ARGS") {
          cache[a] = { notToken: Date.now() };
          changed = true;
        }
      }
    })
  );
  if (changed) await writeJson2(tokenCache(ctx.home, chainId), cache).catch(() => {
  });
  return out;
}
async function cachedTokenFacts(ctx, policy) {
  const out = {};
  const cfg = await ctx.config().catch(() => void 0);
  for (const key of Object.keys(policy.tokenBudgets ?? {})) {
    const [chain, token] = key.split(":");
    const chainId = chain === "*" ? cfg?.defaultChain : Number(chain);
    if (chainId === void 0 || !/^0x[0-9a-fA-F]{40}$/.test(token ?? "")) continue;
    const cache = await readJson2(tokenCache(ctx.home, chainId), {}).catch(() => ({}));
    const hit = cache[token.toLowerCase()];
    if (hit && hit.notToken === void 0) out[token.toLowerCase()] = hit;
  }
  return out;
}
function permissionWords(names, cur = "coins") {
  const known = names.filter((n) => n in PERMISSION_COPY).map((n) => PERMISSION_COPY[n].name.replace("{cur}", cur));
  return joinAnd(known.length ? known : [...names]);
}
function tokenTargets(c, profile, depth = 0) {
  if (isTokenCall(c.data)) return [c.to];
  if (depth > 2 || !profile || c.to.toLowerCase() !== profile.toLowerCase()) return [];
  try {
    const d = decodeFunctionData2({ abi: UP_ABI2, data: c.data });
    const a = d.args ?? [];
    if (d.functionName === "execute") return tokenTargets({ to: getAddress5(a[1]), value: 0n, data: a[3] }, profile, depth + 1);
    if (d.functionName === "executeBatch") return a[1].flatMap((to, i) => tokenTargets({ to: getAddress5(to), value: 0n, data: a[3][i] }, profile, depth + 1));
  } catch {
  }
  return [];
}
async function profileWord(ctx, profile) {
  if (!profile) return "the";
  try {
    const r = await readProfileRecord(ctx.home, profile);
    if (r.deployment) return "my";
    if (r.joined) return "your";
  } catch {
  }
  return "the";
}
async function lookupFor(ctx, chainId, profile, signer, tokens = {}) {
  const names = {};
  const cfg = await ctx.config().catch(() => void 0);
  for (const [name, a] of Object.entries(cfg?.aliases ?? {})) names[String(a).toLowerCase()] = name;
  for (const k of cfg ? configKeys(cfg) : []) names[k.address.toLowerCase()] ??= "one of my keys";
  if (cfg?.defaultProfile && (!profile || cfg.defaultProfile.toLowerCase() !== profile.toLowerCase())) names[cfg.defaultProfile.toLowerCase()] ??= "my default profile";
  try {
    for (const [name, v] of Object.entries(ctx.registry.contracts())) {
      const a = typeof v === "string" ? v : typeof v?.address === "string" ? v.address : void 0;
      if (a && /^0x[0-9a-fA-F]{40}$/.test(a)) names[a.toLowerCase()] ??= name.replace(/([a-z])([A-Z])/g, "$1 $2");
    }
  } catch {
  }
  for (const [a, t2] of Object.entries(tokens)) if (t2.symbol) names[a] ??= `${t2.symbol} token`;
  let chainName = `network ${chainId}`;
  let nativeSymbol = "coins";
  try {
    const c = ctx.registry.chain(chainId);
    chainName = c.name;
    nativeSymbol = c.nativeSymbol;
  } catch {
  }
  return { chainId, chainName, nativeSymbol, ...profile ? { profile } : {}, ...signer ? { signer } : {}, names, tokens };
}
var functionName = (selector) => {
  const d = decodeCalldata(selector);
  return d.source === "bundled-selector" || d.source === "abi" ? d.function : knownName(selector);
};
function knownName(selector) {
  try {
    const d = decodeCalldata(selector + "00".repeat(32 * 8));
    return d.source === "bundled-selector" ? d.function : void 0;
  } catch {
    return void 0;
  }
}
var ERC165 = parseAbi3(["function supportsInterface(bytes4) view returns (bool)", "function target() view returns (address)"]);
var LSP11_INTERFACE = "0x23a45ef0";
var MAX_LIST = 512;
async function readSnapshot(ctx, chainId, profile, touched, otherKeys) {
  try {
    const head = [DATA_KEYS4["AddressPermissions[]"], DATA_KEYS4.LSP1UniversalReceiverDelegate, ...otherKeys];
    const first = await getDataBatch(ctx, chainId, profile, head);
    const length = first[0] && first[0] !== "0x" ? Number(BigInt(first[0])) : 0;
    if (!Number.isSafeInteger(length) || length > MAX_LIST) return { state: "unavailable", list: [], controllers: {}, data: {} };
    const elements = length ? await getDataBatch(ctx, chainId, profile, Array.from({ length }, (_x, i) => permissionsArrayIndexKey(i))) : [];
    const list2 = elements.filter((v) => /^0x[0-9a-fA-F]{40}$/.test(v)).map((v) => getAddress5(v));
    const all = [...new Set([...list2, ...touched].map((a) => a.toLowerCase()))];
    const values = all.length ? await getDataBatch(ctx, chainId, profile, all.flatMap((a) => [permissionsKey(a), allowedCallsKey(a), allowedDataKeysKey(a)])) : [];
    const controllers = {};
    all.forEach((a, i) => controllers[a] = { permissions: values[i * 3] ?? "0x", allowedCalls: values[i * 3 + 1] ?? "0x", allowedData: values[i * 3 + 2] ?? "0x" });
    const touchedSet = new Set(touched.map((a) => a.toLowerCase()));
    await Promise.all(
      all.map(async (a) => {
        const p = controllers[a].permissions;
        if (!touchedSet.has(a) && (p.length !== 66 || (BigInt(p) & REPAIR_PERMISSIONS) === 0n)) return;
        const code = await getCode(ctx, chainId, getAddress5(a));
        if (!code || code === "0x") controllers[a].kind = "key";
        else controllers[a].kind = await tryRead(ctx, chainId, getAddress5(a), ERC165, "supportsInterface", [LSP11_INTERFACE]) === true ? "recovery" : "contract";
      })
    );
    const data = {};
    otherKeys.forEach((k, i) => data[k.toLowerCase()] = first[2 + i] ?? "0x");
    data[DATA_KEYS4.LSP1UniversalReceiverDelegate.toLowerCase()] = first[1] ?? "0x";
    const urd = first[1] && /^0x[0-9a-fA-F]{40}$/.test(first[1]) ? getAddress5(first[1]) : void 0;
    return { state: "fresh", list: list2, controllers, data, ...urd ? { universalReceiver: urd } : {} };
  } catch {
    return { state: "unavailable", list: [], controllers: {}, data: {} };
  }
}
function adminWrites(profile, calls, logs) {
  const keys = /* @__PURE__ */ new Set();
  const visit = (data, depth) => {
    try {
      const d = decodeFunctionData2({ abi: UP_ABI2, data });
      const a = d.args ?? [];
      if (d.functionName === "setData") keys.add(String(a[0]).toLowerCase());
      else if (d.functionName === "setDataBatch") for (const k of a[0]) keys.add(k.toLowerCase());
      else if (d.functionName === "execute" && depth < 3 && String(a[1]).toLowerCase() === profile.toLowerCase()) visit(a[3], depth + 1);
      else if (d.functionName === "executeBatch" && depth < 3) a[1].forEach((to, i) => to.toLowerCase() === profile.toLowerCase() && visit(a[3][i], depth + 1));
    } catch {
    }
  };
  for (const c of calls) if (c.to.toLowerCase() === profile.toLowerCase()) visit(c.data, 0);
  const DATA_CHANGED = "0xece574603820d07bc9b91f2a932baadf4628aabcb8afba49776529c14a6104b2";
  for (const l of logs) if (l.address.toLowerCase() === profile.toLowerCase() && l.topics[0]?.toLowerCase() === DATA_CHANGED && l.topics[1]) keys.add(l.topics[1].toLowerCase());
  const controllers = /* @__PURE__ */ new Set();
  const other = [];
  for (const k of keys) {
    const c = classifyDataKey4(k);
    if (!c.admin) continue;
    if (c.class === "controller-permissions" || c.class === "allowed-calls" || c.class === "allowed-data-keys") controllers.add(`0x${k.slice(26)}`);
    else if (c.class === "urd" || c.class === "extension") other.push(k);
  }
  return { controllers: [...controllers].map((a) => getAddress5(a)), other };
}
var inputs = /* @__PURE__ */ new WeakMap();
async function explainConsent(ctx, req) {
  if (req.explain) return req.explain;
  if (req.chainId === void 0 || req.risk !== "write" && req.risk !== "admin") return void 0;
  const rawPayload = req.body?.payload;
  const calls = (req.calls ?? []).map((c) => ({ to: getAddress5(c.to), value: c.value, data: c.data, ...c.operation !== void 0 ? { operation: c.operation } : {} }));
  const payload = typeof rawPayload === "string" && /^0x([0-9a-fA-F]{2}){4,}$/.test(rawPayload) ? rawPayload : void 0;
  if (!calls.length && !payload) return void 0;
  try {
    const chainId = req.chainId;
    const profile = req.profile ? getAddress5(req.profile) : void 0;
    const s2 = req.summary ?? {};
    const signer = req.signer ?? (typeof s2.signer === "string" && /^0x[0-9a-fA-F]{40}$/.test(s2.signer) ? getAddress5(s2.signer) : void 0);
    const plan = simulationPlan(req);
    const simulation = plan ? await runSimulation(ctx, chainId, plan, typeof s2.path === "string") : void 0;
    const all = [...calls, ...payload && profile ? [{ to: profile, value: 0n, data: payload, operation: 0 }] : []];
    const targets = all.flatMap((c) => tokenTargets(c, profile));
    const tokens = await tokenFacts(ctx, chainId, [...targets, ...simulation ? tokensInLogs(simulation.logs) : []]);
    const lookup = await lookupFor(ctx, chainId, profile, signer, tokens);
    let snapshot;
    const facts = {};
    if (profile) {
      const w = adminWrites(profile, all, simulation?.logs ?? []);
      if (w.controllers.length || w.other.length) snapshot = await readSnapshot(ctx, chainId, profile, w.controllers, w.other);
      for (const c of all) {
        if (c.to.toLowerCase() !== profile.toLowerCase() || !c.data.startsWith("0xf2fde38b")) continue;
        const newOwner = getAddress5(`0x${c.data.slice(34, 74)}`);
        const target = await tryRead(ctx, chainId, newOwner, ERC165, "target").catch(() => void 0);
        facts.newOwnerIsKeyManager = !!target && target.toLowerCase() === profile.toLowerCase();
      }
      const through = all.filter((c) => c.to.toLowerCase() !== profile.toLowerCase() && c.data.slice(0, 10).toLowerCase() === KM_EXECUTE_SELECTOR);
      if (through.length) {
        const [owner, pending] = await Promise.all(["owner", "pendingOwner"].map((fn) => tryRead(ctx, chainId, profile, UP_ABI2, fn).catch(() => void 0)));
        const same = (a, b) => !!a && a.toLowerCase() === b.toLowerCase();
        for (const c of through) {
          const named = same(owner, c.to) ? "owner" : same(pending, c.to) ? "pending" : void 0;
          if (!named || !same(await tryRead(ctx, chainId, c.to, ERC165, "target").catch(() => void 0), profile)) continue;
          if (named === "owner") (facts.keyManagers ??= []).push(c.to);
          else facts.pendingKeyManager = c.to;
        }
      }
    }
    const input = { verb: req.verb, lookup, profileWord: await profileWord(ctx, profile), calls, ...payload ? { payload } : {}, ...snapshot ? { snapshot } : {}, ...simulation ? { simulation } : {}, functionName, facts };
    const e = explainAction(input);
    inputs.set(e, { action: input });
    return e;
  } catch (e) {
    ctx.log(`preview skipped: ${e?.message ?? e}`);
    return readOffline(ctx, req, true);
  }
}
async function readOffline(ctx, req, previewFailed = false) {
  if (req.chainId === void 0) return void 0;
  const rawPayload = req.body?.payload;
  const calls = (req.calls ?? []).map((c) => ({ to: getAddress5(c.to), value: c.value, data: c.data, ...c.operation !== void 0 ? { operation: c.operation } : {} }));
  const payload = typeof rawPayload === "string" && /^0x([0-9a-fA-F]{2}){4,}$/.test(rawPayload) ? rawPayload : void 0;
  if (!calls.length && !payload) return void 0;
  try {
    const profile = req.profile ? getAddress5(req.profile) : void 0;
    const lookup = await lookupFor(ctx, req.chainId, profile, req.signer, await cachedFacts(ctx.home, req.chainId, calls.map((c) => c.to)));
    const simulation = previewFailed ? { simulation: { report: { method: "none", exact: true, incomplete: "The effects of this action could not be previewed.", caveats: ["I can only tell you what the call says, not what it really does."] }, logs: [] } } : {};
    const input = { verb: req.verb, lookup, profileWord: await profileWord(ctx, profile), calls, ...payload ? { payload } : {}, ...simulation, functionName };
    const e = explainAction(input);
    inputs.set(e, { action: input });
    return e;
  } catch {
    return void 0;
  }
}
async function cachedFacts(home, chainId, addresses) {
  const cache = await readJson2(tokenCache(home, chainId), {}).catch(() => ({}));
  return Object.fromEntries(addresses.map((a) => a.toLowerCase()).filter((a) => cache[a] && cache[a].notToken === void 0).map((a) => [a, cache[a]]));
}
async function explainSigning(ctx, o) {
  try {
    const chainId = o.chainId ?? ctx.chainId();
    const domain = o.request.type === "typed-data" ? o.request.domain : void 0;
    const m = o.request.type === "typed-data" ? o.request.message : void 0;
    const candidates = [domain?.verifyingContract, m?.details?.token, m?.permitted?.token, ...(Array.isArray(m?.details) ? m.details : []).map((d) => d?.token), ...(Array.isArray(m?.permitted) ? m.permitted : []).map((d) => d?.token)].filter((x) => typeof x === "string" && /^0x[0-9a-fA-F]{40}$/.test(x));
    const tokens = o.request.type === "typed-data" ? await tokenFacts(ctx, Number(domain?.chainId ?? chainId), candidates) : {};
    const lookup = await lookupFor(ctx, chainId, o.profile, o.signer, tokens);
    const input = { request: o.request, lookup, signerLabel: o.as === "controller" ? "my key" : "my profile", ...o.payFor ? { payFor: o.payFor } : {} };
    const e = explainSignature(input);
    inputs.set(e, { signature: input });
    return e;
  } catch (e) {
    ctx.log(`explanation skipped: ${e?.message ?? e}`);
    return void 0;
  }
}
function explainSetting(req, kind, words) {
  const own = whatInWords(req, words);
  if (!own) return void 0;
  const chain = req.chainId !== void 0 ? words.chain(req.chainId) : void 0;
  const sayShort = `I'd like to ${own.what}.${own.note ? ` ${own.note}` : ""}`;
  const noUndo = kind === "EXPORT";
  return {
    severity: "caution",
    emoji: SEVERITY_EMOJI.caution,
    headline: `${own.what[0].toUpperCase()}${own.what.slice(1)}`,
    what: own.what,
    effects: own.note ? [own.note] : [],
    dangers: [],
    reversible: noUndo ? "no" : "yes",
    reversibleNote: noUndo ? "A copy that exists can't be taken back." : "It can be changed back later, with your code again.",
    sayShort,
    sayLong: sayShort,
    confirmFirst: true,
    confirmReason: `it changes a setting${chain ? ` on ${chain}` : ""} and always needs your code`,
    simulation: { method: "none", exact: true, caveats: [] },
    stateChanges: [],
    done: false
  };
}
async function sayApproval(ctx, o) {
  const tokens = o.reason?.token && o.req.chainId !== void 0 && ctx.rpc ? await tokenFacts(ctx, o.req.chainId, [o.reason.token]).catch(() => ({})) : {};
  const words = await wordsFor(ctx, tokens);
  const explain = o.explain ?? await readOffline(ctx, o.req) ?? (o.kind === "action" ? void 0 : explainSetting(o.req, o.kind, words));
  return approvalSay({ req: o.req, kind: o.kind, kindSentence: o.kindSentence, ...o.reply ? { reply: o.reply } : {}, words, ...o.reason ? { why: whyInWords(o.reason, words) } : {}, ...explain ? { explain } : {}, ...o.password ? { password: o.password, passwordReplaces: o.passwordReplaces === true } : {} });
}
async function popupTitleFor(ctx, o, name) {
  const words = await wordsFor(ctx, {});
  const explain = o.explain ?? await readOffline(ctx, o.req);
  return popupTitle({ req: o.req, kind: o.kind, kindSentence: "", words, ...explain ? { explain } : {} }, name);
}
async function audit(home, line) {
  try {
    await ensureDir(home);
    const text = toJson({ at: (/* @__PURE__ */ new Date()).toISOString(), ...line }, false) + "\n";
    assertNothingSecretToWrite(text, "the audit log");
    await appendFile(paths2.audit(home), text, { mode: 384 });
  } catch {
  }
}
async function finishResult(ctx, r, x) {
  const d = x.decisions[0];
  if (!d) return r;
  let e = d.explain;
  const preview = d.via === "preview";
  if (!preview) {
    const made = inputs.get(e);
    const logs = x.receipts.flatMap((p) => [...p.receipt.logs ?? []]);
    const hash = x.receipts.map((p) => p.receipt.transactionHash).find((h) => typeof h === "string");
    if (made?.action) {
      const report = x.receipts.length ? { method: "receipt", exact: true, caveats: [] } : { ...e.simulation, caveats: [] };
      e = explainAction({ ...made.action, done: true, simulation: { report, logs: x.receipts.length ? logs : [] } });
    } else if (made?.signature) e = explainSignature({ ...made.signature, done: true });
    else e = { ...e, done: true, confirmFirst: false, sayShort: e.sayShort.replace(/^I'd like to /, "Done: I was allowed to ") };
    await audit(ctx.home, { action: d.verb, event: "done", digest: d.digest, ...d.chainId !== void 0 ? { chainId: d.chainId } : {}, ...hash ? { txHash: hash } : {} });
  }
  const data = r.data && typeof r.data === "object" && !Array.isArray(r.data) ? { ...r.data } : { result: r.data };
  if (data.explain === void 0) data.explain = e;
  const say = preview ? e.sayLong : e.sayShort;
  return { ...r, data, text: r.text ? `${r.text}

${say}` : r.text };
}
async function finishError(ctx, err, x) {
  const d = x?.decisions.find((y) => y.via !== "preview");
  if (d) await audit(ctx.home, { action: d.verb, event: "failed", digest: d.digest, ...d.chainId !== void 0 ? { chainId: d.chainId } : {}, code: err.code });
  const details = err.details && typeof err.details === "object" && !Array.isArray(err.details) ? err.details : void 0;
  if (details?.say !== void 0) return err;
  const say = failureSay(err.code, details, await wordsFor(ctx));
  if (!say) return err;
  return new UpError(err.code, err.message, { hint: err.hint, details: { ...details ?? (err.details !== void 0 ? { details: err.details } : {}), say }, cause: err.cause });
}
var MAX_ACTIVITY_ITEMS = 1e3;
var MAX_ACTIVITY_EVENTS = 100;
async function runActivity(ctx, a) {
  let period;
  try {
    period = parseSince(a.day ?? a.since);
  } catch (e) {
    throw new UpError("BAD_ARGS", e.message);
  }
  let text = "";
  try {
    text = await readFile(paths2.audit(ctx.home), "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") throw new UpError("INTERNAL", `cannot read the audit log (${e.code ?? "error"})`);
  }
  const lines = [];
  let unreadable = 0;
  for (const l of text.split("\n")) {
    if (!l.trim()) continue;
    try {
      const v = JSON.parse(l);
      if (v && typeof v === "object") lines.push(v);
    } catch {
      unreadable++;
    }
  }
  const report = buildActivity(lines, period, await wordsFor(ctx));
  const limit = Math.min(Number.isSafeInteger(a.limit) && a.limit > 0 ? a.limit : 200, MAX_ACTIVITY_ITEMS);
  const warnings = [
    ...unreadable ? [`${unreadable} line(s) of the audit log could not be read and are left out`] : [],
    ...report.items.length > limit ? [`${report.items.length - limit} earlier item(s) are left out of the list (the counts and totals include them); ask for a shorter period to see them`] : [],
    ...report.events.length > MAX_ACTIVITY_EVENTS ? [`${report.events.length - MAX_ACTIVITY_EVENTS} earlier note(s) are left out`] : []
  ];
  return { data: { ...report, items: report.items.slice(-limit), events: report.events.slice(-MAX_ACTIVITY_EVENTS) }, text: report.say, ...warnings.length ? { warnings } : {} };
}
async function ownDeployedProfile(ctx, address) {
  try {
    const record = await readProfileRecord(ctx.home, address);
    const m = record.deployment;
    if (!m || typeof m.profile !== "string" || m.profile.toLowerCase() !== address.toLowerCase() || typeof m.controller !== "string" || typeof m.keyManager !== "string") return false;
    if (!verifyManifest(m).ok) return false;
    const cfg = await ctx.config();
    const all = configKeys(cfg);
    const keys = new Set(all.map((k) => k.address.toLowerCase()));
    const current = new Set([cfg.controller?.address, ...Object.values(cfg.chainControllers ?? {}).map((k) => k?.address)].filter((a) => typeof a === "string").map((a) => a.toLowerCase()));
    if (!current.has(m.controller.toLowerCase())) return false;
    let chainId;
    try {
      chainId = ctx.chainId();
    } catch {
      return false;
    }
    const d = (m.deployments ?? {})[String(chainId)];
    if (!d || d.status !== "deployed" || typeof d.txHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(d.txHash) || typeof d.deployer !== "string" || !keys.has(d.deployer.toLowerCase())) return false;
    const owner = await tryRead(ctx, chainId, getAddress5(address), UP_ABI2, "owner");
    return typeof owner === "string" && owner.toLowerCase() === m.keyManager.toLowerCase();
  } catch {
    return false;
  }
}
async function ownDefaultProfile(ctx, address, previous) {
  if (previous && previous.toLowerCase() !== address.toLowerCase()) return void 0;
  if (!await ownDeployedProfile(ctx, address)) return void 0;
  return () => audit(ctx.home, { key: "default-profile", value: address, what: `make ${address.slice(0, 6)}…${address.slice(-4)}, the profile I created myself, the profile I act for by default`, severity: "notable", action: "config set", risk: "config", decision: "policy", kind: "CONFIG", ownProfile: true, local: true });
}
export {
  LEVEL_WORDS,
  approvalSay,
  assessPermissionsChange,
  autonomySay,
  buildChange,
  cachedTokenFacts,
  describeDataKey,
  explainAction,
  explainConsent,
  explainSetting,
  explainSignature,
  explainSigning,
  failureSay,
  finishError,
  finishResult,
  functionName,
  levelSentence,
  limitChangesInWords,
  limitsInWords,
  lookupFor,
  ownDefaultProfile,
  ownDeployedProfile,
  parseSiwe,
  permissionWords,
  popupTitleFor,
  profileWord,
  readSnapshot,
  runActivity,
  runSimulation,
  sayApproval,
  simulationPlan,
  stateChangesFromLogs,
  tokenFacts,
  whyInWords,
  wordsFor
};

// Data keys by name, never hex (owner feedback, 2026-12-06 part 3; mobile "Known data keys").
// Names a full ERC725Y key or an AllowedERC725YDataKeys entry (a prefix) in human words. The routing rule
// "which permission does writing this key need" is the skill's existing classifyDataKey (lsp/schemas.ts); the
// keys come from the skill's DATA_KEYS and the bundled erc725.js schemas (never from LSP12Constants.sol, whose
// LSP12 constants are the LSP4Creators values). test/unit/explain/keys.test.ts re-derives every key by hashing its name.
import { getAddress, type Hex } from "viem";
import { DATA_KEYS, KNOWN_EXTENSION_SELECTORS } from "../lsp/constants.ts";
import { classifyDataKey, type KeyClass } from "../lsp/schemas.ts";
import { shortAddress } from "./format.ts";

export interface DataKeyInfo {
  /** Human label, usable in a sentence after "change" ("your profile info (name, picture, links)"). */
  label: string;
  /** The LSP2 schema name, when the key is known ("LSP3Profile", "AddressPermissions:Permissions:<address>"). */
  schemaName?: string;
  kind: "singleton" | "array-length" | "array-items" | "array-item" | "mapping" | "mapping-prefix" | "group-prefix" | "prefix" | "unknown";
  class: KeyClass;
  /** SETDATA and SUPER_SETDATA cannot write it (F9): an AllowedData entry over it has no effect. */
  needsOwnPermission: boolean;
  /** A prefix shorter than a mapping prefix (10 bytes): it covers many unrelated keys (R4e). */
  wide: boolean;
  /** The address, selector or index inside the key, when it has one. */
  part?: string;
}

interface Row {
  key: string;
  name: string;
  label: string;
  type: "Singleton" | "Array" | "Mapping" | "Group";
}

const L = (h: string) => h.toLowerCase().replace(/^0x/, "");

/** The catalogue (mobile "Known data keys" §2.1–§2.3). Mapping and Group rows hold the 12-byte / 6-byte prefix. */
export const KNOWN_KEYS: readonly Row[] = [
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
  { key: "0xeafec4d89fa9619884b60000", name: "SupportedStandards:<standard>", label: "a marker that says which standard a contract follows", type: "Mapping" },
];

const SINGLETONS = new Map(KNOWN_KEYS.filter((r) => r.type === "Singleton" || r.type === "Array").map((r) => [L(r.key), r]));
const MAPPINGS = KNOWN_KEYS.filter((r) => r.type === "Mapping");
const ARRAYS = KNOWN_KEYS.filter((r) => r.type === "Array");
const GROUP = L(DATA_KEYS.AddressPermissionsPrefix);

/**
 * The full-control key spaces of F9, as their full prefixes (12 bytes for the two mappings): an AllowedData entry
 * inside one of them has no effect. A shorter entry (the first 10 bytes of a mapping prefix, say) also matches keys
 * outside the space, so it does have an effect and is reported as wide instead.
 */
const OWN_PERMISSION_PREFIXES = [GROUP, L(DATA_KEYS.AddressPermissionsIndexPrefix), L(DATA_KEYS.LSP1UniversalReceiverDelegatePrefix), L(DATA_KEYS.LSP17ExtensionPrefix)];

function ownPermission(k: string, full: boolean): boolean {
  if (full) return classifyDataKey(`0x${k}` as Hex).admin;
  // a prefix needs its own permission when every key it can match does (it lies inside one of the key spaces)
  return OWN_PERMISSION_PREFIXES.some((p) => k.startsWith(p));
}

/**
 * Names a 32-byte data key, or a 1–32 byte AllowedERC725YDataKeys entry (a prefix: it allows every key that starts
 * with it). Matching order as in the mobile catalogue: exact key, array items, mapping, group prefix, other prefix.
 */
export function describeDataKey(keyOrPrefix: string): DataKeyInfo {
  const k = L(keyOrPrefix);
  const full = k.length === 64;
  const cls = full ? classifyDataKey(`0x${k}` as Hex).class : "data";
  const base = { class: cls as KeyClass, needsOwnPermission: ownPermission(k, full), wide: !full && k.length < 20 };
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
        const sel = `0x${rest.slice(0, 8)}`;
        const fn = KNOWN_EXTENSION_SELECTORS[sel];
        return { ...base, label: fn ? `the extension for the function ${fn.replace(/ \(.*$/, "")}` : "the extension for an unknown function", schemaName: m.name.replace("<bytes4>", sel), kind: "mapping", part: sel };
      }
      if (m.name.includes("<address>") && rest.length === 40) {
        const who = getAddress(`0x${rest}`);
        const subject = m.name.startsWith("AddressPermissions:") ? m.label.replace(/^a controller's/, `${shortAddress(who)}'s`).replace(/a controller may/, `${shortAddress(who)} may`) : `${m.label}: ${shortAddress(who)}`;
        return { ...base, label: subject, schemaName: m.name.replace("<address>", who.toLowerCase()), kind: "mapping", part: who };
      }
      return { ...base, label: m.label, schemaName: m.name, kind: full ? "mapping" : "prefix", part: `0x${rest}` };
    }
  }
  if (k === GROUP) return { ...base, label: "all controller permission keys", schemaName: "AddressPermissions:*", kind: "group-prefix", needsOwnPermission: true, wide: true };
  if (full) return { ...base, label: k.startsWith(GROUP) ? "a controller key the Key Manager does not recognise" : "data the skill doesn't know", kind: "unknown" };
  // any other prefix: say what it covers when it covers something known
  const covers = KNOWN_KEYS.filter((r) => L(r.key).startsWith(k)).map((r) => r.label);
  const unique = [...new Set(covers)];
  return { ...base, label: unique.length ? `${unique.slice(0, 2).join(", ")}${unique.length > 2 ? " and more" : ""}, and other data that starts the same way` : "data the skill doesn't know", kind: "prefix" };
}

/** An AllowedERC725YDataKeys entry in plain words (owner 2026-12-12: "Can only change these"). */
export function describeAllowedDataEntry(entry: string): { text: string; info: DataKeyInfo; noEffect: boolean } {
  const info = describeDataKey(entry);
  const noEffect = info.needsOwnPermission;
  return { text: `${info.label}${info.wide ? " (wide: it covers many keys)" : ""}${noEffect ? " (no effect: these keys need their own permission)" : ""}`, info, noEffect };
}

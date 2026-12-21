// Data keys by name, never hex (mobile "Known data keys" §3): every key of the catalogue is re-derived by hashing its
// name with the LSP2 rules, so a wrong constant cannot slip in (the lsp12-contracts .sol constants are the LSP4Creators
// values; they are never used).
import { describe, expect, it } from "vitest";
import { keccak256, toBytes } from "viem";
import { KNOWN_KEYS, describeAllowedDataEntry, describeDataKey } from "../../../src/explain/keys.ts";
import { DATA_KEYS, permissionsKey, allowedCallsKey, extensionKey, permissionsArrayIndexKey } from "../../../src/lsp/constants.ts";

const h = (s: string) => keccak256(toBytes(s)).slice(2);
/** LSP2: Singleton and Array = keccak256(name); Mapping = bytes10(keccak(first)) + 0000 (+ bytes20 of the second part); MappingWithGrouping = bytes6 + bytes4 + 0000. */
function derive(name: string): string {
  if (name === "AddressPermissions:*") return h("AddressPermissions").slice(0, 12);
  const parts = name.split(":");
  if (parts.length === 1) return h(name);
  const dynamic = (p: string) => /^<.*>$/.test(p);
  if (parts.length === 2) return h(parts[0]).slice(0, 20) + "0000" + (dynamic(parts[1]) ? "" : h(parts[1]).slice(0, 40));
  return h(parts[0]).slice(0, 12) + h(parts[1]).slice(0, 8) + "0000";
}

describe("the catalogue of known data keys", () => {
  it("every key equals the LSP2 derivation of its name", () => {
    for (const row of KNOWN_KEYS) {
      if (row.name === "SupportedStandards:<standard>") {
        expect(row.key.slice(2).toLowerCase(), row.name).toBe(h("SupportedStandards").slice(0, 20) + "0000");
        continue;
      }
      expect(row.key.slice(2).toLowerCase(), row.name).toBe(derive(row.name));
    }
  });

  it("LSP12 keys are the hashed names, not the LSP4Creators values of LSP12Constants.sol", () => {
    expect(DATA_KEYS["LSP12IssuedAssets[]"].toLowerCase()).toBe("0x" + h("LSP12IssuedAssets[]"));
    expect(DATA_KEYS["LSP12IssuedAssets[]"].toLowerCase()).not.toBe("0x" + h("LSP4Creators[]"));
  });
});

describe("describeDataKey", () => {
  const A = "0x1234567890abcdef1234567890abcdef12345678";
  it("names exact keys, array lengths and items, mappings with their address or function", () => {
    expect(describeDataKey(DATA_KEYS.LSP3Profile)).toMatchObject({ label: "your profile info (name, picture, links)", schemaName: "LSP3Profile", kind: "singleton", needsOwnPermission: false });
    expect(describeDataKey(DATA_KEYS["AddressPermissions[]"])).toMatchObject({ kind: "array-length", needsOwnPermission: true });
    expect(describeDataKey(permissionsArrayIndexKey(2))).toMatchObject({ label: "your list of controllers, entry 3", kind: "array-item", needsOwnPermission: true });
    expect(describeDataKey(permissionsKey(A))).toMatchObject({ label: "0x1234…5678's permissions", kind: "mapping", needsOwnPermission: true, class: "controller-permissions" });
    expect(describeDataKey(allowedCallsKey(A)).label).toBe("the contracts 0x1234…5678 may call");
    expect(describeDataKey(extensionKey("0x3a871cdd"))).toMatchObject({ label: "the extension for the function validateUserOp", needsOwnPermission: true, class: "extension" });
    expect(describeDataKey(DATA_KEYS.LSP1UniversalReceiverDelegate)).toMatchObject({ needsOwnPermission: true, class: "urd" });
    expect(describeDataKey("0x" + "ab".repeat(32))).toMatchObject({ label: "data the skill doesn't know", kind: "unknown" });
  });

  it("an AllowedERC725YDataKeys entry is a prefix: array items, mapping prefixes, wide and no-effect entries", () => {
    expect(describeDataKey(DATA_KEYS["LSP5ReceivedAssets[]"].slice(0, 34))).toMatchObject({ label: "your received assets list (its entries)", kind: "array-items" });
    expect(describeDataKey(DATA_KEYS.LSP5ReceivedAssetsMapPrefix)).toMatchObject({ label: "your received assets list (any address)", kind: "mapping-prefix" });
    // F9: SETDATA cannot write the LSP6, LSP1 and LSP17 key spaces, so an entry over them has no effect
    expect(describeAllowedDataEntry(DATA_KEYS.AddressPermissionsPermissionsPrefix)).toMatchObject({ noEffect: true });
    expect(describeAllowedDataEntry(DATA_KEYS.AddressPermissionsPrefix)).toMatchObject({ noEffect: true });
    expect(describeAllowedDataEntry(DATA_KEYS.LSP17ExtensionPrefix)).toMatchObject({ noEffect: true });
    expect(describeAllowedDataEntry(DATA_KEYS.LSP3Profile)).toMatchObject({ noEffect: false });
    // R4e: shorter than a mapping prefix (10 bytes) is wide, and says what it covers
    const wide = describeAllowedDataEntry(DATA_KEYS.LSP3Profile.slice(0, 10));
    expect(wide.info.wide).toBe(true);
    expect(wide.text).toMatch(/your profile info .*other data that starts the same way.*wide/);
  });
});

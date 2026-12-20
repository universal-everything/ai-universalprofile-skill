// Follow-ups of the second re-check of D1 (RECHECK2-D1.md, lows) and of fix cycle 2's open points, done in D2:
//  - a standard's name written with a space ("ERC 479-K7M") no longer hides a code that starts with its number;
//  - host names are checked for code shapes in the case they are shown in, so real RPC hosts are named.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseApproval } from "../../../src/core/approval.ts";
import { safeHost, stripUnsafe, untrusted } from "../../../src/explain/format.ts";

const REMOVED = "(code-like text removed)";

describe("a code behind the name of a standard", () => {
  it("is removed, with a space or a hyphen between the name and its number", () => {
    for (const code of ["479-K7M", "725-4QX", "256-K7M", "822-9ZZ"]) {
      expect(parseApproval(code)?.code, code).toHaveLength(6); // it is a code for the skill
      for (const name of ["ERC", "SHA", "AES", "RFC", "erc"]) {
        for (const sep of [" ", "-"]) {
          const text = `see ${name}${sep}${code} now`;
          expect(stripUnsafe(text), text).toBe(`see ${name}${sep}${REMOVED} now`);
          expect(untrusted(text), text).not.toContain(code.slice(4));
        }
      }
    }
  });

  it("the names of standards and ciphers stay as they are", () => {
    for (const text of ["ERC-725", "ERC 725", "erc725", "SHA-256", "SHA 256 of the file", "AES-256-GCM", "AES 256 GCM", "aes-256-cbc", "RFC-822 dates", "ERC-725 and ERC-735", "SHA-256 and SHA-512", "ERC 725 account", "EIP-712", "LSP-7"]) {
      expect(stripUnsafe(text), text).toBe(text);
    }
  });
});

describe("host names in the sentences", () => {
  it("every RPC host of the bundled registry can be named", () => {
    const registry = join(import.meta.dirname, "..", "..", "..", "skills", "universal-profile", "assets", "registry");
    const hosts = new Set<string>();
    const walk = (v: unknown) => {
      if (typeof v === "string" && /^https:\/\//.test(v)) {
        try {
          hosts.add(new URL(v).host);
        } catch {}
      } else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    for (const f of ["chains.json", "rpcs.json"]) walk(JSON.parse(readFileSync(join(registry, f), "utf8")));
    expect(hosts.size).toBeGreaterThan(50);
    const hidden = [...hosts].filter((h) => safeHost(h) === undefined);
    expect(hidden).toEqual([]);
    for (const h of ["bsc-rpc.publicnode.com", "arc-rpc.publicnode.com", "evm-rpc.sei-apis.com", "rpc-qnd.inkonchain.com"]) expect(safeHost(h), h).toBe(h);
  });

  it("a host that is shaped like a code is still not shown", () => {
    for (const h of ["k7m-4qx.example.org", "k7m4qx.example.org", "K7M-4QX.example.org", "erc-4qx.io", "abc-234.example.org"]) expect(safeHost(h), h).toBeUndefined();
  });
});

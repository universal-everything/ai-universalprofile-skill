// 2.0.0, WP4: doctor's key-binding and host-guard checks report what they see and never say "safe"; key rebind
// needs the human's KEYSTORE code and refuses stores that are not bound.
import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coerceArgs } from "../../../src/core/verbs.ts";
import { hostGuardCheck, keyBindingCheck } from "../../../src/signer/guard-checks.ts";
import { keyRebindVerb } from "../../../src/signer/verbs.ts";
import { catchErr, fakeContext } from "./helpers.ts";

const ADDR = "0x00000000000000000000000000000000000000a1" as const;

describe("doctor host-guard", () => {
  it("finds a Claude Code deny rule that names the state folder; otherwise says 'not checked', never 'safe'", () => {
    const user = mkdtempSync(join(tmpdir(), "up-guard-user-"));
    const cwd = mkdtempSync(join(tmpdir(), "up-guard-cwd-"));
    const home = join(user, ".universal-profile");
    const none = hostGuardCheck(home, cwd, user);
    expect(none.detail).toMatch(/^not checked/);
    expect(none.remedy).toMatch(/host-settings\.md/);
    mkdirSync(join(user, ".claude"));
    writeFileSync(join(user, ".claude", "settings.json"), JSON.stringify({ permissions: { deny: ["Read(~/.universal-profile/**)"] } }));
    const seen = hostGuardCheck(home, cwd, user);
    expect(seen.detail).toMatch(/deny rule names the state folder/);
    for (const c of [none, seen]) expect(`${c.detail} ${c.remedy ?? ""}`).not.toMatch(/\bsafe\b/i);
  });

  it("on Windows a rule matches with either path separator and in any letter case", () => {
    const user = mkdtempSync(join(tmpdir(), "up-guard-win-"));
    const cwd = mkdtempSync(join(tmpdir(), "up-guard-wcwd-"));
    mkdirSync(join(user, ".claude"));
    writeFileSync(join(user, ".claude", "settings.json"), JSON.stringify({ permissions: { deny: ["Read(~\\.Universal-Profile\\**)"] } }));
    const home = join(user, ".universal-profile");
    expect(hostGuardCheck(home, cwd, user, "win32").detail).toMatch(/deny rule names the state folder/);
    // elsewhere paths are compared as written
    expect(hostGuardCheck(home, cwd, user, "linux").detail).toMatch(/^not checked/);
  });
});

describe("doctor key-binding", () => {
  it("a plain key file cannot be bound; other stores without binding say so", async () => {
    expect((await keyBindingCheck({ version: 1, controller: { address: ADDR, backend: "protected-file", createdAt: "x" } }))!.detail).toMatch(/cannot be bound/);
    expect((await keyBindingCheck({ version: 1, controller: { address: ADDR, backend: "memory", createdAt: "x" } }))!.detail).toMatch(/not bound to the state folder in this version/);
    expect(await keyBindingCheck({ version: 1 })).toBeUndefined();
  });
});

describe("key rebind", () => {
  it("refuses a store that is not bound (a plain file: whoever can copy it has the key)", async () => {
    const home = mkdtempSync(join(tmpdir(), "up-rebind-"));
    const { ctx, consents } = fakeContext(home, { approval: "KEYSTORE ABC-DEF" }, { version: 1, controller: { address: ADDR, backend: "protected-file", createdAt: "x" } });
    const e = await catchErr(keyRebindVerb.run(ctx, coerceArgs(keyRebindVerb, {})));
    expect(e.code).toBe("NOT_SUPPORTED");
    expect(e.hint).toMatch(/plain key file cannot be bound/);
    expect(consents).toEqual([]);
  });
});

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
    expect((await keyBindingCheck({ version: 1, controller: { address: ADDR, backend: "protected-file", createdAt: "x" } }))[0].detail).toMatch(/cannot be bound/);
    expect((await keyBindingCheck({ version: 1, controller: { address: ADDR, backend: "memory", createdAt: "x" } }))[0].detail).toMatch(/not bound to the state folder in this version/);
    expect(await keyBindingCheck({ version: 1 })).toEqual([]);
    // per-chain keys are checked too
    const perChain = await keyBindingCheck({ version: 1, controller: { address: ADDR, backend: "memory", createdAt: "x" }, chainControllers: { "8453": { address: "0x00000000000000000000000000000000000000b2", backend: "protected-file", createdAt: "x" } } } as any);
    expect(perChain.map((c) => c.name)).toEqual(["key-binding", "key-binding:8453"]);
    expect(perChain[1].detail).toMatch(/on chain 8453 is a plain key file/);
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

  it("a keyring key bound to another folder without --from is refused before the human is asked for a code", async () => {
    const { LinuxSecretServiceBackend } = await import("../../../src/signer/linux-secret-service.ts");
    const { setBackendsForTests } = await import("../../../src/signer/index.ts");
    const { fakeRun, out } = await import("./helpers.ts");
    const run = fakeRun((cmd, args) => {
      if (cmd === "busctl") return { stdout: out(args.includes("NameHasOwner") ? "b true\n" : "b false\n") };
      if (args[0] === "lookup") return args.includes("up-home") ? { code: 1 } : { stdout: out("0x" + "11".repeat(32)) }; // bound, not here
      return { code: 1, stderr: "unexpected" };
    });
    const home = mkdtempSync(join(tmpdir(), "up-rebind-kr-"));
    setBackendsForTests([new LinuxSecretServiceBackend({ run, platform: "linux", env: { DBUS_SESSION_BUS_ADDRESS: "x" }, which: (n) => n, home: () => home })]);
    try {
      const { ctx, consents } = fakeContext(home, { approval: "KEYSTORE ABC-DEF" }, { version: 1, controller: { address: ADDR, backend: "linux-secret-service", createdAt: "x" } });
      const e = await catchErr(keyRebindVerb.run(ctx, coerceArgs(keyRebindVerb, {})));
      expect(e.code).toBe("BAD_ARGS");
      expect(e.hint).toMatch(/--from/);
      expect(consents).toEqual([]);
      // with --from the confirmation says that 1.1.x still loads a keyring key (only systemd-creds and DPAPI keys stop)
      const dry = fakeContext(home, { approval: "KEYSTORE ABC-DEF", dryRun: true }, { version: 1, controller: { address: ADDR, backend: "linux-secret-service", createdAt: "x" } });
      await keyRebindVerb.run(dry.ctx, coerceArgs(keyRebindVerb, { from: "/old/home" }));
      expect((dry.consents[0] as any).summary.note).toMatch(/1\.1\.x still loads it/);
      // doctor: a per-chain key bound elsewhere names its own address in the remedy
      const B2 = "0x00000000000000000000000000000000000000b2";
      const checks = await keyBindingCheck({ version: 1, chainControllers: { "8453": { address: B2, backend: "linux-secret-service", createdAt: "x" } } } as any);
      expect(checks[0]).toMatchObject({ name: "key-binding:8453", ok: false });
      expect(checks[0].remedy).toMatch(new RegExp(`up key rebind ${B2}$`));
    } finally {
      setBackendsForTests();
    }
  });
});


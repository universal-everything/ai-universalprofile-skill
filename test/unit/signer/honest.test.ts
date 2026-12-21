// 2.0.0, WP4 F10-F12: one honest sentence per key store (Mythos report 3.3), the TPM probe that decides whether a disk
// copy holds everything needed, and environment detection that starts helpers only from the system folders.
import { describe, expect, it } from "vitest";
import { detectEnvironment } from "../../../src/signer/env.ts";
import { internalBackend, plainProtection } from "../../../src/signer/index.ts";
import { LinuxSystemdCredsBackend, parseHasTpm2 } from "../../../src/signer/linux-systemd-creds.ts";
import type { RunFn } from "../../../src/signer/proc.ts";

const ok = (stdout: string, code = 0) => ({ code, stdout: Buffer.from(stdout), stderr: "" });

describe("F12: one honest sentence per store", () => {
  it.each([
    ["macos-keychain", "My key is encrypted with your Mac login. Other people and a stolen Mac can't read it. Programs running under your account, including my own terminal, could."],
    ["linux-systemd-creds", "My key is encrypted and tied to this user and this machine. Programs running as this user, including my own terminal, could still ask the system to open it."],
    ["linux-secret-service", "My key is in your desktop keyring, encrypted with your login. Any program in your session can read it while you are logged in."],
    ["windows-dpapi", "My key is encrypted by Windows for your account. Other people can't read it. Programs running under your account, including my own tools, could."],
    ["wsl-dpapi", "My key is encrypted by Windows for your account. Other people can't read it. Programs running under your account, including my own tools, could."],
    ["protected-file", "My key is a plain file that only this user can read. It is not encrypted. Anyone or anything that can read this user's files, including me, a backup or a disk snapshot, can copy it."],
    ["vm-protected-file", "My key is a plain file on this cloud computer. Other people can't reach it. I can, because I sign with it: so the real limits are what my profile holds and what it is allowed to do."],
  ])("%s", (id, sentence) => {
    expect(plainProtection(internalBackend(id).protectionInfo())).toBe(sentence);
  });

  it("systemd-creds without a TPM2 chip says a disk copy is enough to open the key; with one it does not", () => {
    const p = internalBackend("linux-systemd-creds").protectionInfo();
    expect(plainProtection(p, { tpm2: "no" })).toMatch(/no security chip, so a full copy of its disk contains everything needed to open it\.$/);
    expect(plainProtection(p, { tpm2: "partial" })).toMatch(/no security chip/);
    expect(plainProtection(p, { tpm2: "yes" })).not.toMatch(/security chip/);
    expect(plainProtection(p, { tpm2: null })).not.toMatch(/security chip/);
  });
});

describe("F11: systemd-creds has-tpm2", () => {
  it("parses yes / no / partial from the first line", () => {
    expect(parseHasTpm2("yes\n+firmware\n+driver\n")).toBe("yes");
    expect(parseHasTpm2("no\n-firmware\n")).toBe("no");
    expect(parseHasTpm2("partial\n+firmware\n-driver\n")).toBe("partial");
    expect(parseHasTpm2("")).toBeNull();
    expect(parseHasTpm2("maybe")).toBeNull();
  });

  it("runs the system binary (a non-zero exit still reports the state)", async () => {
    const calls: string[][] = [];
    const run: RunFn = async (cmd, args) => (calls.push([cmd, ...args]), ok("no\n-firmware\n", 1));
    const b = new LinuxSystemdCredsBackend({ run, platform: "linux", which: (n) => `/usr/bin/${n}` });
    expect(await b.tpm2()).toBe("no");
    expect(calls).toEqual([["/usr/bin/systemd-creds", "has-tpm2"]]);
    expect(await new LinuxSystemdCredsBackend({ run, platform: "darwin" }).tpm2()).toBeNull();
    expect(await new LinuxSystemdCredsBackend({ run, platform: "linux", which: () => null }).tpm2()).toBeNull();
  });
});

describe("F10: environment detection starts helpers from the system folders only", () => {
  it("systemd-detect-virt and systemd-creds by absolute path; absent there, they are not run (no $PATH lookup)", async () => {
    const calls: string[] = [];
    const run: RunFn = async (cmd) => (calls.push(cmd), cmd.endsWith("systemd-creds") ? ok("systemd 257 (257.4)\n") : ok("kvm\n"));
    const env = await detectEnvironment({ platform: "linux", env: {}, readFile: () => null, exists: (p) => p === "/usr/bin/systemd-detect-virt" || p === "/usr/bin/systemd-creds", run });
    expect(calls.sort()).toEqual(["/usr/bin/systemd-creds", "/usr/bin/systemd-detect-virt"]);
    expect(env).toMatchObject({ vm: "kvm", systemdVersion: 257 });
    calls.length = 0;
    const none = await detectEnvironment({ platform: "linux", env: {}, readFile: () => null, exists: () => false, run });
    expect(calls).toEqual([]);
    expect(none).toMatchObject({ vm: null, systemdVersion: null });
  });
});

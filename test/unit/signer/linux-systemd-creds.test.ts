import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFile, stat } from "node:fs/promises";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { recoverMessageAddress } from "viem";
import { LinuxSystemdCredsBackend, boundCredentialName, credentialName, homeBinding } from "../../../src/signer/linux-systemd-creds.ts";
import { keyBinding, rebindKey } from "../../../src/signer/binding-run.ts";
import { catchErr, enoent, errorText, fakeRun, out, tempHome } from "./helpers.ts";

/** Fake systemd-creds: "encrypts" as ENC|<name>|base64(plaintext); decrypt checks the name binding. */
function fakeCreds(opts: { version?: string; failEncrypt?: boolean; failDecrypt?: string } = {}) {
  return fakeRun((cmd, args, input) => {
    expect(cmd).toBe("systemd-creds");
    if (args[0] === "--version") return { stdout: out(opts.version ?? "systemd 257 (257.4-1)\n+PAM +AUDIT\n") };
    const name = args.find((a) => a.startsWith("--name="))!.slice(7);
    if (args[0] === "encrypt") {
      if (opts.failEncrypt) return { code: 1, stderr: "Failed to connect to io.systemd.Credentials: No such file or directory" };
      return { stdout: out(`ENC|${name}|${Buffer.from(input).toString("base64")}`) };
    }
    if (args[0] === "decrypt") {
      if (opts.failDecrypt) return { code: 1, stderr: opts.failDecrypt };
      const [tag, n, b64] = input.split("|");
      // an empty --name= turns the name check off (as systemd-creds does); any other name must match the embedded one
      if (tag !== "ENC" || (name !== "" && n !== name)) return { code: 1, stderr: "Embedded credential name does not match" };
      return { stdout: Buffer.from(b64, "base64") };
    }
    return { code: 1, stderr: "unexpected" };
  });
}

let home: Awaited<ReturnType<typeof tempHome>>;
beforeEach(async () => {
  home = await tempHome();
});
afterEach(async () => home.cleanup());

describe("linux-systemd-creds (mocked)", () => {
  const make = (run: ReturnType<typeof fakeRun>, at = home.dir) => new LinuxSystemdCredsBackend({ run, platform: "linux", dir: () => join(home.dir, "keys"), which: (n) => n, home: () => at });

  it("encrypts over stdin with --user --with-key=auto and a name binding; key never in argv; 0600 blob", async () => {
    const run = fakeCreds();
    const b = make(run);
    const address = await b.create();
    const enc = run.calls.find((c) => c.args[0] === "encrypt")!;
    // 2.0.0 (F7): the name carries a hash of this state folder's real path, never the path itself
    expect(enc.args).toEqual(["encrypt", "--user", "--with-key=auto", `--name=${boundCredentialName(address.toLowerCase(), home.dir)}`, "-", "-"]);
    expect(boundCredentialName(address.toLowerCase(), home.dir)).toMatch(new RegExp(`^${credentialName(address.toLowerCase())}-[0-9a-f]{16}$`));
    expect(enc.input).toMatch(/^0x[0-9a-f]{64}$/);
    const key = enc.input;
    for (const c of run.calls) {
      expect(c.args.join(" ")).not.toContain(key.slice(2));
      expect(c.args.join(" ")).not.toMatch(/with-key=null/);
    }
    const file = join(home.dir, "keys", `${address.toLowerCase()}.cred`);
    expect((await readFile(file, "utf8")).startsWith("ENC|")).toBe(true);
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);

    const dec = run.calls.filter((c) => c.args[0] === "decrypt");
    expect(dec[0].args).toEqual(["decrypt", "--user", `--name=${boundCredentialName(address.toLowerCase(), home.dir)}`, "-", "-"]);

    const signer = await b.load(address);
    expect(await recoverMessageAddress({ message: "s", signature: await signer.signMessage("s") })).toBe(address);
    expect(signer.protection).toMatchObject({ level: "os-keychain", encryptedAtRest: true });
    expect(await b.has(address)).toBe(true);
    await b.remove(address);
    expect(await b.has(address)).toBe(false);
  });

  it("maps decrypt failure to SIGNER_LOCKED (fail closed) and scrubs stderr", async () => {
    const good = fakeCreds();
    const address = await make(good).create();
    const leaky = "0x" + "ab".repeat(32);
    const e = await catchErr(make(fakeCreds({ failDecrypt: `Failed to decrypt credential ${leaky}: Bad message` })).load(address));
    expect(e.code).toBe("SIGNER_LOCKED");
    expect(errorText(e)).not.toContain("ab".repeat(32));
    expect(e.hint).toMatch(/restore the key from its backup/);
    expect(e.hint).not.toMatch(/rotat/);
  });

  it("maps encrypt failure to SIGNER_BACKEND_UNAVAILABLE and missing credential to NO_SIGNER", async () => {
    expect((await catchErr(make(fakeCreds({ failEncrypt: true })).create())).code).toBe("SIGNER_BACKEND_UNAVAILABLE");
    expect((await catchErr(make(fakeCreds()).load("0x70997970C51812dc3A010C7d01b50e0d17dc79C8"))).code).toBe("NO_SIGNER");
  });

  it("probe: needs Linux, the binary, systemd >= 256 and a working canary round trip", async () => {
    expect((await new LinuxSystemdCredsBackend({ platform: "darwin" }).probe()).available).toBe(false);
    expect((await make(fakeRun((c) => enoent(c))).probe()).reason).toMatch(/not installed/);
    // a temporary folder, never the real HOME (the default dir is ~/.universal-profile/keys)
    const notInSystemDirs = new LinuxSystemdCredsBackend({ run: fakeCreds(), platform: "linux", which: () => null, dir: () => join(home.dir, "keys"), home: () => home.dir });
    expect((await notInSystemDirs.probe()).available).toBe(false);
    expect((await catchErr(notInSystemDirs.create())).code).toBe("SIGNER_BACKEND_UNAVAILABLE");
    // the helper is checked before any folder is made
    expect(readdirSync(home.dir)).not.toContain("keys");
    const old = await make(fakeCreds({ version: "systemd 255 (255.4-1ubuntu8)\n" })).probe();
    expect(old.available).toBe(false);
    expect(old.reason).toMatch(/255.*256/);
    const broken = await make(fakeCreds({ failEncrypt: true })).probe();
    expect(broken.available).toBe(false);
    expect(broken.reason).toMatch(/systemd-creds.socket/);
    const badDecrypt = await make(fakeCreds({ failDecrypt: "nope" })).probe();
    expect(badDecrypt.available).toBe(false);
    const run = fakeCreds();
    const ok = await make(run).probe();
    expect(ok).toMatchObject({ available: true, unattended: true, level: "os-keychain" });
    expect(run.calls.map((c) => c.args[0])).toEqual(["--version", "encrypt", "decrypt"]);
  });

  it("F7: a credential copied into another state folder is refused (KEY_BOUND_ELSEWHERE); key rebind moves it; the payload is unchanged", async () => {
    const run = fakeCreds();
    const { mkdtempSync, copyFileSync, mkdirSync, existsSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const a = make(run);
    const address = await a.create();
    const id = address.toLowerCase();
    const key = run.calls.find((c) => c.args[0] === "encrypt")!.input;
    expect(await keyBinding(a, id)).toBe("bound");
    // the agent points UP_HOME at a second folder holding a copy of the credential file
    const other = mkdtempSync(join(tmpdir(), "up-f7-"));
    mkdirSync(join(other, "keys"));
    copyFileSync(join(home.dir, "keys", `${id}.cred`), join(other, "keys", `${id}.cred`));
    const b = new LinuxSystemdCredsBackend({ run, platform: "linux", dir: () => join(other, "keys"), which: (n) => n, home: () => other });
    const e = await catchErr(b.load(address));
    expect(e.code).toBe("KEY_BOUND_ELSEWHERE");
    expect(e.hint).toMatch(/key rebind/);
    expect(errorText(e)).not.toContain(key.slice(2));
    expect(await keyBinding(b, id)).toBe("elsewhere");
    // rebind (the verb asks the human's KEYSTORE code first): loads there, no longer in the first folder; the old file is kept
    expect(await rebindKey(b, id)).toEqual({ from: "elsewhere" });
    const reloaded = await b.load(address);
    expect(reloaded.address).toBe(address);
    expect(await b.exportPrivateKey(address)).toBe(key); // the key payload is byte-identical
    expect(readdirSync(join(other, "keys")).some((f) => f.endsWith(".bak"))).toBe(true);
    expect((await readFile(join(other, "keys", `${id}.cred`), "utf8")).split("|")[1]).toBe(boundCredentialName(id, other));
    expect(existsSync(join(home.dir, "keys", `${id}.cred`))).toBe(true);
  });

  it("F7: a 1.x credential (unbound name) still loads and stays unbound until key rebind binds it", async () => {
    const run = fakeCreds();
    const { writeFileSync, mkdirSync } = await import("node:fs");
    const key = "0x" + "11".repeat(32);
    const { addressOf } = await import("../../../src/signer/local-signer.ts");
    const id = addressOf(key as any).toLowerCase();
    mkdirSync(join(home.dir, "keys"), { recursive: true });
    writeFileSync(join(home.dir, "keys", `${id}.cred`), `ENC|${credentialName(id)}|${Buffer.from(key).toString("base64")}`);
    const b = make(run);
    expect(await keyBinding(b, id)).toBe("unbound");
    expect(await b.exportPrivateKey(id as any)).toBe(key);
    expect(await rebindKey(b, id)).toEqual({ from: "unbound" });
    expect(await keyBinding(b, id)).toBe("bound");
    expect(await b.exportPrivateKey(id as any)).toBe(key);
  });

  it("F7 details: the folder hash ignores ./, a trailing / and folders that do not exist yet; a new key in a folder not made yet loads back; rebind never binds another address's key", async () => {
    const { mkdirSync, writeFileSync, symlinkSync } = await import("node:fs");
    const { relative } = await import("node:path");
    const missing = join(home.dir, "not-yet", "state");
    expect(homeBinding(`${missing}/`)).toBe(homeBinding(missing));
    expect(homeBinding(relative(process.cwd(), missing))).toBe(homeBinding(missing));
    if (process.platform !== "win32") {
      // a symlinked parent of a folder that does not exist: the real path counts
      mkdirSync(join(home.dir, "real"));
      symlinkSync(join(home.dir, "real"), join(home.dir, "link"));
      expect(homeBinding(join(home.dir, "link", "x"))).toBe(homeBinding(join(home.dir, "real", "x")));
    }
    // store into a state folder that is created only by the store itself (ensureDir first): reads back, bound
    const run = fakeCreds();
    const fresh = join(home.dir, "fresh-home");
    const b = new LinuxSystemdCredsBackend({ run, platform: "linux", dir: () => join(fresh, "keys"), which: (n) => n, home: () => fresh });
    const address = await b.create();
    expect(await keyBinding(b, address.toLowerCase())).toBe("bound");
    // a credential file renamed to another address is not rebound (nothing written)
    const other = "0x" + "22".repeat(32);
    const { addressOf } = await import("../../../src/signer/local-signer.ts");
    const victim = addressOf(("0x" + "33".repeat(32)) as any).toLowerCase();
    mkdirSync(join(home.dir, "keys"), { recursive: true });
    const swapped = `ENC|${credentialName(victim)}|${Buffer.from(other).toString("base64")}`;
    writeFileSync(join(home.dir, "keys", `${victim}.cred`), swapped);
    const e = await catchErr(rebindKey(make(run), victim));
    expect(e.code).toBe("SIGNER_LOCKED");
    expect(e.message).toMatch(/different address/);
    expect(await readFile(join(home.dir, "keys", `${victim}.cred`), "utf8")).toBe(swapped);
  });

  it("F7: when systemd does not open a credential with the empty name, key rebind --from <old folder> still moves it", async () => {
    const strict = fakeRun((cmd, args, input) => {
      const name = args.find((a) => a.startsWith("--name="))!.slice(7);
      if (args[0] === "encrypt") return { stdout: out(`ENC|${name}|${Buffer.from(input).toString("base64")}`) };
      const [, n, b64] = input.split("|");
      if (n !== name) return { code: 1, stderr: "Embedded credential name does not match" }; // "" is checked too
      return { stdout: Buffer.from(b64, "base64") };
    });
    const { mkdtempSync, copyFileSync, mkdirSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const address = await make(strict).create();
    const id = address.toLowerCase();
    const other = mkdtempSync(join(tmpdir(), "up-f7-strict-"));
    mkdirSync(join(other, "keys"));
    copyFileSync(join(home.dir, "keys", `${id}.cred`), join(other, "keys", `${id}.cred`));
    const b = new LinuxSystemdCredsBackend({ run: strict, platform: "linux", dir: () => join(other, "keys"), which: (n) => n, home: () => other });
    const e = await catchErr(rebindKey(b, id));
    expect(e.code).toBe("SIGNER_LOCKED");
    expect(e.hint).toMatch(/--from/);
    expect(await rebindKey(b, id, home.dir)).toEqual({ from: "elsewhere" });
    expect((await b.load(address)).address).toBe(address);
  });
});

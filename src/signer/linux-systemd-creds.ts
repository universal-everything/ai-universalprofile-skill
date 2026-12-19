// L1 — `systemd-creds --user` (systemd >= 256).
//   encrypt: hex key on stdin → `systemd-creds encrypt --user --with-key=auto --name=up-signer-<addr>-<home> - -`
//            → ciphertext on stdout → written atomically to <UP_HOME>/keys/<addr>.cred (0600)
//   decrypt: ciphertext on stdin → `systemd-creds decrypt --user --name=up-signer-<addr>-<home> - -` → hex on stdout
// 2.0 (F7): <home> hashes the real path of UP_HOME; systemd checks the embedded name, so a copy in another folder does
// not open (KEY_BOUND_ELSEWHERE; key rebind). 1.x names (no <home>) still load. 2.0-bound keys do not load in 1.1.x.
// The credential is AES-256-GCM under the root-only host key and/or TPM2 and
// bound to this UID + machine; the unprivileged process goes through the
// systemd-creds.socket Varlink service. Works unattended after reboot,
// including lingering user services with no login session.
import { readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { UpError } from "../core/errors.ts";
import { ensureDir, paths, upHome, writeFileAtomic } from "../core/home.ts";
import type { BackendProbe, Hex, ProtectionInfo } from "../core/types.ts";
import { KeyBackend, missingKeyHint, probeResult } from "./base.ts";
import { registerSecret } from "../core/secret-guard.ts";
import { parseSystemdVersion } from "./env.ts";
import { resolveSystemBinary, runProcess, stderrSummary, type RunFn, type RunResult, type WhichFn } from "./proc.ts";

export const SYSTEMD_CREDS_BIN = "systemd-creds";
export const MIN_SYSTEMD_VERSION = 256;

export interface SystemdCredsOptions {
  run?: RunFn;
  platform?: NodeJS.Platform;
  dir?: () => string;
  timeoutMs?: number;
  /** Binary resolver (default: system directories only, never $PATH). */
  which?: WhichFn;
  /** The state folder the keys are bound to (default: UP_HOME). */
  home?: () => string;
}

export type Tpm2State = "yes" | "no" | "partial";

/** The first line of `systemd-creds has-tpm2`: yes, no or partial (null when it says something else). */
export function parseHasTpm2(stdout: string): Tpm2State | null {
  const first = stdout.trim().split("\n")[0]?.trim().toLowerCase();
  return first === "yes" || first === "no" || first === "partial" ? first : null;
}

/** The name a 1.x credential carries (unbound). */
export function credentialName(id: string): string {
  return `up-signer-${id}`;
}

/** A short hash of the real path of a state folder (never the path itself: a credential name holds no "/"). */
export function homeBinding(home: string): string {
  let real = home;
  try {
    real = realpathSync(home);
  } catch {}
  return createHash("sha256").update(`up-home\0${real}`).digest("hex").slice(0, 16);
}

/** The name a 2.0 credential carries: bound to the state folder at `home`. */
export function boundCredentialName(id: string, home: string): string {
  return `${credentialName(id)}-${homeBinding(home)}`;
}

export class LinuxSystemdCredsBackend extends KeyBackend {
  readonly id = "linux-systemd-creds";
  readonly label = "systemd-creds (user-scoped, host key/TPM2)";
  private readonly run: RunFn;
  private readonly platform: NodeJS.Platform;
  private readonly dirFn: () => string;
  private readonly timeoutMs: number;
  private readonly which: WhichFn;
  private readonly homeFn: () => string;

  constructor(opts: SystemdCredsOptions = {}) {
    super();
    this.homeFn = opts.home ?? upHome;
    this.which = opts.which ?? ((n) => resolveSystemBinary(n));
    this.run = opts.run ?? runProcess;
    this.platform = opts.platform ?? process.platform;
    this.dirFn = opts.dir ?? (() => paths.keys(upHome()));
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  protectionInfo(): ProtectionInfo {
    return {
      backend: this.id,
      level: "os-keychain",
      unattended: true,
      encryptedAtRest: true,
      notes: [
        "encrypted by systemd-creds (AES-256-GCM with the host key and/or TPM2), bound to this user and machine",
        "works unattended after reboot, including lingering services; a copy of the file is useless on another machine",
        "programs running as your user can still ask systemd to decrypt it — keep the controller's on-chain permissions minimal",
      ],
    };
  }

  async probe(): Promise<BackendProbe> {
    const level = "os-keychain" as const;
    if (this.platform !== "linux") return probeResult(this, level, false, "only available on Linux");
    const bin = this.which(SYSTEMD_CREDS_BIN);
    if (!bin) return probeResult(this, level, false, "systemd-creds not installed (needs systemd >= 256, e.g. Debian 13 / Ubuntu 26.04)");
    const v = await this.run(bin, ["--version"], { timeoutMs: 10_000 });
    if (v.error || v.code !== 0) return probeResult(this, level, false, "systemd-creds not installed (needs systemd >= 256, e.g. Debian 13 / Ubuntu 26.04)");
    const version = parseSystemdVersion(v.stdout.toString("utf8"));
    if (version === null) return probeResult(this, level, false, "could not determine the systemd version");
    if (version < MIN_SYSTEMD_VERSION) return probeResult(this, level, false, `systemd ${version} is too old for user-scoped credentials (needs >= ${MIN_SYSTEMD_VERSION})`);
    // Canary round trip: proves the Varlink service (systemd-creds.socket) and key material are usable.
    const canary = randomBytes(16).toString("hex");
    const name = "up-signer-probe";
    const enc = await this.run(bin, ["encrypt", "--user", "--with-key=auto", `--name=${name}`, "-", "-"], { input: canary, timeoutMs: this.timeoutMs });
    if (enc.error || enc.code !== 0 || enc.stdout.length === 0) {
      return probeResult(this, level, false, `systemd ${version}: user-scoped encryption failed (${stderrSummary(enc, [canary]) || enc.error?.message || `exit ${enc.code}`}); is systemd-creds.socket available?`);
    }
    const dec = await this.run(bin, ["decrypt", "--user", `--name=${name}`, "-", "-"], { input: enc.stdout, timeoutMs: this.timeoutMs });
    if (dec.error || dec.code !== 0 || dec.stdout.toString("utf8").trim() !== canary) {
      return probeResult(this, level, false, `systemd ${version}: canary decryption failed (${stderrSummary(dec, [canary]) || dec.error?.message || `exit ${dec.code}`})`);
    }
    return probeResult(this, level, true, `systemd ${version}: user-scoped credential encryption works (canary round trip ok)`);
  }

  /** F11: a TPM2 chip? Without one a full disk copy holds everything needed to decrypt. Null: unknown. */
  async tpm2(): Promise<Tpm2State | null> {
    if (this.platform !== "linux") return null;
    const bin = this.which(SYSTEMD_CREDS_BIN);
    if (!bin) return null;
    const r = await this.run(bin, ["has-tpm2"], { timeoutMs: 10_000 });
    return r.error ? null : parseHasTpm2(r.stdout.toString("utf8")); // a non-zero exit only means "not fully"
  }

  private file(id: string): string {
    return join(this.dirFn(), `${id}.cred`);
  }

  protected async storeSecret(id: string, privateKey: Hex): Promise<void> {
    this.assertPlatform();
    const f = this.file(id);
    if (existsSync(f)) throw new UpError("INTERNAL", `a credential file for ${id} already exists; refusing to overwrite it`);
    const r = await this.run(this.bin(), ["encrypt", "--user", "--with-key=auto", `--name=${boundCredentialName(id, this.homeFn())}`, "-", "-"], { input: privateKey, timeoutMs: this.timeoutMs });
    if (r.error || r.code !== 0 || r.stdout.length === 0) throw this.mapError(r, "encrypt", [privateKey]);
    await ensureDir(this.dirFn(), 0o700);
    await writeFileAtomic(f, r.stdout, 0o600);
  }

  private decrypt(blob: Buffer, name: string): Promise<RunResult> {
    return this.run(this.bin(), ["decrypt", "--user", `--name=${name}`, "-", "-"], { input: blob, timeoutMs: this.timeoutMs });
  }

  /** Opens bound to this folder, only with the 1.x name, or only for another folder; throws when it does not open. */
  async binding(id: string): Promise<"bound" | "unbound" | "elsewhere"> {
    const blob = await this.blob(id);
    const opens = async (name: string) => {
      const r = await this.decrypt(blob, name);
      return !r.error && r.code === 0;
    };
    if (await opens(boundCredentialName(id, this.homeFn()))) return "bound";
    if (await opens(credentialName(id))) return "unbound";
    const any = await this.decrypt(blob, "");
    if (!any.error && any.code === 0) return "elsewhere";
    throw this.mapError(any, "decrypt");
  }

  /** key rebind: re-encrypt for this folder's name (same key; the old file is kept as .bak). */
  async rebind(id: string, fromHome?: string): Promise<{ from: "unbound" | "elsewhere" | "bound" }> {
    this.assertPlatform();
    const blob = await this.blob(id);
    const names = [boundCredentialName(id, this.homeFn()), credentialName(id), ...(fromHome ? [boundCredentialName(id, fromHome)] : []), ""];
    for (const [i, name] of names.entries()) {
      const r = await this.decrypt(blob, name);
      if (r.error || r.code !== 0) continue;
      if (i === 0) return { from: "bound" };
      const key = r.stdout.toString("utf8").trim();
      registerSecret(key);
      const enc = await this.run(this.bin(), ["encrypt", "--user", "--with-key=auto", `--name=${boundCredentialName(id, this.homeFn())}`, "-", "-"], { input: key, timeoutMs: this.timeoutMs });
      if (enc.error || enc.code !== 0 || enc.stdout.length === 0) throw this.mapError(enc, "encrypt", [key]);
      const check = await this.decrypt(enc.stdout, boundCredentialName(id, this.homeFn()));
      if (check.error || check.code !== 0 || check.stdout.toString("utf8").trim() !== key) throw new UpError("SIGNER_LOCKED", "the rebound credential did not read back; nothing was changed");
      const f = this.file(id);
      await writeFileAtomic(`${f}.${i === 1 ? "unbound" : homeBinding(fromHome ?? "elsewhere")}.bak`, blob, 0o600);
      await writeFileAtomic(f, enc.stdout, 0o600);
      return { from: i === 1 ? "unbound" : "elsewhere" };
    }
    throw new UpError("SIGNER_LOCKED", `the credential for ${id} does not open on this machine for any known folder`, { hint: "pass --from <the state folder it was made in>; or restore the key from its backup" });
  }

  private async blob(id: string): Promise<Buffer> {
    this.assertPlatform();
    try {
      return await readFile(this.file(id));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new UpError("NO_SIGNER", `no systemd credential for ${id} in ${this.dirFn()}`, { hint: missingKeyHint("its systemd credential file") });
      throw new UpError("SIGNER_LOCKED", `cannot read the credential file for ${id} (${(e as NodeJS.ErrnoException).code ?? "error"})`);
    }
  }

  protected async readSecret(id: string): Promise<string> {
    const blob = await this.blob(id);
    const r = await this.decrypt(blob, boundCredentialName(id, this.homeFn()));
    if (!r.error && r.code === 0) return r.stdout.toString("utf8").trim();
    if (r.error) throw this.mapError(r, "decrypt");
    const legacy = await this.decrypt(blob, credentialName(id));
    if (!legacy.error && legacy.code === 0) return legacy.stdout.toString("utf8").trim();
    const any = await this.decrypt(blob, "");
    if (!any.error && any.code === 0) {
      registerSecret(any.stdout.toString("utf8").trim()); // only to tell the cases apart; never used
      throw new UpError("KEY_BOUND_ELSEWHERE", `the key ${id} is bound to another state folder, not to ${this.homeFn()}; it is not used from here`, {
        hint: "use the state folder the key was made in (UP_HOME); if this folder really is its new home (it was moved), the human approves: up key rebind (KEYSTORE code)",
      });
    }
    throw this.mapError(r, "decrypt");
  }

  protected async deleteSecret(id: string): Promise<void> {
    await rm(this.file(id), { force: true });
  }

  protected async hasSecret(id: string): Promise<boolean> {
    return existsSync(this.file(id));
  }

  private assertPlatform(): void {
    if (this.platform !== "linux") throw new UpError("SIGNER_BACKEND_UNAVAILABLE", "the linux-systemd-creds backend only works on Linux", { hint: "run: up key backend" });
  }

  private bin(): string {
    const b = this.which(SYSTEMD_CREDS_BIN);
    if (!b) throw new UpError("SIGNER_BACKEND_UNAVAILABLE", "systemd-creds not found in the system directories", { hint: "run: up key backend" });
    return b;
  }

  private mapError(r: RunResult, action: "encrypt" | "decrypt", secrets: string[] = []): UpError {
    const detail = stderrSummary(r, secrets) || r.error?.message || `exit ${r.code}`;
    if (r.error?.code === "ENOENT") return new UpError("SIGNER_BACKEND_UNAVAILABLE", "systemd-creds not found", { hint: "run: up key backend" });
    if (r.error?.code === "TIMEOUT") return new UpError("SIGNER_LOCKED", `systemd-creds did not answer (${action})`, { hint: "check that systemd-creds.socket is running: systemctl status systemd-creds.socket" });
    if (action === "encrypt") return new UpError("SIGNER_BACKEND_UNAVAILABLE", `systemd-creds could not encrypt the key (${detail})`, { hint: "run: up key backend" });
    return new UpError("SIGNER_LOCKED", `systemd-creds could not decrypt the controller key (${detail})`, {
      hint: "the credential is bound to this user, machine and host key/TPM; if those changed it cannot be read here: restore the key from its backup (up key backup file), or a co-owner or admin wallet adds a new additional key for the agent on each network (the old key stays listed, never deleted)",
    });
  }
}

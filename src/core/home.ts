// State directory handling. $UP_HOME (default ~/.universal-profile) is created
// 0700; every file is written atomically (temp + rename) with mode 0600.
// Never store key material here except through a signer backend that encrypts
// it or the owner-approved protected-file backend.
import { appendFile, copyFile, link, mkdir, open, readFile, rename, rm, writeFile, chmod, stat, lstat, realpath } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { UpError } from "./errors.ts";

export function upHome(): string {
  return process.env.UP_HOME && process.env.UP_HOME.trim() !== "" ? process.env.UP_HOME : join(homedir(), ".universal-profile");
}

export async function ensureDir(dir: string, mode = 0o700): Promise<void> {
  await mkdir(dir, { recursive: true, mode });
  if (process.platform !== "win32") {
    try {
      const s = await stat(dir);
      if ((s.mode & 0o777) !== mode) await chmod(dir, mode);
    } catch {}
  }
}

export async function writeFileAtomic(file: string, data: string | Uint8Array, mode = 0o600): Promise<void> {
  await ensureDir(dirname(file));
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(tmp, data, { mode });
  if (process.platform !== "win32") await chmod(tmp, mode);
  await rename(tmp, file);
}

export async function readJson<T>(file: string, fallback: T): Promise<T> {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  const { toJson } = await import("./json.ts");
  const text = toJson(value) + "\n";
  (await import("./secret-guard.ts")).assertNothingSecretToWrite(text);
  await writeFileAtomic(file, text);
}

/**
 * Reads a state file that must never be silently replaced (config.json, keys/candidates.json):
 * a missing file gives `fallback`; an unreadable file or invalid JSON throws, so nothing is
 * written over a file that could still hold the agent's key inventory.
 */
export async function readJsonStrict<T>(file: string, fallback: T): Promise<T> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    const { UpError } = await import("./errors.ts");
    throw new UpError("INTERNAL", `cannot read ${file} (${(e as NodeJS.ErrnoException).code ?? "error"}); nothing was changed`, { hint: `fix its permissions or restore it (a previous copy may be at ${file}.bak)` });
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    const { UpError } = await import("./errors.ts");
    throw new UpError("INTERNAL", `${file} is not valid JSON; nothing was changed and it will not be overwritten`, { hint: `repair it or restore it (a previous copy may be at ${file}.bak); never delete it: it lists the agent's keys` });
  }
}

/**
 * writeJson that first keeps the current file as `<file>.bak` (0600) — but only when the current
 * file parses and has the expected shape (`valid`); a damaged current file never replaces a good .bak.
 */
export async function writeJsonWithBackup(file: string, value: unknown, valid: (v: unknown) => boolean = () => true): Promise<void> {
  if (existsSync(file)) {
    let good = false;
    try {
      good = valid(JSON.parse(await readFile(file, "utf8")));
    } catch {}
    if (good) {
      await copyFile(file, `${file}.bak`);
      if (process.platform !== "win32") await chmod(`${file}.bak`, 0o600).catch(() => {});
    }
  }
  await writeJson(file, value);
}

/** A JSON object (not null, not an array): the expected top-level shape of config.json. */
export function isJsonObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Appends one line to an append-only log file (0600); the file is never rewritten. If an earlier
 * append was interrupted (no trailing newline), a newline is written first so the partial line
 * stays on its own and never swallows this record.
 */
export async function appendLine(file: string, line: string): Promise<void> {
  (await import("./secret-guard.ts")).assertNothingSecretToWrite(line);
  await ensureDir(dirname(file));
  let prefix = "";
  try {
    const fh = await open(file, "r");
    try {
      const { size } = await fh.stat();
      if (size > 0) {
        const b = Buffer.alloc(1);
        await fh.read(b, 0, 1, size - 1);
        if (b[0] !== 0x0a) prefix = "\n";
      }
    } finally {
      await fh.close();
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  await appendFile(file, prefix + (line.endsWith("\n") ? line : line + "\n"), { mode: 0o600 });
}

/**
 * Writes a new file (0600), never over an existing one. Returns a warning when the file was published but the
 * temporary file could not be removed: the file is complete and usable, so that is not an error (callers that hand
 * out a password for it must still hand it out).
 */
export async function writeNewFileExclusive(file: string, content: string): Promise<{ warning?: string }> {
  const dir = dirname(file);
  const tmp = join(dir, `.${basename(file)}.${randomBytes(6).toString("hex")}.tmp`);
  await writeFile(tmp, content, { mode: 0o600, flag: "wx" });
  try {
    if (process.platform !== "win32") await chmod(tmp, 0o600);
    try {
      await link(tmp, file); // fails with EEXIST instead of overwriting
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EEXIST") throw new UpError("BAD_ARGS", `${file} already exists; refusing to overwrite it`);
      // Filesystems without hard links (FAT/exFAT): exclusive create (O_EXCL) — never clobbers, may leave a partial file on a crash.
      try {
        await writeFile(file, content, { mode: 0o600, flag: "wx" });
      } catch (e2) {
        if ((e2 as NodeJS.ErrnoException).code === "EEXIST") throw new UpError("BAD_ARGS", `${file} already exists; refusing to overwrite it`);
        throw e2;
      }
      if (process.platform !== "win32") await chmod(file, 0o600).catch(() => {});
    }
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {}); // nothing was published: the original error is the one to report
    throw e;
  }
  // published from here on
  try {
    await rm(tmp, { force: true });
  } catch (e) {
    return { warning: `the file was written, but the temporary copy ${tmp} could not be removed (${(e as NodeJS.ErrnoException).code ?? "error"}); it holds the same content and can be deleted by hand` };
  }
  return {};
}

/** File names that look like key material (key stores of this skill and common wallet/SSH formats). */
const KEY_SHAPED_NAME = /(\.(key|cred|dpapi|pem)$)|(^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$)|(^\.env(\..*)?$)|(^(private|secret)[-_.]?key)/i;
const KEYSTORE_NAME = /^(keystore[^\\/]*\.json|UTC--.*)$/i;

/**
 * Checks a path a verb is about to create with user-chosen output (manifest export --out, backup export
 * --path, key backup --path) and returns it as an absolute path. Refuses:
 *  - an existing file or a symbolic link at the path (nothing is ever overwritten or written through a link),
 *  - a parent folder that does not exist (no folders are created),
 *  - a path inside the state folder (config, keys, policy, audit log …), except the folders in `allowInside`,
 *  - a key-shaped file name (`*.key`, `*.pem`, `id_ed25519`, `.env`, `keystore*.json` unless `allowKeystoreName`).
 * The caller still writes with an exclusive create (writeNewFileExclusive), which closes the race to the write.
 */
export async function assertSafeOutputPath(given: string, opts: { home: string; what: string; allowInside?: string[]; allowKeystoreName?: boolean }): Promise<string> {
  const raw = typeof given === "string" ? given.trim() : "";
  if (!raw) throw new UpError("BAD_ARGS", `${opts.what}: give a file path`);
  const file = isAbsolute(raw) ? raw : resolve(raw);
  const name = basename(file);
  if (KEY_SHAPED_NAME.test(name) || (!opts.allowKeystoreName && KEYSTORE_NAME.test(name))) {
    throw new UpError("BAD_ARGS", `${opts.what}: refusing to write a file named like key material (${name})`, { hint: "choose a plain file name, e.g. profile-manifest.json" });
  }
  const parent = await stat(dirname(file)).catch(() => null);
  if (!parent?.isDirectory()) throw new UpError("BAD_ARGS", `${opts.what}: the folder ${dirname(file)} does not exist`, { hint: "pass a path in an existing folder; no folders are created" });
  const existing = await lstat(file).catch(() => null);
  if (existing?.isSymbolicLink()) throw new UpError("BAD_ARGS", `${opts.what}: ${file} is a symbolic link; refusing to write through it`);
  if (existing) throw new UpError("BAD_ARGS", `${opts.what}: ${file} already exists; refusing to overwrite it`, { hint: "pass a new file name" });
  // compare real locations: a symlinked folder must not lead into the state folder
  const realParent = await realpath(dirname(file)).catch(() => dirname(file));
  const target = join(realParent, name);
  const realOrSelf = async (d: string) => [resolve(d), await realpath(d).catch(() => resolve(d))];
  const within = (dir: string) => target === dir || target.startsWith(dir.endsWith(sep) ? dir : dir + sep) || file === dir || file.startsWith(dir + sep);
  const homes = await realOrSelf(opts.home);
  if (homes.some(within)) {
    const allowed = (await Promise.all((opts.allowInside ?? []).map(realOrSelf))).flat();
    if (!allowed.some(within)) {
      throw new UpError("BAD_ARGS", `${opts.what}: refusing to write inside the skill's state folder (${opts.home})`, { hint: "the state folder holds the agent's keys, config and audit log; write the file somewhere else" });
    }
  }
  return file;
}

export const paths = {
  config: (home: string) => join(home, "config.json"),
  policy: (home: string) => join(home, "policy.json"),
  profiles: (home: string) => join(home, "profiles"),
  profile: (home: string, address: string) => join(home, "profiles", `${address.toLowerCase()}.json`),
  cache: (home: string, ...p: string[]) => join(home, "cache", ...p),
  media: (home: string) => join(home, "media"),
  keys: (home: string) => join(home, "keys"),
  backups: (home: string) => join(home, "backups"),
  audit: (home: string) => join(home, "audit.log"),
};

/**
 * WP4 F7: a short hash of the real path of a state folder (never the path itself). A folder that does not exist yet
 * (or no longer does) is hashed through the real path of its deepest existing parent, so `./x`, `x/` and a symlinked
 * parent hash alike; realpath.native also settles letter case on macOS and Windows.
 */
export function homeBinding(home: string): string {
  let dir = resolve(home);
  let tail = "";
  let real = dir;
  for (;;) {
    try {
      real = join(realpathSync.native(dir), tail);
      break;
    } catch {}
    const up = dirname(dir);
    if (up === dir) break;
    tail = join(basename(dir), tail);
    dir = up;
  }
  return createHash("sha256").update(`up-home\0${real}`).digest("hex").slice(0, 16);
}

/** The binding a 2.0 key carries next to (never inside) its payload: keychain comment, keyring attribute, DPAPI entropy. */
export function bindingTag(home: string): string {
  return `up-home:${homeBinding(home)}`;
}

/** A key bound to another state folder is never used from this one (F7). */
export function boundElsewhere(id: string, home: string): UpError {
  return new UpError("KEY_BOUND_ELSEWHERE", `the key ${id} is bound to another state folder, not to ${home}; it is not used from here`, {
    hint: "use the folder it was made in (UP_HOME); if this folder is its new home, the human approves: up key rebind (KEYSTORE code)",
  });
}

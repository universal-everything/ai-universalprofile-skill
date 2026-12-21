// WP4 F7, loaded on demand (lib/backup.mjs, through rebind-run.ts and guard-checks.ts): whether a key is bound to
// this state folder (doctor) and `key rebind` for every store that binds. The load path (refusing a key bound
// elsewhere) stays in each store. The key itself never changes; only its binding next to the payload does:
//   systemd-creds  credential name   re-encrypted under this folder's name; the old file is kept as .bak
//   macOS keychain comment (-j)      the item is updated in place (security -U)
//   Secret Service attributes        a new item for this folder; an item bound to another folder is cleared after the
//                                    new one reads back (needs --from: the folder is not readable from its hash)
//   DPAPI          entropy + line 1  re-protected with this folder's entropy; the old file is kept as .bak
// Only modules app.mjs already shares are imported here (the stores are reached through `internalBackend`, typed by
// their classes only), so this costs app.mjs nothing.
import { UpError } from "../core/errors.ts";
import { bindingTag, homeBinding, writeFileAtomic } from "../core/home.ts";
import { registerSecret } from "../core/secret-guard.ts";
import type { InternalBackend } from "./base.ts";
import type { LinuxSecretServiceBackend } from "./linux-secret-service.ts";
import type { LinuxSystemdCredsBackend } from "./linux-systemd-creds.ts";
import { addressOf, normalizePrivateKey } from "./local-signer.ts";
import type { MacosKeychainBackend } from "./macos-keychain.ts";
import type { WindowsDpapiBackend } from "./windows-dpapi.ts";

// the credential names of linux-systemd-creds.ts (credentialName, boundCredentialName)
const legacyName = (id: string) => `up-signer-${id}`;
const boundName = (id: string, home: string) => `up-signer-${id}-${homeBinding(home)}`;
// the attributes every bound keyring item has (linux-secret-service.ts BOUND)
const BOUND = ["up-bound", "1"];

type Store =
  | { kind: "systemd"; b: LinuxSystemdCredsBackend }
  | { kind: "keychain"; b: MacosKeychainBackend }
  | { kind: "keyring"; b: LinuxSecretServiceBackend }
  | { kind: "dpapi"; b: WindowsDpapiBackend };

function store(b: InternalBackend): Store | undefined {
  const any = b as any;
  if (b.id === "linux-systemd-creds") return { kind: "systemd", b: any };
  if (b.id === "macos-keychain") return { kind: "keychain", b: any };
  if (b.id === "linux-secret-service") return { kind: "keyring", b: any };
  if (b.id === "windows-dpapi" || b.id === "wsl-dpapi") return { kind: "dpapi", b: any };
  return undefined;
}

export type Binding = "bound" | "unbound" | "elsewhere";

/** The key read for a rebind must be the key of `id` (a renamed or swapped item is never rebound). */
function ownKey(raw: string, id: string): string {
  const key = normalizePrivateKey(raw);
  registerSecret(key);
  if (addressOf(key).toLowerCase() !== id) throw new UpError("SIGNER_LOCKED", `the key stored for ${id} belongs to a different address; nothing was changed`, { hint: "the store entry was replaced or corrupted; do not sign with it — run: up key backend" });
  return key;
}

function didNotReadBack(): UpError {
  return new UpError("SIGNER_LOCKED", "the rebound key did not read back; the key is unchanged in its store");
}

/** Bound to this folder, unbound (made by 1.x) or bound to another folder; undefined for a store that does not bind. */
export async function keyBinding(backend: InternalBackend, id: string): Promise<Binding | undefined> {
  const s = store(backend);
  if (s?.kind === "systemd") {
    const { b } = s;
    const blob = await b.blob(id);
    const opens = async (name: string) => {
      const r = await b.decrypt(blob, name);
      return !r.error && r.code === 0 ? true : r;
    };
    if ((await opens(boundName(id, b.homeFn()))) === true) return "bound";
    if ((await opens(legacyName(id))) === true) return "unbound";
    const any = await opens("");
    if (any === true) return "elsewhere";
    throw b.mapError(any, "decrypt");
  }
  if (s?.kind === "keyring") {
    const { b } = s;
    await b.requireUnlocked();
    if (await b.lookupRaw(id, b.here())) return "bound";
    if (await b.lookupRaw(id, BOUND)) return "elsewhere";
    if (await b.lookupRaw(id)) return "unbound";
    throw new UpError("NO_SIGNER", `no keyring item for ${id}`);
  }
  if (s?.kind === "keychain" || s?.kind === "dpapi") {
    const tag = s.kind === "keychain" ? await s.b.tag(id) : (await s.b.blobFile(id)).tag;
    return tag === null ? "unbound" : tag === bindingTag(s.b.homeFn()) ? "bound" : "elsewhere";
  }
  return undefined;
}

/** key rebind: binds the key `id` to this folder. `fromHome`: the folder it is bound to (needed for Secret Service). */
export async function rebindKey(backend: InternalBackend, id: string, fromHome?: string): Promise<{ from: Binding }> {
  const s = store(backend);
  // systemd-creds: if not even the empty name opens it (systemd may keep checking the name), --from is the way in
  const state = await keyBinding(backend, id).catch((e) => (s?.kind === "systemd" ? ("elsewhere" as const) : Promise.reject(e)));
  if (!s || state === undefined) throw new UpError("NOT_SUPPORTED", `keys in ${backend.id} are not bound to a state folder`);
  if (state === "bound") return { from: "bound" };

  if (s.kind === "systemd") {
    const { b } = s;
    const blob = await b.blob(id);
    const names = [legacyName(id), ...(fromHome ? [boundName(id, fromHome)] : []), ""];
    for (const name of names) {
      const r = await b.decrypt(blob, name);
      if (r.error || r.code !== 0) continue;
      const key = ownKey(r.stdout.toString("utf8").trim(), id);
      const here = boundName(id, b.homeFn());
      const enc = await b.encrypt(key, here);
      const check = await b.decrypt(enc, here);
      if (check.error || check.code !== 0 || normalizePrivateKey(check.stdout.toString("utf8").trim()) !== key) throw didNotReadBack();
      const f = b.file(id);
      await writeFileAtomic(`${f}.${state === "unbound" ? "unbound" : fromHome ? homeBinding(fromHome) : "elsewhere"}.bak`, blob, 0o600);
      await writeFileAtomic(f, enc, 0o600);
      return { from: state };
    }
    throw new UpError("SIGNER_LOCKED", `the credential for ${id} does not open on this machine for any known folder`, { hint: "pass --from <the state folder it was made in>; or restore the key from its backup" });
  }

  if (s.kind === "keychain") {
    const { b } = s;
    const key = ownKey(await b.readRaw(id), id);
    await b.write(id, key, true);
    if ((await b.tag(id)) !== bindingTag(b.homeFn()) || normalizePrivateKey(await b.readRaw(id)) !== key) throw didNotReadBack();
    return { from: state };
  }

  if (s.kind === "keyring") {
    const { b } = s;
    const old = state === "elsewhere" ? (fromHome ? ["up-home", homeBinding(fromHome)] : undefined) : [];
    if (!old) throw new UpError("BAD_ARGS", `the keyring item for ${id} is bound to another state folder`, { hint: "pass --from <the state folder it is bound to> (the keyring keeps only a hash of it)" });
    const raw = await b.lookupRaw(id, old);
    if (!raw) throw new UpError("SIGNER_LOCKED", `the keyring item for ${id} is not bound to ${fromHome ?? "that folder"}`, { hint: "pass --from <the state folder it is bound to>" });
    const key = ownKey(raw, id);
    await b.storeBound(id, key);
    const back = await b.lookupRaw(id, b.here());
    if (!back || normalizePrivateKey(back) !== key) throw didNotReadBack();
    // the 1.x item stays (an older version still finds it; here a bound item now wins); the other folder's item goes
    if (old.length) await b.clearBinding(id, old[1]);
    return { from: state };
  }

  const { b } = s;
  const { tag, blob } = await b.blobFile(id);
  let opened = await b.unprotect(blob, tag ?? "");
  if (!opened.key && fromHome) opened = await b.unprotect(blob, bindingTag(fromHome));
  if (!opened.key) throw b.mapError(opened.r, "unprotect");
  const key = ownKey(opened.key, id);
  const here = bindingTag(b.homeFn());
  const fresh = await b.protect(key, here);
  const check = await b.unprotect(fresh, here);
  if (!check.key || normalizePrivateKey(check.key) !== key) throw didNotReadBack();
  const f = b.file(id);
  await writeFileAtomic(`${f}.${tag ? tag.slice(8) : "unbound"}.bak`, `${tag ? `${tag}\n` : ""}${blob}\n`, 0o600);
  await writeFileAtomic(f, `${here}\n${fresh}\n`, 0o600);
  return { from: state };
}

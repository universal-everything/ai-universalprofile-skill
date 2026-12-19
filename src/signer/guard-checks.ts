// Two `up doctor` checks of 2.0.0 (WP4): whether the agent's key is bound to this state folder (F7), and what host
// guard setting can be seen (the host guard pack, references/host-settings.md). Both report what they see; neither
// ever says "safe": on a shell host only the on-chain limits hold against the agent's own tools.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { UpConfig } from "../core/types.ts";
import { keyBinding } from "./binding-run.ts";
import { internalBackend } from "./index.ts";
import { localControllers } from "./select.ts";

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
  remedy?: string;
}

/** F7, per key in use (default and per chain): bound, unbound (made by 1.x) or cannot be bound (plain files). */
export async function keyBindingCheck(cfg: UpConfig): Promise<DoctorCheck[]> {
  const out: DoctorCheck[] = [];
  for (const k of localControllers(cfg)) {
    const name = k.default ? "key-binding" : `key-binding:${k.chains.join(",")}`;
    const who = k.default ? "the agent's key" : `the agent's key on chain ${k.chains.join(", ")}`;
    if (k.backend.endsWith("protected-file")) {
      out.push({ name, ok: true, detail: `${who} is a plain key file and cannot be bound to this folder: whoever can copy the file has the key` });
      continue;
    }
    try {
      const state = await keyBinding(internalBackend(k.backend), k.address.toLowerCase());
      if (state === undefined) out.push({ name, ok: true, detail: `keys in ${k.backend} are not bound to the state folder in this version` });
      else if (state === "elsewhere") out.push({ name, ok: false, detail: `${who} is bound to another state folder and is not used from here (KEY_BOUND_ELSEWHERE)`, remedy: `use the folder it was made in; if this folder is its new home, the human approves: up key rebind${k.default ? "" : ` ${k.address}`}` });
      else if (state === "unbound") out.push({ name, ok: true, detail: `${who} was made by 1.x: not bound to this folder (another UP_HOME could use it)`, remedy: `up key rebind${k.default ? "" : ` ${k.address}`} binds it (KEYSTORE code); a bound key from systemd-creds or DPAPI no longer loads in 1.1.x` });
      else out.push({ name, ok: true, detail: `${who} is bound to this state folder` });
    } catch (e) {
      out.push({ name, ok: true, detail: `not checked: ${(e as Error).message.slice(0, 120)}` });
    }
  }
  return out;
}

const read = (f: string): any => {
  try {
    return JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return undefined;
  }
};

/**
 * What host guard is visible from here. Today: Claude Code settings files with a `permissions.deny` rule that names the
 * state folder (or its keys/backups). Anything else: "not checked". Never "safe": a deny rule keeps one host's tools
 * away from the folder; it does not stop a program the agent starts some other way.
 */
export function hostGuardCheck(home: string, cwd = process.cwd(), user = homedir(), platform = process.platform): DoctorCheck {
  const files = [join(user, ".claude", "settings.json"), join(cwd, ".claude", "settings.json"), join(cwd, ".claude", "settings.local.json")];
  // rules are written with "/" (also on Windows, where C:\x may also appear as /c/x); Windows paths ignore case
  const norm = (s: string) => (platform === "win32" ? s.replace(/\\/g, "/").toLowerCase() : s);
  const folder = norm(resolve(home));
  const u = norm(user);
  const forms = [folder, folder.startsWith(u) ? `~${folder.slice(u.length)}` : folder, folder.replace(/^([a-z]):\//, "/$1/")];
  for (const f of files) {
    const deny = read(f)?.permissions?.deny;
    if (!Array.isArray(deny)) continue;
    const hit = deny.find((r: unknown) => typeof r === "string" && forms.some((x) => norm(r).includes(x)));
    if (hit) return { name: "host-guard", ok: true, detail: `a Claude Code deny rule names the state folder (${f}: ${String(hit).slice(0, 80)}). It keeps that host's file tools away; it is not a wall against other programs` };
  }
  return { name: "host-guard", ok: true, detail: "not checked: no host guard setting found that this check can read", remedy: "on a shell host, apply the settings in references/host-settings.md and prefer the MCP install" };
}

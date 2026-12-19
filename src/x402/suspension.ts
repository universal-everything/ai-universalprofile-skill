// The local x402 suspension: once paid content showed the agent's own key or passphrase (AGENT_SECRET_IN_PAID_CONTENT),
// the key is likely leaked, so x402 pay stops spending on this machine, on every chain and also with the human's
// approval of a single payment. Only an approved `policy set` (always the human's LIMIT code) lifts it, after the human has
// replaced the key. The marker holds when, which chain, the seller's origin, the controller address and the nonce:
// never a body, a URL path or query, or a secret. Its existence alone suspends (fail closed: unreadable still counts).
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { isJsonObject, writeFileAtomic, writeJson } from "../core/home.ts";

export const suspensionFile = (home: string) => join(home, "x402", "suspended.json");

export interface Suspension { code: "AGENT_SECRET_IN_PAID_CONTENT"; at?: string; chainId?: number; origin?: string; controller?: string; nonce?: string; unreadable?: true }

/** The marker, or undefined when x402 pay is not suspended. A marker that cannot be read or parsed still suspends. */
export async function x402Suspension(home: string): Promise<Suspension | undefined> {
  let text: string;
  try {
    text = await readFile(suspensionFile(home), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    return { code: "AGENT_SECRET_IN_PAID_CONTENT", unreadable: true };
  }
  let v: unknown;
  try { v = JSON.parse(text); } catch { v = undefined; }
  if (!isJsonObject(v)) return { code: "AGENT_SECRET_IN_PAID_CONTENT", unreadable: true };
  const str = (k: string) => (typeof v[k] === "string" ? { [k]: v[k] as string } : {});
  return { code: "AGENT_SECRET_IN_PAID_CONTENT", ...str("at"), ...(Number.isSafeInteger(v.chainId) ? { chainId: v.chainId as number } : {}),
    ...str("origin"), ...str("controller"), ...str("nonce") };
}

/**
 * Writes the marker; true when it is on disk. The guard checks every write: if the seller's origin itself would trip
 * it, the marker is written without the origin and nonce, and failing that as an empty object (existence suspends).
 */
export async function suspendX402(home: string, entry: { chainId: number; origin: string; controller: string; nonce: string }): Promise<boolean> {
  const base = { code: "AGENT_SECRET_IN_PAID_CONTENT", at: new Date().toISOString(), chainId: entry.chainId, controller: entry.controller };
  for (const write of [
    () => writeJson(suspensionFile(home), { ...base, origin: entry.origin, nonce: entry.nonce }),
    () => writeJson(suspensionFile(home), base),
    () => writeFileAtomic(suspensionFile(home), "{}\n"),
  ]) {
    try { await write(); return true; } catch { /* try the smaller marker */ }
  }
  return false;
}

/** Removes the marker (only `policy set`, after the human's approval, calls this). */
export async function liftX402Suspension(home: string): Promise<void> {
  await rm(suspensionFile(home), { force: true });
}

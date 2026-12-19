// `key rebind` (declared in signer/verbs.ts; runs in the backup verbs' chunk): binds a key to this state folder (WP4 F7).
import { getAddress } from "viem";
import { configKeys } from "../core/context.ts";
import { UpError } from "../core/errors.ts";
import type { UpConfig, VerbContext, VerbResult } from "../core/types.ts";
import { keyBinding, rebindKey } from "./binding-run.ts";
import { internalBackend } from "./index.ts";
import { readCandidates, withKeyLock } from "./verbs.ts";

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export async function runKeyRebind(ctx: VerbContext, args: Record<string, any>): Promise<VerbResult> {
  const cfg: UpConfig = await ctx.config();
  // every key of the agent here: in use, per chain, previous, and additional keys not used yet
  const keys = [...configKeys(cfg), ...(await readCandidates(ctx.home))];
  const c = args.address ? keys.find((k) => sameAddress(k.address, String(args.address))) : cfg.controller;
  if (!c) throw new UpError(args.address ? "BAD_ARGS" : "NO_SIGNER", args.address ? `${String(args.address).slice(0, 42)} is not one of the agent's keys here` : "no controller key is configured", { hint: "up key address lists the agent's keys" });
  const backend = internalBackend(c.backend);
  if (c.backend.endsWith("protected-file") || (await keyBinding(backend, c.address.toLowerCase()).catch(() => null)) === undefined) {
    throw new UpError("NOT_SUPPORTED", `keys in ${c.backend} are not bound to a state folder in this version`, { hint: c.backend.endsWith("protected-file") ? "a plain key file cannot be bound: whoever can copy the file has the key" : "nothing to rebind" });
  }
  const from = typeof args.from === "string" && args.from.trim() ? args.from.trim() : undefined;
  await ctx.consent({
    verb: "key rebind",
    risk: "secret",
    signer: getAddress(c.address),
    body: { key: c.address.toLowerCase(), backend: c.backend, home: ctx.home, from: from ?? null },
    summary: { effect: "bind the agent's key to this state folder; it will no longer load from the folder it was bound to", key: c.address, keyStore: c.backend, stateFolder: ctx.home, ...(from ? { from } : {}), note: "the key is unchanged; a rebound key does not load in 1.1.x" },
  });
  if (ctx.flags.dryRun) return { data: { dryRun: true, address: c.address, backend: c.backend, home: ctx.home }, text: `Dry run: ${c.address} would be bound to ${ctx.home}.` };
  const r = await withKeyLock(ctx.home, () => rebindKey(backend, c.address.toLowerCase(), from));
  ctx.log(`key ${c.address} bound to ${ctx.home} (was ${r.from})`);
  return { data: { address: c.address, backend: c.backend, home: ctx.home, previously: r.from, changed: r.from !== "bound" }, text: r.from === "bound" ? `${c.address} is already bound to this folder.` : `${c.address} is now bound to ${ctx.home}.` };
}

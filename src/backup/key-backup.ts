// `key backup` (declared in signer/verbs.ts; loaded with the backup verbs' chunk when it runs): an encrypted Ethereum
// keystore v3 file of one key. 2.0.0 (WP4 F3): needs the human's EXPORT code; the passphrase is the one generated in
// the EXPORT confirmation (default), or the human's own through --password-stdin (CLI) or `password` (MCP); never an
// environment variable (UP_BACKUP_PASSPHRASE is no longer read). The file is recorded in the backups index, so the
// skill's own upload and file verbs refuse it wherever it was written, and the result carries `handling`.
import { lstat } from "node:fs/promises";
import { UpError } from "../core/errors.ts";
import { assertSafeOutputPath, paths, writeNewFileExclusive } from "../core/home.ts";
import type { UpConfig, VerbContext, VerbResult } from "../core/types.ts";
import { internalBackend } from "../signer/index.ts";
import { decryptKeystoreV3, encryptKeystoreV3, STANDARD_SCRYPT } from "../signer/keystore-v3.ts";
import { controllerFor } from "../signer/select.ts";
import { BACKUP_HANDLING, HANDLING_NEXT } from "./handling.ts";
import { choosePassword } from "./password.ts";
import { appendIndex, sha256Hex } from "./store.ts";

export const MIN_PASSPHRASE_LENGTH = 12;

function keyOf(ctx: VerbContext, cfg: UpConfig, args: Record<string, any>): NonNullable<UpConfig["controller"]> {
  const chain = args.chain !== undefined && args.chain !== "";
  const c = (chain ? controllerFor(cfg, ctx.chainId(args.chain)) : undefined) ?? cfg.controller;
  if (!c) throw new UpError("NO_SIGNER", "no controller key is configured", { hint: "run: up init" });
  return c;
}

export async function runKeyBackup(ctx: VerbContext, args: Record<string, any>): Promise<VerbResult> {
  if (args.encrypted === false) throw new UpError("BAD_ARGS", "only encrypted backups exist; the raw key is never exported");
  // the default key, or with --chain the key the agent uses on that chain
  const c = keyOf(ctx, await ctx.config(), args);
  const raw = typeof args.path === "string" ? args.path.trim() : "";
  if (!raw) throw new UpError("BAD_ARGS", "--path is required");
  // never over an existing file or a link, never into the state folder (except backups/), never a key-like name
  const file = await assertSafeOutputPath(raw, { home: ctx.home, what: "key backup", allowInside: [paths.backups(ctx.home)], allowKeystoreName: true });
  // the human's own passphrase (checked now) or, by default, one generated in the EXPORT confirmation
  const supplied = await choosePassword("key backup", args);
  if (supplied && [...supplied.password].length < MIN_PASSPHRASE_LENGTH) throw new UpError("BAD_ARGS", `the backup passphrase must have at least ${MIN_PASSPHRASE_LENGTH} characters`, { hint: "omit it to have a strong one generated and shown in the EXPORT confirmation" });
  const backend = internalBackend(c.backend);
  if (!backend.exportForBackup) throw new UpError("NOT_SUPPORTED", `the ${c.backend} key store cannot produce a backup`);
  const kdf = { name: "scrypt", ...STANDARD_SCRYPT };

  const decision = await ctx.consent({
    verb: "key backup",
    risk: "secret",
    signer: c.address,
    body: { key: c.address.toLowerCase(), backend: c.backend, file },
    passwordSource: supplied ? "supplied" : "generated",
    handling: BACKUP_HANDLING,
    summary: {
      effect: "write an encrypted copy of the controller key to a file",
      controller: c.address,
      backend: c.backend,
      path: file,
      format: `Ethereum keystore v3 (scrypt n=${kdf.n} r=${kdf.r} p=${kdf.p}, aes-128-ctr)`,
      passwordMode: supplied ? "chosen by the human" : "generated now and shown to you once in this confirmation; never sent with the file",
      note: "anyone with this file AND the passphrase controls the key; prefer a second human controller for recovery",
    },
  });
  if (ctx.flags.dryRun) {
    return { data: { dryRun: true, path: file, address: c.address, format: "keystore-v3", kdf, handling: BACKUP_HANDLING }, text: `Dry run: an encrypted keystore for ${c.address} would be written to ${file}.` };
  }
  const passphrase = supplied?.password ?? decision.generatedPassword;
  if (!passphrase) throw new UpError("INTERNAL", "the approved key backup has no passphrase; nothing was written", { hint: "run the same command again without --approval to get a new EXPORT code" });

  const key = await backend.exportForBackup(c.address);
  const ks = await encryptKeystoreV3(key, passphrase);
  // Prove the backup restores before writing it.
  if ((await decryptKeystoreV3(ks, passphrase)) !== key) throw new UpError("INTERNAL", "backup verification failed; nothing was written");
  const content = JSON.stringify(ks, null, 2) + "\n";
  // reserved in the backups index before the file exists, so it is guarded from the first byte on, in any folder
  const at = () => new Date().toISOString();
  await appendIndex(ctx.home, { at: at(), event: "reserved", file }).catch(() => {
    throw new UpError("INTERNAL", "the backups index cannot be written, so no key backup was made; nothing was written", { hint: `check that ${paths.backups(ctx.home)} is writable and not full` });
  });
  let written: Awaited<ReturnType<typeof writeNewFileExclusive>>;
  try {
    written = await writeNewFileExclusive(file, content);
  } catch (e) {
    const ours = (await lstat(file).then(() => true, () => false)) && !(e instanceof UpError && /already exists/.test(e.message));
    await appendIndex(ctx.home, { at: at(), event: ours ? "committed" : "cancelled", file }).catch(() => {});
    throw e;
  }
  const sha256 = sha256Hex(content);
  await appendIndex(ctx.home, { at: at(), event: "committed", file }).catch(() => {});
  const warnings = written.warning ? [written.warning] : [];
  await appendIndex(ctx.home, { at: at(), event: "key-backup", file, sha256, keys: [c.address] }).catch(() => {
    warnings.push("the key backup was written but could not be recorded in the backups index; the file stays guarded from upload by its reservation");
  });
  ctx.log(`encrypted key backup written: ${file}`);
  const say = `Here is the encrypted backup of my key. It is locked with ${supplied ? "the passphrase you chose" : "the password I showed you before you approved it"}; I don't send it with the file. Keep the file and the password in different safe places.`;
  return {
    data: { path: file, address: c.address, format: "keystore-v3", kdf, verified: true, sha256, size: Buffer.byteLength(content), passwordSource: supplied ? "supplied" : "generated", handling: BACKUP_HANDLING, say, next: HANDLING_NEXT },
    text: `${say}\nFile: ${file}\nsha256: ${sha256}`,
    ...(warnings.length ? { warnings } : {}),
  };
}

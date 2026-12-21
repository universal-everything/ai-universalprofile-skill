// 2.0.0, WP4 (F1, F3, F9, D4, D5): key-carrying files need the human's EXPORT code; the password is generated and shown
// once in the EXPORT confirmation, or comes from an allowed source; never a process argument, never an environment
// variable for `key backup`, never in a result; `handling` carries the safe channels; every written file is in the
// backups index, so the skill's own upload verbs refuse it in any folder the human names.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hex } from "viem";
import "../../../src/verbs/index.ts";
import { BACKUP_HANDLING } from "../../../src/backup/handling.ts";
import { readIndex } from "../../../src/backup/store.ts";
import { runCli } from "../../../src/cli/main.ts";
import { preloadConfig } from "../../../src/core/context.ts";
import { UpError } from "../../../src/core/errors.ts";
import { toJson } from "../../../src/core/json.ts";
import { assertNotKeyMaterialPath, clearSecretsForTests, flushAfterOutput, guardOutput } from "../../../src/core/secret-guard.ts";
import { coerceArgs, getVerb } from "../../../src/core/verbs.ts";
import { decryptKeystoreV3 } from "../../../src/signer/keystore-v3.ts";
import { addressOf } from "../../../src/signer/local-signer.ts";
import { fakeManifest, newKey, seedHome } from "../../support/backup-fixtures.ts";
import { createTestContext, passwordInSay } from "../../support/context.ts";

const K = newKey();
let home: string;
const saved = { home: process.env.UP_HOME, eph: process.env.UP_TEST_EPHEMERAL_KEY, pass: process.env.UP_BACKUP_PASSPHRASE };

async function run(name: string, raw: Record<string, unknown>, approval?: string, dryRun = false) {
  const ctx = createTestContext({ home, flags: { json: true, dryRun, yes: false, ...(approval ? { approval } : {}) } });
  await preloadConfig(ctx);
  const v = getVerb(name)!;
  return (await v.run(ctx, coerceArgs(v, raw))) as { data: any; text?: string };
}
const refusal = (p: Promise<unknown>) => p.then(() => { throw new Error("expected a refusal"); }, (e) => e as UpError);

beforeEach(async () => {
  home = await seedHome({ keys: [K], manifests: [fakeManifest({ controller: addressOf(K as Hex), label: "one", chainIds: [42] })] });
});
afterEach(() => {
  clearSecretsForTests();
  for (const [k, v] of [["UP_HOME", saved.home], ["UP_TEST_EPHEMERAL_KEY", saved.eph], ["UP_BACKUP_PASSPHRASE", saved.pass]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("key backup (F3)", () => {
  it("needs the EXPORT code; the generated password is shown once in the confirmation and opens the file; UP_BACKUP_PASSPHRASE is never read", async () => {
    process.env.UP_BACKUP_PASSPHRASE = "an-environment-passphrase-1";
    const folder = mkdtempSync(join(tmpdir(), "up-wp4-human-named-"));
    const path = join(folder, "notes.json"); // a folder and a name the human chose: nothing in it looks like a key file
    const asked = await refusal(run("key backup", { path }));
    expect(asked).toMatchObject({ code: "CONSENT_REQUIRED", details: { approval: { kind: "EXPORT", handling: BACKUP_HANDLING }, handling: BACKUP_HANDLING } });
    const offer = (asked.details as any).approval;
    expect(offer.reply).toMatch(/^EXPORT /);
    const pw = passwordInSay(offer.say)!;
    expect(pw).toMatch(/^[A-HJ-NP-Za-km-z2-9]{5}(-[A-HJ-NP-Za-km-z2-9]{5}){3}$/);
    expect(existsSync(path)).toBe(false);
    // the response that showed it is written: from then on the guard withholds any output that carries it
    flushAfterOutput(JSON.stringify(asked.toJSON()));
    expect(guardOutput(`it is ${pw}`, false)).toContain("output withheld");
    // as printed (CLI and MCP redact fields named like secrets): the confirmation says where the password comes from
    const shown = JSON.parse(toJson(asked.toJSON()));
    expect(shown.details.confirmation.passwordMode).toMatch(/generated now and shown to you once in this confirmation/);
    expect(JSON.stringify(shown)).not.toContain("[redacted]");

    const r = await run("key backup", { path }, offer.reply);
    expect(r.data).toMatchObject({ path, verified: true, passwordSource: "generated", handling: BACKUP_HANDLING, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(JSON.stringify(r)).not.toContain(pw);
    expect(addressOf(await decryptKeystoreV3(readFileSync(path, "utf8"), pw))).toBe(addressOf(K as Hex));
    await expect(decryptKeystoreV3(readFileSync(path, "utf8"), "an-environment-passphrase-1")).rejects.toThrow();
    expect(process.env.UP_BACKUP_PASSPHRASE).toBe("an-environment-passphrase-1");

    // recorded in the backups index, so the skill's own upload verbs refuse it in the human's folder
    const { events } = await readIndex(home);
    expect(events).toContainEqual(expect.objectContaining({ event: "key-backup", file: path, keys: [addressOf(K as Hex)] }));
    expect(() => assertNotKeyMaterialPath(path, "a picture")).toThrow(/backup|key/i);
  });

  it("a supplied passphrase binds the code to \"supplied\": the generated-password code does not pass a call with a password", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "up-wp4-")), "key.json");
    const asked = await refusal(run("key backup", { path }));
    const reply = (asked.details as any).approval.reply;
    const e = await refusal(run("key backup", { path, password: "the human's own passphrase" }, reply));
    expect(e.code).toBe("APPROVAL_CODE_INVALID");
    expect(existsSync(path)).toBe(false);
  });
});

describe("backup export (F1, D3-D5)", () => {
  it("a file in a folder the human named is in the backups index and refused by the upload guard; the result has no password", async () => {
    const folder = mkdtempSync(join(tmpdir(), "up-wp4-folder-"));
    const path = join(folder, "for-later.json");
    const pw = "Human-Chosen-Pass-7";
    const r = await run("backup export", { path, password: pw }, "the human approves");
    expect(r.data).toMatchObject({ path, passwordSource: "supplied", handling: BACKUP_HANDLING });
    expect(JSON.stringify(r)).not.toContain(pw);
    const { backups } = await readIndex(home);
    expect(backups.map((b) => b.file)).toContain(path);
    expect(() => assertNotKeyMaterialPath(path, "a picture")).toThrow();
  });

  it("the preview issues the EXPORT code with the generated password and handling; that code then works once", async () => {
    const pre = createTestContext({ home, flags: { json: true, dryRun: true, yes: false } });
    await preloadConfig(pre);
    const v = getVerb("backup export")!;
    const args = coerceArgs(v, {});
    const preview: any = await v.run(pre, args);
    expect(preview.data).toMatchObject({ dryRun: true, handling: BACKUP_HANDLING });
    const offer = pre.issuedApprovals!()[0];
    expect(offer).toMatchObject({ kind: "EXPORT", handling: BACKUP_HANDLING });
    const pw = passwordInSay(offer.say)!;
    expect(pw).toBeTruthy();
    expect(JSON.stringify(preview.data)).not.toContain(pw);
    const real = await run("backup export", {}, offer.reply);
    expect(JSON.stringify(real)).not.toContain(pw);
    expect((await refusal(run("backup export", {}, offer.reply))).code).toBe("APPROVAL_CODE_INVALID");
  });
});

describe("--password on the command line (F9)", () => {
  it("is refused as a process argument with a hint; --password-stdin / --password-env stay", async () => {
    process.env.UP_HOME = home;
    for (const argv of [["backup", "export", "--password", "Abcdef-1!"], ["backup", "import", "/x.json", "--password", "x"], ["backup", "verify", "/x.json", "--password", "x"], ["key", "backup", "/tmp/x.json", "--password", "a long passphrase"]]) {
      let printed = "";
      vi.spyOn(process.stdout, "write").mockImplementation(((s: string) => ((printed += s), true)) as any);
      const code = await runCli([...argv, "--json"]);
      vi.restoreAllMocks();
      expect(code, argv.join(" ")).toBe(2);
      const out = JSON.parse(printed);
      expect(out.error).toMatchObject({ code: "BAD_ARGS", message: expect.stringMatching(/refused on the command line/) });
      expect(out.error.hint).toMatch(/--password-stdin/);
      expect(printed).not.toContain("Abcdef-1!");
    }
  });
});

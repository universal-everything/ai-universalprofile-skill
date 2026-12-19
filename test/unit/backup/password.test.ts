// Where the backup password comes from (owner decision: it may travel through the chat).
import { afterEach, describe, expect, it } from "vitest";
import { Readable } from "node:stream";
import { PASSWORD_ALPHABET, checkHint, choosePassword, drawPassword, generatePassword, passwordProblems } from "../../../src/backup/password.ts";
import { UpError } from "../../../src/core/errors.ts";
import { clearSecretsForTests, containsSecret } from "../../../src/core/secret-guard.ts";

afterEach(() => {
  clearSecretsForTests();
  delete process.env.UP_MCP_SERVER;
  delete process.env.BACKUP_PW_TEST;
});
const err = async (p: Promise<unknown>) => ((await p.then(() => undefined, (e) => e)) as UpError);

describe("generated password", () => {
  it("is XXXXX-XXXXX-XXXXX-XXXXX from the 56-symbol alphabet, about 116 bits", () => {
    expect(PASSWORD_ALPHABET).toHaveLength(56);
    expect(PASSWORD_ALPHABET).not.toMatch(/[0O1lI]/);
    for (let i = 0; i < 200; i++) expect(generatePassword()).toMatch(/^[A-HJ-NP-Za-km-z2-9]{5}(-[A-HJ-NP-Za-km-z2-9]{5}){3}$/);
    expect(new Set(Array.from({ length: 200 }, generatePassword)).size).toBe(200);
  });

  it("draws uniformly (chi-square smoke test over 56 symbols); generatePassword only redraws a whole password", () => {
    const counts = new Map<string, number>();
    const n = 20000;
    let total = 0;
    while (total < n * 20) {
      for (const ch of drawPassword().replace(/-/g, "")) counts.set(ch, (counts.get(ch) ?? 0) + 1), total++;
    }
    const expected = total / 56;
    let chi = 0;
    for (const ch of PASSWORD_ALPHABET) chi += ((counts.get(ch) ?? 0) - expected) ** 2 / expected;
    expect(counts.size).toBe(56);
    expect(chi).toBeLessThan(110); // 55 degrees of freedom: 99.99th percentile is about 95
  });

  it("is the default for export and key backup: no supplied source means the EXPORT confirmation generates one (2.0.0, D5)", async () => {
    expect(await choosePassword("backup export", {})).toBeUndefined();
    expect(await choosePassword("key backup", {})).toBeUndefined();
  });
});

describe("sources", () => {
  it("--password: at least 6 characters with a lowercase and an uppercase letter, a number and a symbol (owner rule)", async () => {
    const msg = async (pw: string) => ((await err(choosePassword("backup export", { password: pw }))) as UpError).message;
    expect(await msg("Ab1!")).toMatch(/at least 6 characters/);
    expect(await msg("abcde1!")).toMatch(/an uppercase letter/);
    expect(await msg("ABCDE1!")).toMatch(/a lowercase letter/);
    expect(await msg("Abcdef!")).toMatch(/a number/);
    expect(await msg("Abcde12")).toMatch(/a symbol/);
    expect(await msg("abc")).toMatch(/at least 6 characters, an uppercase letter, a number, a symbol/);
    const c = (await choosePassword("backup export", { password: "Sun7y!" }))!;
    expect(c.source).toBe("argument");
    expect((await choosePassword("backup export", { password: "Ünïcödé-pässwörd-1" }))!.password).toBe("Ünïcödé-pässwörd-1");
    // a supplied password is registered with the output guard: no output repeats it (2.0.0)
    expect(containsSecret("the password is Ünïcödé-pässwörd-1")).toBe(true);
  });

  it("a generated password always meets the same rule", () => {
    for (let i = 0; i < 200; i++) expect(passwordProblems(generatePassword())).toEqual([]);
  });

  it("opening a file has no minimum (the app lets people choose 1 to 30 characters) and never generates", async () => {
    expect((await choosePassword("backup import", { password: "x" }))!.password).toBe("x");
    expect(await choosePassword("backup import", {})).toBeUndefined();
    expect(await choosePassword("backup verify", {})).toBeUndefined();
  });

  it("--password-env reads the variable once and removes it from the process", async () => {
    process.env.BACKUP_PW_TEST = "From-the-environment-1";
    const c = (await choosePassword("backup export", { "password-env": "BACKUP_PW_TEST" }))!;
    expect(c).toMatchObject({ source: "env", password: "From-the-environment-1" });
    expect(process.env.BACKUP_PW_TEST).toBeUndefined();
    expect(((await err(choosePassword("backup export", { "password-env": "BACKUP_PW_TEST" }))) as UpError).message).toMatch(/not set or empty/);
    expect(((await err(choosePassword("backup import", { "password-env": "bad name!" }))) as UpError).message).toMatch(/name of an environment variable/);
  });

  it("F9 table: key backup takes no environment variable; over MCP only the password field", async () => {
    process.env.BACKUP_PW_TEST = "From-the-environment-1";
    expect(((await err(choosePassword("key backup", { "password-env": "BACKUP_PW_TEST" }))) as UpError).message).toMatch(/does not take a password from an environment variable/);
    expect(process.env.BACKUP_PW_TEST).toBe("From-the-environment-1"); // refused before it is read
    process.env.UP_MCP_SERVER = "1";
    try {
      expect(((await err(choosePassword("backup import", { "password-env": "BACKUP_PW_TEST" }))) as UpError).message).toMatch(/not available over MCP/);
      expect((await choosePassword("key backup", { password: "Twelve-chars-1" }))!.source).toBe("argument");
    } finally {
      delete process.env.UP_MCP_SERVER;
      delete process.env.BACKUP_PW_TEST;
    }
  });

  it("--password-stdin reads standard input and strips one trailing newline; it is refused over MCP", async () => {
    const stdin = process.stdin;
    Object.defineProperty(process, "stdin", { value: Readable.from([Buffer.from("Typed-in-the-terminal-1\n")]), configurable: true });
    try {
      expect((await choosePassword("backup export", { "password-stdin": true }))!.password).toBe("Typed-in-the-terminal-1");
      process.env.UP_MCP_SERVER = "1";
      expect(((await err(choosePassword("key backup", { "password-stdin": true }))) as UpError).message).toMatch(/not available over MCP/);
    } finally {
      delete process.env.UP_MCP_SERVER;
      Object.defineProperty(process, "stdin", { value: stdin, configurable: true });
    }
  });

  it("exactly one source", async () => {
    expect(((await err(choosePassword("backup export", { password: "twelve-chars", "password-stdin": true }))) as UpError).message).toMatch(/only one of/);
    expect(((await err(choosePassword("backup import", { password: "twelve-chars", "password-env": "X" }))) as UpError).message).toMatch(/only one of/);
  });
});

describe("hint", () => {
  it("is public text: refused when it contains the password, even without dashes or spaces; capped at 255", () => {
    expect(checkHint("  my dog's name  ", "XXXXX-XXXXX-XXXXX-XXXXX")).toBe("my dog's name");
    expect(checkHint(undefined, "pw")).toBeUndefined();
    expect(checkHint("   ", "pw")).toBeUndefined();
    expect(() => checkHint("it is ABCDE-FGHJK-LMNPQ-RSTUV", "ABCDE-FGHJK-LMNPQ-RSTUV")).toThrow(/contains the password/);
    expect(() => checkHint("it is ABCDEFGHJKLMNPQRSTUV", "ABCDE-FGHJK-LMNPQ-RSTUV")).toThrow(/contains the password/);
    expect(() => checkHint("x".repeat(256), "pw")).toThrow(/255/);
  });
});

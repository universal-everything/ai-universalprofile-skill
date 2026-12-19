// Where a backup password comes from (2.0.0, WP4 F9 and D5). One function for every verb, with an allowed-sources
// list per verb:
//   backup export   generated in the EXPORT confirmation (default); --password-stdin, --password-env (CLI); password (MCP)
//   key backup      generated in the EXPORT confirmation (default); --password-stdin (CLI); password (MCP)
//   backup import / backup verify   --password-stdin, --password-env (CLI); password (MCP): the file's password, never generated
// `--password <text>` is never a process argument: the CLI refuses it (src/cli/main.ts); over MCP it is a field.
// The generated password is made and shown by the approval core (core/approval.ts, "Generated password"): once,
// in approval.say of the EXPORT confirmation, never in a result. A password the human supplies is registered with
// the output guard, so no output repeats it either.
//
// Owner decision (2026-10-10): people must be able to remember their password, or the encryption is pointless, so
// a human-chosen backup password needs only 6 characters, but with a lowercase and an uppercase letter, a digit and a symbol.
import { randomInt } from "node:crypto";
import { UpError } from "../core/errors.ts";
import { registerSecret } from "../core/secret-guard.ts";

/** 56 symbols without the look-alikes 0 O 1 l I: 20 symbols are about 116 bits. */
export const PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
export const MIN_PASSWORD_LENGTH = 6;
const MAX_STDIN_BYTES = 4096;

/** What a human-chosen backup password still lacks, in plain words (empty: it is fine). */
export function passwordProblems(password: string): string[] {
  const missing: string[] = [];
  if ([...password].length < MIN_PASSWORD_LENGTH) missing.push(`at least ${MIN_PASSWORD_LENGTH} characters`);
  if (!/\p{Ll}/u.test(password)) missing.push("a lowercase letter");
  if (!/\p{Lu}/u.test(password)) missing.push("an uppercase letter");
  if (!/\p{Nd}/u.test(password)) missing.push("a number");
  if (!/[^\p{L}\p{N}\s]/u.test(password)) missing.push("a symbol (like ! ? # - _ .)");
  return missing;
}

/**
 * 20 random symbols from PASSWORD_ALPHABET in groups of five: XXXXX-XXXXX-XXXXX-XXXXX (the dashes are
 * part of the password and count as its symbol). Drawn again until it also has a lowercase letter,
 * an uppercase letter and a number, so it meets the same rule as a chosen password.
 */
export function generatePassword(): string {
  for (;;) {
    const pw = drawPassword();
    if (!passwordProblems(pw).length) return pw;
  }
}

/** One uniform draw: XXXXX-XXXXX-XXXXX-XXXXX from PASSWORD_ALPHABET (exported for the uniformity test). */
export function drawPassword(): string {
  const groups: string[] = [];
  for (let g = 0; g < 4; g++) {
    let part = "";
    for (let i = 0; i < 5; i++) part += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
    groups.push(part);
  }
  return groups.join("-");
}

export interface PasswordArgs {
  password?: string;
  "password-env"?: string;
  "password-stdin"?: boolean;
}

export type PasswordVerb = "backup export" | "key backup" | "backup import" | "backup verify";

export interface PasswordChoice {
  password: string;
  source: "argument" | "env" | "stdin";
}

/** The sources each verb accepts besides the confirmation-generated one (F9 table). */
const SOURCES: Record<PasswordVerb, readonly PasswordChoice["source"][]> = {
  "backup export": ["argument", "env", "stdin"],
  "key backup": ["argument", "stdin"],
  "backup import": ["argument", "env", "stdin"],
  "backup verify": ["argument", "env", "stdin"],
};

export const PASSWORD_PARAMS = [
  { name: "password", type: "string" as const, description: "MCP only: the password the human chose and told you in your direct chat (backup: 6+ characters with a lowercase and an uppercase letter, a number and a symbol). Omit to have one generated. On the command line use --password-stdin." },
  { name: "password-env", type: "string" as const, description: "CLI: name of an environment variable holding the password (read once, then removed)." },
  { name: "password-stdin", type: "boolean" as const, description: "CLI: read the password from standard input." },
];

const viaMcp = () => process.env.UP_MCP_SERVER === "1";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of process.stdin) {
    size += (c as Buffer).length;
    if (size > MAX_STDIN_BYTES) throw new UpError("BAD_ARGS", "the password on standard input is too long");
    chunks.push(Buffer.from(c as Buffer));
  }
  return Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
}

/**
 * The password the human supplied for this run through one of the verb's allowed sources, or undefined when none
 * was given: then `backup export` and `key backup` use the one generated in the EXPORT confirmation, and opening a
 * file asks for its password. A supplied password is registered with the output guard (never repeated in any output).
 */
export async function choosePassword(verb: PasswordVerb, args: PasswordArgs): Promise<PasswordChoice | undefined> {
  const given = [args.password !== undefined, args["password-env"] !== undefined, args["password-stdin"] === true].filter(Boolean).length;
  if (given > 1) throw new UpError("BAD_ARGS", "give only one of --password-stdin, --password-env (CLI) or password (MCP)");
  if (!given) return undefined;
  const source: PasswordChoice["source"] = args.password !== undefined ? "argument" : args["password-env"] !== undefined ? "env" : "stdin";
  if (!SOURCES[verb].includes(source)) throw new UpError("BAD_ARGS", `${verb} does not take a password from ${source === "env" ? "an environment variable" : source}`, { hint: verb === "key backup" ? "omit it to have one generated and shown in the EXPORT confirmation, or pipe the human's own with --password-stdin (CLI) or pass password (MCP)" : "use --password-stdin (CLI) or password (MCP)" });
  if (source !== "argument" && viaMcp()) throw new UpError("BAD_ARGS", `--password-${source} is not available over MCP (standard input carries the protocol)`, { hint: "pass password" });
  let password: string;
  if (source === "argument") password = args.password!;
  else if (source === "env") {
    const name = args["password-env"]!;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new UpError("BAD_ARGS", "--password-env must be the name of an environment variable");
    const v = process.env[name];
    if (!v) throw new UpError("BAD_ARGS", `the environment variable ${name} is not set or empty`);
    delete process.env[name]; // never inherited by anything spawned later
    password = v;
  } else password = await readStdin();
  if (!password) throw new UpError("BAD_ARGS", "the password is empty");
  if (verb === "backup export") {
    const missing = passwordProblems(password);
    if (missing.length) {
      throw new UpError("BAD_ARGS", `the backup password needs ${missing.join(", ")}`, {
        hint: `ask the human for a password they will remember, with at least ${MIN_PASSWORD_LENGTH} characters, a lowercase and an uppercase letter, a number and a symbol; or omit it to have one generated`,
      });
    }
  }
  registerSecret(password);
  return { password, source };
}

/** A hint is public text stored in the file: at most 255 characters and never the password itself. */
export function checkHint(hint: string | undefined, password: string): string | undefined {
  const h = hint?.trim();
  if (!h) return undefined;
  if ([...h].length > 255) throw new UpError("BAD_ARGS", "the password hint is longer than 255 characters");
  if (h.includes(password) || h.replace(/[-\s]/g, "").includes(password.replace(/[-\s]/g, ""))) throw new UpError("BAD_ARGS", "the password hint contains the password; the hint is stored unencrypted in the file");
  return h;
}

// Approval core (2.0.0, plan WP1): one-time codes bound to the exact action.
//
// Inside the limits the agent acts alone (--yes, policy.ts). Above them, the skill issues a short code
// (K7M-4QX) bound to the digest of the exact action and its kind, shows it in `details.approval.say`,
// and accepts it once, for that action only, for five minutes. Approving never raises a limit.
//
// Honest limit: in chat the agent is the messenger and sees the code. The code stops accidents, a blanket
// "yes" in any words, replay, approving a swapped or changed action and stale approvals, and it leaves an
// audit trail. It does NOT stop an agent that has been told (by a person or by text planted in fetched
// content) to request a preview and copy the code from its own tool output. Only the on-chain limits stop that.
//
// Pending store: $UP_HOME/approvals/pending.json (0600), changed only under the "approvals" lock. The code
// itself is never stored or logged: an entry holds a salted hash of it. The only secret ever held there is a
// confirmation-generated backup password, encrypted with a key derived from the code (about 30 bits: this keeps
// a casual read of the file from showing it; it is not a wall against a local attacker).
//
// This module is a lazy chunk of the bundle (lib/approval.mjs): import it with import() only.
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ApprovalKind, ApprovalOffer, ConsentRequest, Decision, Hex, VerbContext } from "./types.ts";
import { appendFile } from "node:fs/promises";
import { ALWAYS_HUMAN_VERBS, loadPolicy, policyAllows, utcDay, type DailyCounter, type DelegationPolicy } from "./policy.ts";
import { ensureDir, paths, readJson, writeJson } from "./home.ts";
import { toJson } from "./json.ts";
import { UpError } from "./errors.ts";
import { writeFileAtomic, isJsonObject } from "./home.ts";
import { withLock } from "./lock.ts";
import { releaseKeys } from "./json.ts";
import { assertNothingSecretToWrite, registerSecret, registerSecretAfterOutput } from "./secret-guard.ts";
import { x402Suspension } from "../x402/suspension.ts";
import { guardTokenMoves } from "./token-guard.ts";
import { generatePassword } from "../backup/password.ts";
import { VERB_APPROVAL_KINDS } from "./approval-kinds.ts";

/** 30 symbols without look-alikes (no 0 O 1 I L U): six of them are about 7×10^8 codes. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LENGTH = 6;
export const CODE_TTL_MS = 5 * 60_000;
export const MAX_ATTEMPTS_PER_CODE = 3;
export const MAX_WRONG_WINDOW = 10;
export const WRONG_WINDOW_MS = 10 * 60_000;
export const MAX_PENDING = 20;
/** How long a used, expired, replaced or cleared code is remembered, so the error can say which happened. */
const HISTORY_MS = 30 * 60_000;
const SENSITIVE: readonly ApprovalKind[] = ["LIMIT", "LEVEL", "CONFIG", "KEYSTORE", "EXPORT"];
const KIND_WORDS: readonly string[] = SENSITIVE;

export type InvalidReason = "wrong" | "used" | "expired" | "replaced-by-newer" | "cleared-after-wrong-attempts" | "wrong-kind";

// ---------------------------------------------------------------------------
// Clock (tests replace it)
// ---------------------------------------------------------------------------

let clock: () => number = () => Date.now();
/** Test hook: a fake clock (undefined restores the real one). */
export function setApprovalClock(fn?: () => number): void {
  clock = fn ?? (() => Date.now());
}

// ---------------------------------------------------------------------------
// Kinds
// ---------------------------------------------------------------------------

/** The kind of a request: its own, else the verb table, else the risk class. Never "none" for a request. */
export function resolveKind(req: Pick<ConsentRequest, "kind" | "verb" | "risk">): ApprovalKind {
  if (req.kind) return req.kind;
  const listed = VERB_APPROVAL_KINDS[req.verb];
  if (listed && listed !== "none") return listed;
  if (req.risk === "config") return "CONFIG";
  if (req.risk === "secret") return "KEYSTORE";
  return "action";
}

export const isSensitive = (k: ApprovalKind) => k !== "action";

// ---------------------------------------------------------------------------
// Codes
// ---------------------------------------------------------------------------

export function newCode(): string {
  let c = "";
  for (let i = 0; i < CODE_LENGTH; i++) c += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return c;
}

/** "K7M4QX" → "K7M-4QX". */
export const showCode = (c: string) => `${c.slice(0, 3)}-${c.slice(3)}`;

export interface ParsedApproval {
  code: string;
  /** The kind word in front, if any (LIMIT, LEVEL, CONFIG, KEYSTORE, EXPORT). */
  word?: ApprovalKind;
}

/**
 * Reads --approval / MCP `approval`. Normalises case, spaces and hyphens ("k7m 4qx" → K7M4QX) and an optional
 * kind word in front. Anything that is not a code (free text such as "yes, go ahead") is refused with
 * APPROVAL_CODE_REQUIRED: in 2.0.0 the human's words never approve anything.
 */
export function parseApproval(input: string | undefined): ParsedApproval | undefined {
  if (input === undefined) return undefined;
  const raw = String(input).trim();
  if (raw === "") return undefined;
  const m = /^(?:([A-Za-z]+)[\s:]+)?([A-Za-z0-9][A-Za-z0-9\s-]*)$/.exec(raw);
  let word: string | undefined;
  let rest = raw;
  if (m && m[1] && KIND_WORDS.includes(m[1].toUpperCase())) {
    word = m[1].toUpperCase();
    rest = m[2];
  }
  const code = rest.replace(/[\s-]+/g, "").toUpperCase();
  if (code.length !== CODE_LENGTH || [...code].some((ch) => !CODE_ALPHABET.includes(ch))) {
    throw new UpError("APPROVAL_CODE_REQUIRED", "--approval takes the one-time code the human replied with (like K7M-4QX), not words: in 2.0.0 free text never approves anything", {
      hint: "run the same command without --approval: the refusal (or a --dry-run preview) carries details.approval with a code and a sentence to show the human. Pass a code only when it appears in the human's own message; never type, guess or reuse one",
      details: { reason: "not-a-code" },
    });
  }
  return { code, ...(word ? { word: word as ApprovalKind } : {}) };
}

// ---------------------------------------------------------------------------
// Digest
// ---------------------------------------------------------------------------

/** Canonical JSON: sorted keys, bigint as decimal string, undefined dropped, Uint8Array as 0x hex. */
export function canonical(v: unknown): string {
  if (typeof v === "bigint") return JSON.stringify(v.toString());
  if (v instanceof Uint8Array) return JSON.stringify("0x" + Buffer.from(v).toString("hex"));
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? "null" : canonical(x))).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined && typeof o[k] !== "function").sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

/** Lowercases hex addresses and calldata so a checksum change never changes the digest. */
const lowerHex = (s: unknown) => (typeof s === "string" && /^0x[0-9a-fA-F]*$/.test(s) ? s.toLowerCase() : s);

/**
 * The digest body of a request. Write/admin actions: every resolved call (to, value, data, operation), plus the
 * relay validity duration and the user-operation fee ceiling. Otherwise the request's `body` (quote fields, the
 * resulting policy hash …). With neither: target, value and selector, and the confirmation (`summary`) only when
 * the call carries no CLI/MCP arguments. The verb's normalised arguments (`verbArgs`) are always part of it.
 */
export function digestBody(req: ConsentRequest): unknown {
  const calls = req.calls?.map((c) => ({ to: lowerHex(c.to), value: c.value, data: lowerHex(c.data), operation: c.operation }));
  return {
    ...(calls?.length ? { calls } : {}),
    ...(req.body !== undefined ? { body: req.body } : {}),
    // without calls or a body: the verb's arguments (CLI/MCP) bind the intent, plus what the verb resolved them to;
    // the confirmation itself only for direct calls without arguments (it may carry display values such as gas)
    ...(!calls?.length && req.body === undefined ? { value: req.value, target: lowerHex(req.target), selector: lowerHex(req.selector), ...(req.verbArgs === undefined ? { summary: req.summary } : {}) } : {}),
    ...(req.relayValidity !== undefined ? { relayValidity: req.relayValidity } : {}),
    ...(req.feeCeiling !== undefined ? { feeCeiling: req.feeCeiling } : {}),
    ...(req.passwordSource !== undefined ? { passwordSource: req.passwordSource } : {}),
    ...(req.outside !== undefined ? { outside: req.outside } : {}),
    ...(req.needsHuman !== undefined ? { needsHuman: req.needsHuman } : {}),
    ...(req.verbArgs !== undefined ? { args: req.verbArgs } : {}),
  };
}

/** SHA-256 over canonical JSON of { verb, kind, chainId, profile, signer, body }. */
export function digestOf(req: ConsentRequest, kind = resolveKind(req)): string {
  const action = { v: 2, verb: req.verb, kind, chainId: req.chainId ?? null, profile: lowerHex(req.profile) ?? null, signer: lowerHex(req.signer) ?? null, body: digestBody(req) };
  return createHash("sha256").update(canonical(action)).digest("hex");
}

// ---------------------------------------------------------------------------
// Pending store
// ---------------------------------------------------------------------------

interface Sealed {
  salt: string;
  iv: string;
  tag: string;
  data: string;
}

interface Entry {
  kind: ApprovalKind;
  digest: string;
  /** hex salt of codeHash */
  salt: string;
  codeHash: string;
  issuedAt: number;
  expiresAt: number;
  attempts: number;
  /** EXPORT with a generated password: the password, encrypted with a key derived from the code. */
  generatedPassword?: Sealed;
}

interface Past {
  digest: string;
  salt: string;
  codeHash: string;
  reason: Exclude<InvalidReason, "wrong" | "wrong-kind">;
  at: number;
}

interface Store {
  version: 1;
  entries: Entry[];
  /** times of wrong codes (any digest), for the ten-in-ten-minutes rule */
  wrong: number[];
  /** recently ended codes, so the error can say which happened (hashes only) */
  past: Past[];
}

export const pendingFile = (home: string) => join(home, "approvals", "pending.json");
const empty = (): Store => ({ version: 1, entries: [], wrong: [], past: [] });

function validStore(v: unknown): v is Store {
  if (!isJsonObject(v) || v.version !== 1 || !Array.isArray(v.entries) || !Array.isArray(v.wrong) || !Array.isArray(v.past)) return false;
  return v.entries.every((e) => isJsonObject(e) && typeof e.digest === "string" && typeof e.codeHash === "string" && typeof e.salt === "string" && typeof e.expiresAt === "number" && typeof e.attempts === "number" && typeof e.kind === "string");
}

/** The store, and whether it was damaged (a damaged file approves nothing and is reset with a warning). */
async function readStore(home: string): Promise<{ store: Store; damaged: boolean }> {
  let text: string;
  try {
    text = await readFile(pendingFile(home), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { store: empty(), damaged: false };
    return { store: empty(), damaged: true };
  }
  try {
    const v = JSON.parse(text);
    return validStore(v) ? { store: v, damaged: false } : { store: empty(), damaged: true };
  } catch {
    return { store: empty(), damaged: true };
  }
}

async function writeStore(home: string, s: Store): Promise<void> {
  await writeFileAtomic(pendingFile(home), JSON.stringify(s) + "\n", 0o600);
}

/** Drops ended entries (remembered in `past`) and old history. */
function prune(s: Store, now: number): void {
  for (const e of s.entries) if (e.expiresAt <= now) s.past.push({ digest: e.digest, salt: e.salt, codeHash: e.codeHash, reason: "expired", at: now });
  s.entries = s.entries.filter((e) => e.expiresAt > now);
  s.wrong = s.wrong.filter((t) => now - t < WRONG_WINDOW_MS);
  s.past = s.past.filter((p) => now - p.at < HISTORY_MS).slice(-200);
}

const hashCode = (salt: string, digest: string, code: string) => createHash("sha256").update(`up-approval-code\0${salt}\0${digest}\0${code}`).digest("hex");
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));

/** The password key: scrypt of the code with its own salt and context (never the stored code hash). */
function passwordKey(code: string, digest: string, salt: Buffer): Buffer {
  return scryptSync(`up-approval-password\0${digest}\0${code}`, salt, 32, { N: 1 << 14, r: 8, p: 1 });
}

function seal(password: string, code: string, digest: string): Sealed {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", passwordKey(code, digest, salt), iv);
  const data = Buffer.concat([c.update(password, "utf8"), c.final()]);
  return { salt: salt.toString("hex"), iv: iv.toString("hex"), tag: c.getAuthTag().toString("hex"), data: data.toString("hex") };
}

function unseal(s: Sealed, code: string, digest: string): string {
  const d = createDecipheriv("aes-256-gcm", passwordKey(code, digest, Buffer.from(s.salt, "hex")), Buffer.from(s.iv, "hex"));
  d.setAuthTag(Buffer.from(s.tag, "hex"));
  return Buffer.concat([d.update(Buffer.from(s.data, "hex")), d.final()]).toString("utf8");
}

// ---------------------------------------------------------------------------
// Wording
// ---------------------------------------------------------------------------

/** Fixed, explicit wording for the sensitive kinds (what approving does). */
export const KIND_WORDING: Readonly<Record<ApprovalKind, string>> = {
  action: "",
  LIMIT: "This changes my limits: what I may do on my own without asking you.",
  LEVEL: "This changes my autonomy level: what I may do on my own without asking you.",
  CONFIG: "This changes which relayer, network endpoint or profile I trust and act for.",
  KEYSTORE: "This changes my keys or where they are stored.",
  EXPORT: "This makes a copy of my keys. Whoever has the file and its password controls my profile. This cannot be undone.",
};

const short = (a: string) => (/^0x[0-9a-fA-F]{40}$/.test(a) ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/** One call in plain words, from the digested fields (what the code approves). */
function describeCall(c: { to: string; value: bigint; data: string }, unit: string): string {
  const parts: string[] = [];
  if (c.value > 0n) parts.push(`send ${c.value} wei ${unit}`.trim());
  if (c.data && c.data !== "0x") parts.push(`call function ${c.data.slice(0, 10)}`);
  return `${parts.length ? parts.join(" and ") : "call"} ${c.value > 0n && !(c.data && c.data !== "0x") ? "to" : "on"} ${short(c.to)}`;
}

/**
 * The sentence of what is approved, built from the same request the digest binds: the verb's own sentence, else
 * every call (recipient, amount, function), else the confirmation's effect or description, always with the profile,
 * the chain, a relay window and a bundler when they are part of it.
 */
export function describeAction(req: ConsentRequest): string {
  const where = req.chainId !== undefined ? ` on chain ${req.chainId}` : "";
  if (req.describe) return `${req.describe}${req.describe.includes("chain") ? "" : where}`;
  const s = req.summary ?? {};
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  let what: string;
  if (req.calls?.length) {
    const calls = req.calls.slice(0, 3).map((c) => describeCall(c, "")).join("; ");
    what = `${req.calls.length > 1 ? `do ${req.calls.length} calls: ` : ""}${calls}${req.calls.length > 3 ? `; and ${req.calls.length - 3} more` : ""}`;
    // the decoded call the verb built (e.g. "LSP7 transfer of 5 PT to 0x…"), next to the raw calls it was built from
    const described = str(s.description);
    if (described) what = `${described}: ${what}`;
  } else {
    what = str(s.effect) ?? str(s.action) ?? str(s.description) ?? (req.target ? `${req.value && req.value > 0n ? `send ${req.value} wei to` : "act on"} ${short(req.target)}` : `run "${req.verb}"`);
  }
  const total = str(s.totalValueFormatted);
  const extras = [
    total && req.calls?.some((c) => c.value > 0n) ? `total ${total}` : undefined,
    req.profile ? `as profile ${short(req.profile)}` : undefined,
    req.relayValidity !== undefined ? `relay window ${req.relayValidity === "unlimited" ? "unlimited" : `${req.relayValidity} s`}` : undefined,
    typeof (s.bundlerOverride as { bundler?: unknown } | undefined)?.bundler === "string" ? `through bundler ${(s.bundlerOverride as { bundler: string }).bundler}` : undefined,
  ].filter(Boolean);
  return `${what}${extras.length ? ` (${extras.join(", ")})` : ""}${where} [${req.verb}]`;
}

function sayFor(req: ConsentRequest, kind: ApprovalKind, reply: string, password?: string): string {
  const head = kind === "action" ? `I want to ${describeAction(req)}.` : `${KIND_WORDING[kind]} I want to ${describeAction(req)}.`;
  const pw = password ? ` The backup password will be ${password} (write it down now; I will not repeat it with the file).` : "";
  const why = req.needsHuman || req.outside ? ` (${[req.needsHuman, req.outside].filter(Boolean).join("; ")})` : "";
  return `${head}${why}${pw} If that's OK, reply with \`${reply}\` (valid 5 minutes, only for this).`;
}

// ---------------------------------------------------------------------------
// Issue and consume
// ---------------------------------------------------------------------------

export interface IssueOptions {
  /** EXPORT: generate the backup password now and show it in `say` (passwordSource "generated"). */
  generatePassword?: boolean;
}

/**
 * Issues a new code for this exact action. A new request for the same digest replaces the older code; at most
 * MAX_PENDING codes wait (the oldest go first). For EXPORT with a generated password the password is part of `say`
 * (released through the output layer) and is registered with the output guard right after that response is written.
 */
export async function issueCode(home: string, req: ConsentRequest, opts: IssueOptions = {}): Promise<ApprovalOffer> {
  const kind = resolveKind(req);
  const digest = digestOf(req, kind);
  const code = newCode();
  const salt = randomBytes(16).toString("hex");
  const now = clock();
  const generate = opts.generatePassword ?? (kind === "EXPORT" && req.passwordSource === "generated");
  const password = generate ? generatePassword() : undefined;
  await withLock(home, "approvals", async () => {
    const { store } = await readStore(home); // a damaged store is reset here (a fresh one is written)
    prune(store, now);
    for (const e of store.entries.filter((x) => x.digest === digest)) store.past.push({ digest, salt: e.salt, codeHash: e.codeHash, reason: "replaced-by-newer", at: now });
    store.entries = store.entries.filter((x) => x.digest !== digest);
    while (store.entries.length >= MAX_PENDING) {
      const old = store.entries.shift()!;
      store.past.push({ digest: old.digest, salt: old.salt, codeHash: old.codeHash, reason: "replaced-by-newer", at: now });
    }
    store.entries.push({ kind, digest, salt, codeHash: hashCode(salt, digest, code), issuedAt: now, expiresAt: now + CODE_TTL_MS, attempts: 0, ...(password ? { generatedPassword: seal(password, code, digest) } : {}) });
    await writeStore(home, store);
  });
  const reply = isSensitive(kind) ? `${kind} ${showCode(code)}` : showCode(code);
  const offer: ApprovalOffer = { code: showCode(code), kind, reply, expiresAt: new Date(now + CODE_TTL_MS).toISOString(), say: sayFor(req, kind, reply, password) };
  if (password) {
    releaseKeys(offer, "say");
    registerSecretAfterOutput(password); // after the one response that shows it (secret-guard flushAfterOutput)
  }
  return offer;
}

function invalid(reason: InvalidReason): UpError {
  const what: Record<InvalidReason, string> = {
    wrong: "the code does not match this action (a typo, or a code for another action or other details)",
    used: "the code was already used (a code works once)",
    expired: "the code expired (codes work for 5 minutes)",
    "replaced-by-newer": "a newer code was issued for this action, which replaced this one",
    "cleared-after-wrong-attempts": "too many wrong codes were tried, so all waiting codes were cleared",
    "wrong-kind": "the code was given without, or with the wrong, kind word (e.g. LIMIT K7M-4QX)",
  };
  return new UpError("APPROVAL_CODE_INVALID", `approval code not accepted: ${what[reason]}`, {
    hint: "nothing was sent. Tell the human what happened, run the same command without --approval to get a new code, show its details.approval.say and wait for their reply",
    details: { reason },
  });
}

/**
 * Checks a code for this exact action and consumes it, inside the approvals lock, before anything is sent: two
 * processes with one code → exactly one gets the decision. Throws APPROVAL_CODE_INVALID with details.reason.
 * Returns the generated password of an EXPORT code (registered with the output guard as soon as it is decrypted).
 */
export async function consumeCode(home: string, req: ConsentRequest, given: ParsedApproval): Promise<{ digest: string; kind: ApprovalKind; generatedPassword?: string }> {
  const kind = resolveKind(req);
  const digest = digestOf(req, kind);
  const now = clock();
  return withLock(home, "approvals", async () => {
    const { store, damaged } = await readStore(home);
    if (damaged) {
      await writeStore(home, empty());
      throw new UpError("APPROVAL_CODE_INVALID", "the approval store was damaged; it was reset and no code was accepted", { hint: "run the same command without --approval to get a new code for the human", details: { reason: "wrong" } });
    }
    prune(store, now);
    const entry = store.entries.find((e) => e.digest === digest);
    const matches = !!entry && sameHash(entry.codeHash, hashCode(entry.salt, digest, given.code));
    const wordOk = isSensitive(kind) ? given.word === kind : given.word === undefined;
    if (entry && matches && wordOk) {
      store.entries = store.entries.filter((e) => e !== entry);
      store.past.push({ digest, salt: entry.salt, codeHash: entry.codeHash, reason: "used", at: now });
      let generatedPassword: string | undefined;
      if (entry.generatedPassword) {
        generatedPassword = unseal(entry.generatedPassword, given.code, digest);
        registerSecret(generatedPassword); // N1: before any output of this (possibly new) process
      }
      await writeStore(home, store);
      return { digest, kind, ...(generatedPassword ? { generatedPassword } : {}) };
    }
    // not accepted: say why, count the attempt
    let reason: InvalidReason = "wrong";
    if (entry && matches && !wordOk) reason = "wrong-kind";
    else {
      const past = [...store.past].reverse().find((p) => p.digest === digest && sameHash(p.codeHash, hashCode(p.salt, digest, given.code)));
      if (past) reason = past.reason;
    }
    if (reason === "wrong" || reason === "wrong-kind") {
      store.wrong.push(now);
      if (entry) {
        entry.attempts += 1;
        if (entry.attempts >= MAX_ATTEMPTS_PER_CODE) {
          store.entries = store.entries.filter((e) => e !== entry);
          store.past.push({ digest, salt: entry.salt, codeHash: entry.codeHash, reason: "cleared-after-wrong-attempts", at: now });
        }
      }
      if (store.wrong.length >= MAX_WRONG_WINDOW) {
        for (const e of store.entries) store.past.push({ digest: e.digest, salt: e.salt, codeHash: e.codeHash, reason: "cleared-after-wrong-attempts", at: now });
        store.entries = [];
        store.wrong = [];
      }
    }
    await writeStore(home, store);
    throw invalid(reason);
  });
}

/** Removes every waiting code (and its generated password). */
export async function clearPending(home: string): Promise<void> {
  await withLock(home, "approvals", () => writeStore(home, empty()));
}

// ---------------------------------------------------------------------------
// Host decisions (provider interface; session D implements host-elicitation, WP3)
// ---------------------------------------------------------------------------

/** What the host box answered. accept → decision "host"; decline → refused; unavailable (cancel, timeout, error, no capability) → the code. */
export type HostAnswer = "accept" | "decline" | "unavailable";

/** An approval provider besides the chat code. Only kind `action` is ever offered to one. */
export interface HostApprovalProvider {
  readonly id: "host-elicitation";
  /** Shows `say` to the human in the host's own box (never asks for secrets) and returns their answer. */
  confirm(ask: { kind: "action"; say: string; digest: string; summary: Record<string, unknown> }): Promise<HostAnswer>;
}

/** The environment variable a human sets in the host's MCP server configuration to allow the host box. */
export const HOST_CONFIRM_ENV = "UP_HOST_CONFIRM";

let host: { enabled: boolean; provider?: HostApprovalProvider } = { enabled: false };

/**
 * The host-box switch. Set ONCE by the MCP server at start from process.env.UP_HOST_CONFIRM === "1"; no verb,
 * config.json key or tool argument reaches it. Without a provider (session D) it stays unused.
 */
export function configureHostApproval(enabled: boolean, provider?: HostApprovalProvider): void {
  host = { enabled, provider };
}

export function hostApprovalState(): { enabled: boolean; provider?: string } {
  return { enabled: host.enabled, ...(host.provider ? { provider: host.provider.id } : {}) };
}

/** Asks the host box, only for kind `action`, only when the human switched it on and a provider exists. */
export async function askHost(req: ConsentRequest, kind: ApprovalKind): Promise<HostAnswer> {
  if (kind !== "action" || !host.enabled || !host.provider) return "unavailable";
  try {
    return await host.provider.confirm({ kind: "action", say: `I want to ${describeAction(req)}.${req.needsHuman || req.outside ? ` (${[req.needsHuman, req.outside].filter(Boolean).join("; ")})` : ""} Allow this once?`, digest: digestOf(req, kind), summary: req.summary });
  } catch {
    return "unavailable";
  }
}

// ---------------------------------------------------------------------------
// The decision (called by policy.ts requireConsent)
// ---------------------------------------------------------------------------

/** The selector of a call's data ("0x" for a plain value transfer). */
const selectorOf = (data: Hex | undefined): Hex => ((data && data.length >= 10 ? data.slice(0, 10).toLowerCase() : "0x") as Hex);

/**
 * Why the delegated policy does not cover this request on its own (undefined: inside the limits). Checks the
 * request and every one of its calls (SKILL-09: one disallowed call in a batch is never hidden behind the
 * first), the token guard for writes, and the day's count.
 */
async function outsideLimits(ctx: VerbContext, policy: DelegationPolicy, req: ConsentRequest): Promise<string | undefined> {
  const top = policyAllows(policy, req);
  if (!top.ok) return top.reason;
  for (const c of req.calls ?? []) {
    const v = policyAllows(policy, { ...req, calls: undefined, outside: undefined, target: c.to, selector: selectorOf(c.data), value: c.value });
    if (!v.ok) return `call to ${c.to}: ${v.reason}`;
  }
  if (req.risk === "write") {
    try {
      await guardTokenMoves(ctx, policy, req);
    } catch (e) {
      if (e instanceof UpError && e.code === "POLICY_DENIED") return e.message.replace(/^outside the delegated policy: /, "");
      throw e;
    }
  }
  const c = await readJson<DailyCounter>(paths.cache(ctx.home, "daily-counter.json"), { day: utcDay(), count: 0 });
  if (c.day === utcDay() && c.count >= policy.maxTxPerDay) return `daily limit of ${policy.maxTxPerDay} autonomous actions reached`;
  return undefined;
}

/** Why only the human can allow this request, whatever --yes says (undefined: the policy may cover it). */
function humanOnly(policy: DelegationPolicy, req: ConsentRequest, kind: ApprovalKind): string | undefined {
  if (req.needsHuman) return req.needsHuman;
  // LIMIT, LEVEL, CONFIG, KEYSTORE and EXPORT always need the typed code, whatever the risk class or --yes say
  if (kind !== "action") return `${KIND_WORDING[kind].replace(/^This /, "it ").replace(/\.$/, "")}`;
  if (req.risk === "secret") return "it touches the agent's keys";
  if (req.risk === "config") return "it changes which relayer, endpoint or profile the skill trusts";
  if (ALWAYS_HUMAN_VERBS.has(req.verb)) return req.verb === "policy set" ? "it changes the agent's limits" : "it changes which contract is the human's profile on a chain";
  if (req.risk === "admin" && !policy.allowAdmin) return "it changes control of the profile";
  return undefined;
}

async function countAction(home: string): Promise<void> {
  const counterFile = paths.cache(home, "daily-counter.json");
  const c = await readJson<DailyCounter>(counterFile, { day: utcDay(), count: 0 });
  const cur = c.day === utcDay() ? c : { day: utcDay(), count: 0 };
  await writeJson(counterFile, { day: cur.day, count: cur.count + 1 });
}

async function auditDecision(home: string, d: Decision, req: ConsentRequest): Promise<void> {
  await ensureDir(home);
  // decision is policy, code or host; never a code, a password or free text (a verb with an audit summary,
  // x402 pay, keeps its resource URL out of the log)
  // the decision fields come last, so no summary field can overwrite them
  const line = toJson({ at: new Date().toISOString(), ...(req.auditSummary ?? req.summary), action: req.verb, risk: req.risk, chainId: req.chainId, decision: d.via, kind: d.kind, digest: d.digest }, false) + "\n";
  assertNothingSecretToWrite(line, "the audit log");
  await appendFile(paths.audit(home), line, { mode: 0o600 });
}

/**
 * The one decision for an action (plan WP1). Order:
 *  1. local/read: no consent.
 *  2. refusals no approval can lift (the 1.1.1 x402 suspension) before any code is issued or checked.
 *  3. --approval that is not a code: APPROVAL_CODE_REQUIRED (free text never approves anything).
 *  4. --dry-run: nothing is sent; when the action would need approval, the preview issues its code.
 *  5. inside the limits with --yes: decision "policy" (the day's count goes up).
 *  6. a valid code for this exact action and kind: decision "code" (consumed now, before anything is sent).
 *  7. kind action, the host box switched on by the human (MCP, WP3): decision "host".
 *  8. otherwise CONSENT_REQUIRED (POLICY_DENIED with --yes) carrying a new code in details.approval.
 * Approving never raises a limit: a code approves one action and counts toward the day's actions.
 */
export async function decide(ctx: VerbContext, approvalInput: string | undefined, req: ConsentRequest): Promise<Decision> {
  const home = ctx.home;
  const flags = ctx.flags;
  const kind = resolveKind(req);
  if (req.verb === "x402 pay") {
    if (await x402Suspension(home)) throw new UpError("POLICY_DENIED", "x402 payments are suspended: paid content contained this agent's own key, so the key is likely leaked", { hint: "tell the human; only a LIMIT-coded up policy set lifts it, after the key is replaced", details: { reason: "X402_SUSPENDED" } });
  }
  const given = parseApproval(approvalInput);
  const policy = await loadPolicy(home);
  const block = { action: req.verb, risk: req.risk, chainId: req.chainId, ...req.summary };
  const digest = digestOf(req, kind);
  const human = humanOnly(policy, req, kind);
  const reason = human ?? (await outsideLimits(ctx, policy, req));

  if (flags.dryRun) {
    if (!reason) return { via: "preview", kind, digest };
    return { via: "preview", kind, digest, approval: await issueCode(home, req) };
  }
  if (!reason && flags.yes) {
    const d: Decision = { via: "policy", kind, digest };
    await countAction(home);
    await auditDecision(home, d, req);
    return d;
  }
  if (given) {
    const r = await consumeCode(home, req, given);
    const d: Decision = { via: "code", kind, digest: r.digest, ...(r.generatedPassword ? { generatedPassword: r.generatedPassword } : {}) };
    await countAction(home);
    await auditDecision(home, d, req);
    return d;
  }
  if (!reason) {
    throw new UpError("CONSENT_REQUIRED", `"${req.verb}" is inside the delegated limits: re-run with --yes`, { hint: "add --yes; no code is needed inside the limits", details: { confirmation: block } });
  }
  const host = await askHost(req, kind);
  if (host === "accept") {
    const d: Decision = { via: "host", kind, digest };
    await countAction(home);
    await auditDecision(home, d, req);
    return d;
  }
  if (host === "decline") throw new UpError("CONSENT_REQUIRED", "the human declined this action in the host's confirmation box", { hint: "treat it as a no; do not ask again unless the human brings it up", details: { confirmation: block, reason: "host-declined" } });
  const approval = await issueCode(home, req);
  const hint = `show the human details.confirmation in plain words, then details.approval.say verbatim, and wait. Re-run the same command with --approval "<the code from their reply>" only when the code appears in their own message; never type, guess or reuse a code. Approving lets this one action through and never changes the limits`;
  if (flags.yes && !human) throw new UpError("POLICY_DENIED", `outside the delegated policy: ${reason}`, { hint, details: { confirmation: block, approval } });
  throw new UpError("CONSENT_REQUIRED", `"${req.verb}" needs the human's approval: ${reason}`, { hint, details: { confirmation: block, approval } });
}


export type { Decision };

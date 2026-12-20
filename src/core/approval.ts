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
import type { ApprovalKind, ApprovalOffer, ConsentCall, ConsentRequest, Decision, VerbContext } from "./types.ts";
import { appendFile } from "node:fs/promises";
import { ALWAYS_HUMAN_VERBS, loadPolicy, type DelegationPolicy } from "./policy.ts";
import { ensureDir, paths } from "./home.ts";
import { toJson } from "./json.ts";
import { UpError } from "./errors.ts";
import { writeFileAtomic, isJsonObject } from "./home.ts";
import { withLock } from "./lock.ts";
import { releaseKeys } from "./json.ts";
import { assertNothingSecretToWrite, registerSecret, registerSecretAfterOutput } from "./secret-guard.ts";
import { x402Suspension } from "../x402/suspension.ts";
import { evaluatePolicy, limitReasonOf, recordAction } from "./policy-eval.ts";
import { generatePassword } from "../backup/password.ts";
import { VERB_APPROVAL_KINDS } from "./approval-kinds.ts";
import { createRegistry } from "../chain/registry.ts";
import { readConfigFile } from "./context.ts";
import { loadExplain } from "../explain/load.ts";
import type { Explanation } from "../explain/types.ts";
import type { LimitReason } from "../explain/say.ts";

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
  // a step suffix ("ownership renounce (start)") keeps the step in the digest and the verb's row in the table
  const listed = VERB_APPROVAL_KINDS[req.verb] ?? VERB_APPROVAL_KINDS[req.verb.replace(/ \([^)]*\)$/, "")];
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
 * kind word in front. What a phone keyboard or a chat adds around a code is dropped (UX review N3): quotes and
 * backticks around it, a full stop or exclamation mark after it. Anything that is not a code (free text such as
 * "yes, go ahead") is refused with APPROVAL_CODE_REQUIRED: in 2.0.0 the human's words never approve anything.
 */
export function parseApproval(input: string | undefined): ParsedApproval | undefined {
  if (input === undefined) return undefined;
  // nothing given is "no approval"; something given that is only quotes or punctuation is not a code (refused below)
  if (String(input).trim() === "") return undefined;
  const raw = String(input).trim().replace(/^[`'"“”‘’\s]+|[`'"“”‘’\s.!]+$/g, "");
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
 * The digest body of a request: every resolved call (to, value, data, operation), the request's `body` (what the verb
 * resolved: quote fields, the resulting policy hash, a backup file's SHA-256 and keys …), target, value and selector
 * whenever they are set, the relay validity duration and the user-operation fee ceiling. The confirmation (`summary`)
 * only when there are no calls, no body and no CLI/MCP arguments. The verb's normalised arguments (`verbArgs`) always.
 */
export function digestBody(req: ConsentRequest): unknown {
  const calls = req.calls?.map((c) => ({ to: lowerHex(c.to), value: c.value, data: lowerHex(c.data), operation: c.operation }));
  return {
    ...(calls?.length ? { calls } : {}),
    ...(req.body !== undefined ? { body: req.body } : {}),
    // what the verb resolved its arguments to (always, also next to calls or a body, so a body never unbinds them)
    ...(req.value !== undefined ? { value: req.value } : {}),
    ...(req.target !== undefined ? { target: lowerHex(req.target) } : {}),
    ...(req.selector !== undefined ? { selector: lowerHex(req.selector) } : {}),
    // the confirmation itself only for direct calls without calls, body or arguments (it may carry display values such as gas)
    ...(!calls?.length && req.body === undefined && req.verbArgs === undefined ? { summary: req.summary } : {}),
    ...(req.relayValidity !== undefined ? { relayValidity: relayWindow(req.relayValidity) } : {}),
    ...(req.feeCeiling !== undefined ? { feeCeiling: req.feeCeiling } : {}),
    ...(req.passwordSource !== undefined ? { passwordSource: req.passwordSource } : {}),
    ...(req.outside !== undefined ? { outside: req.outside } : {}),
    ...(req.needsHuman !== undefined ? { needsHuman: req.needsHuman } : {}),
    ...(req.verbArgs !== undefined ? { args: req.verbArgs } : {}),
  };
}

/**
 * A relay validity duration as one canonical value: "unlimited", or whole seconds as a bigint (a number and a bigint of
 * the same duration bind the same digest). A negative, fractional or non-finite duration is refused (fail closed).
 */
export function relayWindow(v: bigint | number | "unlimited"): bigint | "unlimited" {
  if (v === "unlimited") return v;
  if (typeof v === "number" && !Number.isSafeInteger(v)) throw new UpError("BAD_ARGS", `invalid relay validity duration ${v}`);
  const b = BigInt(v);
  if (b < 0n) throw new UpError("BAD_ARGS", `invalid relay validity duration ${b} s: the window ends before it starts`);
  return b;
}

/** An inner request binds no relay window, or the one the approved request named. */
export const sameRelayWindow = (top: ConsentRequest, req: ConsentRequest) => req.relayValidity === undefined || (top.relayValidity !== undefined && String(req.relayValidity) === String(top.relayValidity));

/**
 * The covers() of withinApproved: an inner request is a step of the approved plan `top` only when it is on the same chain
 * and profile, binds no other relay window, and each of its calls is one of the plan's calls (`top.calls`) or its
 * payload is the plan's payload (`top.body.payload`).
 */
export function stepsOf(top: ConsentRequest, req: ConsentRequest): boolean {
  const key = (c: ConsentCall) => `${c.to.toLowerCase()}|${c.value}|${c.data.toLowerCase()}|${c.operation ?? ""}`;
  const payloadOf = (r: ConsentRequest) => {
    const p = (r.body as { payload?: unknown } | undefined)?.payload;
    return typeof p === "string" ? p.toLowerCase() : undefined;
  };
  if (req.chainId !== top.chainId || !sameRelayWindow(top, req)) return false;
  if (req.profile !== undefined && top.profile !== undefined && req.profile.toLowerCase() !== top.profile.toLowerCase()) return false;
  const calls = new Set((top.calls ?? []).map(key));
  if (req.calls?.length) return req.calls.every((c) => calls.has(key(c)));
  return payloadOf(top) !== undefined && payloadOf(req) === payloadOf(top);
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

const isHex = (v: unknown, bytes?: number): v is string => typeof v === "string" && (bytes === undefined ? /^(?:[0-9a-f]{2})+$/.test(v) : v.length === bytes * 2 && /^[0-9a-f]+$/.test(v));
const isTime = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const KINDS: readonly string[] = ["action", ...SENSITIVE];
const PAST_REASONS: readonly string[] = ["used", "expired", "replaced-by-newer", "cleared-after-wrong-attempts"];

function validSealed(v: unknown): v is Sealed {
  return isJsonObject(v) && isHex(v.salt, 16) && isHex(v.iv, 12) && isHex(v.tag, 16) && isHex(v.data);
}

/** Every field the store's readers use, in the shape they expect (hex digests, hashes and salts; numbers; known kinds). */
function validStore(v: unknown): v is Store {
  if (!isJsonObject(v) || v.version !== 1 || !Array.isArray(v.entries) || !Array.isArray(v.wrong) || !Array.isArray(v.past)) return false;
  const entriesOk = v.entries.every(
    (e) =>
      isJsonObject(e) && isHex(e.digest, 32) && isHex(e.codeHash, 32) && isHex(e.salt, 16) && isTime(e.issuedAt) && isTime(e.expiresAt) &&
      typeof e.attempts === "number" && Number.isInteger(e.attempts) && e.attempts >= 0 && typeof e.kind === "string" && KINDS.includes(e.kind) &&
      (e.generatedPassword === undefined || validSealed(e.generatedPassword)),
  );
  const pastOk = v.past.every((p) => isJsonObject(p) && isHex(p.digest, 32) && isHex(p.codeHash, 32) && isHex(p.salt, 16) && isTime(p.at) && typeof p.reason === "string" && PAST_REASONS.includes(p.reason));
  return entriesOk && pastOk && v.wrong.every(isTime);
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
function sameHash(a: string, b: string): boolean {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ba.length === 32 && ba.length === bb.length && timingSafeEqual(ba, bb);
}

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
  LEVEL: "This changes how much I may do on my own without asking you.",
  CONFIG: "This changes which relayer, network connection or profile I trust and act for.",
  KEYSTORE: "This changes my keys or where they are kept.",
  EXPORT: "This makes a copy of my keys. Whoever has the file and its password controls my profile. Once made, this copy can't be taken back.",
};

const short = (a: string) => (/^0x[0-9a-fA-F]{40}$/.test(a) ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);
/**
 * Text of a request for the fallback sentence below, which has no cleaner of its own: control and invisible
 * characters are dropped, quote marks and backticks become a plain apostrophe (the only backticks of the sentence
 * are around the reply), and the text is cut.
 */
const plainText = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim().replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g, " ").replace(/["“”„‟«»`´]/g, "'").slice(0, 300) : undefined;
/**
 * A reason for the fallback sentence, where it stands in brackets: it can quote what is signed (an EIP-712 type or
 * app name, a sign-in domain), so no apostrophe or bracket of it reaches the sentence, and a signing verb's reason
 * is not repeated at all (RECHECK2-D1 low 1).
 */
const plainWhy = (req: ConsentRequest): string => {
  if (/^sign /.test(req.verb)) return " (a signature always needs your code)";
  const reasons = [plainText(req.needsHuman), plainText(req.outside)].filter((x): x is string => !!x).map((x) => x.replace(/['‘’()[\]{}]/g, ""));
  return reasons.length ? ` (${reasons.join("; ")})` : "";
};

/**
 * What is approved, as a phrase that completes "I'd like to …", from the request alone: the verb's own sentence, else
 * the confirmation's effect or description, else the target. This is the fallback of the plain sentence built in
 * the explain chunk (explain/say.ts approvalSay: amounts in coin units, networks by name, the reason); it is used only
 * when that chunk cannot be loaded, and says less rather than showing raw units.
 */
export function describeAction(req: ConsentRequest): string {
  const s = req.summary ?? {};
  const plain = plainText;
  // (the description of sign typed-data quotes the type's name, which is the signer's input: not repeated here)
  const what = (req.verb === "sign typed-data" ? "sign structured data" : plain(req.describe)) ?? plain(s.effect) ?? plain(s.action) ?? plain(s.description) ?? (req.calls?.length ? `do ${req.calls.length === 1 ? "one call" : `${req.calls.length} calls`} with ${short(req.calls[0].to)}` : req.target ? `act on ${short(req.target)}` : "do this");
  return `${what}${req.profile ? ` as the profile ${short(req.profile)}` : ""}`;
}

/** What the plain sentence is made from, besides the request itself. */
export interface SayParts {
  /** Why the limits do not cover it (policy-eval.ts limitReasonOf), put into words by the explain chunk. */
  reason?: LimitReason;
  explain?: Explanation;
  password?: string;
  /** The generated password replaces one shown with an earlier code for the same backup (UX review S4). */
  passwordReplaces?: boolean;
  /** Network names, coin symbols and token units come from here; without it, from the state folder's own registry. */
  ctx?: Pick<VerbContext, "registry" | "config" | "home"> & Partial<Pick<VerbContext, "rpc">>;
}

/**
 * The sentence shown to the human (UX review M1–M3): what, how much, to whom, on which network, why a code is
 * needed, the most serious danger, and how to answer. Without `reply` it ends "Allow this once?" (the host's box).
 * The sentence is display only: nothing in it is part of the digest.
 */
async function sayFor(home: string, req: ConsentRequest, kind: ApprovalKind, reply: string | undefined, parts: SayParts = {}): Promise<string> {
  try {
    const ctx = parts.ctx ?? { home, registry: createRegistry(home), config: () => readConfigFile(home) };
    const { ctx: _c, ...rest } = parts;
    return await (await loadExplain()).sayApproval(ctx, { req, kind, kindSentence: KIND_WORDING[kind], ...(reply ? { reply } : {}), ...rest });
  } catch {
    const head = kind === "action" ? "" : `${KIND_WORDING[kind]} `;
    const pw = parts.password ? ` The backup password will be ${parts.password} (write it down now; I will not repeat it with the file).` : "";
    return `${head}I'd like to ${describeAction(req)}.${plainWhy(req)}${pw} ${reply ? `If that's OK, reply \`${reply}\` (it works once, only for this, for 5 minutes).` : "Allow this once?"}`;
  }
}

// ---------------------------------------------------------------------------
// Issue and consume
// ---------------------------------------------------------------------------

export interface IssueOptions extends Omit<SayParts, "password" | "passwordReplaces"> {
  /** EXPORT: generate the backup password now and show it in `say` (passwordSource "generated"). */
  generatePassword?: boolean;
  /** A fixed sentence of the skill in front of `say` (the host box got no answer; a kind the box never asks). Display only. */
  lead?: string;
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
  // S4: a new code for the same backup makes a new password; the sentence then says that it replaces the earlier one
  let passwordReplaces = false;
  await withLock(home, "approvals", async () => {
    const { store } = await readStore(home); // a damaged store is reset here (a fresh one is written)
    prune(store, now);
    passwordReplaces = !!password && (store.entries.some((x) => x.digest === digest) || store.past.some((x) => x.digest === digest && x.reason !== "used"));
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
  const say = (opts.lead ? `${opts.lead} ` : "") + await sayFor(home, req, kind, reply, { ...(opts.reason ? { reason: opts.reason } : {}), ...(opts.explain ? { explain: opts.explain } : {}), ...(opts.ctx ? { ctx: opts.ctx } : {}), ...(password ? { password, passwordReplaces } : {}) });
  const offer: ApprovalOffer = { code: showCode(code), kind, reply, expiresAt: new Date(now + CODE_TTL_MS).toISOString(), say, ...(req.handling !== undefined ? { handling: req.handling } : {}) };
  if (password) {
    releaseKeys(offer, "say");
    registerSecretAfterOutput(password); // after the one response that shows it (secret-guard flushAfterOutput)
  }
  return offer;
}

const damagedStore = () =>
  new UpError("APPROVAL_CODE_INVALID", "the approval store was damaged; it was reset and no code was accepted", { hint: "run the same command without --approval to get a new code for the human", details: { reason: "wrong" } });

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
      throw damagedStore();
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
        try {
          generatedPassword = unseal(entry.generatedPassword, given.code, digest);
        } catch {
          // a sealed password that does not open (changed or damaged file): approve nothing, reset the store
          await writeStore(home, empty());
          throw damagedStore();
        }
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
// Host decisions (plan WP3): the host's own confirmation box, MCP elicitation (src/mcp/elicit.ts)
// ---------------------------------------------------------------------------

/**
 * What the host box answered. accept (with "Allow once" ticked) → decision "host"; decline → refused; no-answer (the
 * box was shown but cancelled, dismissed, submitted without the tick, timed out or failed) → the code, and the
 * sentence says so; unavailable (the switch is off, the client has no box, the kind never uses it) → the code.
 */
export type HostAnswer = "accept" | "decline" | "no-answer" | "unavailable";

/** An approval provider besides the chat code. Only an ordinary action (boxMayAsk, an allow-list) is ever offered to one. */
export interface HostApprovalProvider {
  readonly id: "host-elicitation";
  /** Whether the connected client can show the box at all (declared at initialize). Absent: yes. */
  available?(): boolean;
  /** Shows `title` and `say` to the human in the host's own box (never a code, never asks for secrets) and returns their answer. */
  confirm(ask: { kind: "action"; title: string; say: string; digest: string; summary: Record<string, unknown> }): Promise<HostAnswer>;
}

/** The environment variable a human sets in the host's MCP server configuration to allow the host box. */
export const HOST_CONFIRM_ENV = "UP_HOST_CONFIRM";

let host: { enabled: boolean; provider?: HostApprovalProvider } = { enabled: false };

/**
 * The host-box switch. Set ONCE by the MCP server at start from process.env.UP_HOST_CONFIRM === "1"; no verb,
 * config.json key or tool argument reaches it.
 */
export function configureHostApproval(enabled: boolean, provider?: HostApprovalProvider): void {
  host = { enabled, provider };
}

/** enabled: the human's switch. available: switched on, and this client can show the box (so kind action may use it). */
export function hostApprovalState(): { enabled: boolean; available: boolean; provider?: string } {
  const available = host.enabled && !!host.provider && host.provider.available?.() !== false;
  return { enabled: host.enabled, available, ...(host.provider ? { provider: host.provider.id } : {}) };
}

/** What the agent tells the human when the box is on but a code is asked anyway (fixed sentences of the skill). */
export const HOST_NO_ANSWER = "No answer in the pop-up, so here's a code instead.";
export const HOST_TYPED_ONLY = "This one always needs a typed code, even with pop-ups on.";

/**
 * Whether the host box may be asked for this request at all. An allow-list, so anything it does not name keeps the
 * typed code (fail closed): a host that answers boxes without the human can then approve ordinary actions only.
 *
 * Asked in the box: kind `action`, a verb of risk class `write`, whose explanation says everything it does is
 * ordinary (explain/explain.ts `ordinary`: sending coins, tokens or NFTs, or contract calls the skill can read) and
 * rates it routine or notable.
 *
 * Never asked, whatever the explanation says:
 *  - a sensitive kind (LIMIT, LEVEL, CONFIG, KEYSTORE, EXPORT);
 *  - risk class `admin`: every controller, permission, allowed-list, ownership, extension and receiver-delegate verb,
 *    and any profile payload that writes such data (exec/common.ts derives the class from the payload itself);
 *  - `policy set` (also one that only tightens) and `profile link` (ALWAYS_HUMAN_VERBS);
 *  - what a verb marks as the human's own decision (`needsHuman`: a typed-data signature, paying from the gas
 *    address, renouncing, locking the profile);
 *  - an action without an explanation (the explain chunk is missing, or it could not read the request), a signature,
 *    anything that gives someone a right over the profile's assets, anything rated caution or danger.
 */
export function boxMayAsk(req: ConsentRequest, kind: ApprovalKind, explain?: Pick<Explanation, "severity" | "ordinary">): boolean {
  if (kind !== "action" || req.risk !== "write" || req.needsHuman || ALWAYS_HUMAN_VERBS.has(req.verb)) return false;
  return explain?.ordinary === true && (explain.severity === "routine" || explain.severity === "notable");
}

/** Asks the host box, only for an ordinary action (boxMayAsk), only when the human switched it on and the client can show it. */
export async function askHost(req: ConsentRequest, kind: ApprovalKind, home?: string, parts: SayParts = {}): Promise<HostAnswer> {
  if (!boxMayAsk(req, kind, parts.explain) || !hostApprovalState().available) return "unavailable";
  // the box shows the plain sentence of the explain chunk; without that chunk there is no box (the code's fallback sentence instead)
  if (home !== undefined && !(await loadExplain().then(() => true).catch(() => false))) return "unavailable";
  try {
    // the same plain sentence as the chat code's (what, how much, to whom, why, the danger), without a code: no
    // code exists yet when the box opens (one is issued only after it stayed unanswered)
    let title = `Your AI wants to ${describeAction(req)}`;
    let say = `I'd like to ${describeAction(req)}. Allow this once?`;
    if (home !== undefined) {
      say = await sayFor(home, req, kind, undefined, parts);
      try {
        const ctx = parts.ctx ?? { home, registry: createRegistry(home), config: () => readConfigFile(home) };
        const { ctx: _c, ...rest } = parts;
        title = await (await loadExplain()).popupTitleFor(ctx, { req, kind, kindSentence: "", ...rest }, process.env.UP_AGENT_NAME);
      } catch {}
    }
    const answer = await host.provider!.confirm({ kind: "action", title, say, digest: digestOf(req, kind), summary: req.summary });
    return answer === "accept" || answer === "decline" || answer === "unavailable" ? answer : "no-answer";
  } catch {
    return "no-answer";
  }
}

// ---------------------------------------------------------------------------
// The decision (called by policy.ts requireConsent)
// ---------------------------------------------------------------------------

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

async function auditDecision(home: string, d: Decision, req: ConsentRequest): Promise<void> {
  await ensureDir(home);
  // decision is policy, code or host; never a code, a password or free text (a verb with an audit summary,
  // x402 pay, keeps its resource URL out of the log)
  // `what`: the action in plain words (the explanation's phrase), so the activity summary can say what was done
  // the decision fields come last, so no summary field can overwrite them
  const said = d.explain ? { what: d.explain.what, severity: d.explain.severity } : {};
  const line = toJson({ at: new Date().toISOString(), ...(req.auditSummary ?? req.summary), ...said, action: req.verb, risk: req.risk, chainId: req.chainId, decision: d.via, kind: d.kind, digest: d.digest }, false) + "\n";
  assertNothingSecretToWrite(line, "the audit log");
  await appendFile(paths.audit(home), line, { mode: 0o600 });
}

/**
 * The one decision for an action (plan WP1). Order:
 *  1. local/read: no consent.
 *  2. refusals no approval can lift (the 1.1.1 x402 suspension) before any code is issued or checked.
 *  3. --approval that is not a code: APPROVAL_CODE_REQUIRED (free text never approves anything).
 *  4. --dry-run: nothing is sent; when the action would need approval, the preview issues its code.
 *  5. inside the limits with --yes: decision "policy" (policy-eval.ts recordAction: the day's count goes up).
 *  6. a valid code for this exact action and kind: decision "code" (consumed now, before anything is sent).
 *  7. an ordinary action (boxMayAsk: an allow-list), the host box switched on by the human (MCP, WP3): decision "host".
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
  const reason = human ?? (await evaluatePolicy(ctx, policy, req));
  // What it does and what could go wrong (session D1): decoded, simulated read-only, explained in plain words. It
  // is shown in previews, refusals and results and never changes the decision; a failure to explain blocks nothing.
  const explain = await explanationOf(ctx, req, kind);
  const withExplain = explain ? { explain } : {};
  // why the limits do not cover it, for the sentence (S3); a change of control without allowAdmin has its own words,
  // and so has a change of the limits themselves (`policy set`, also one that only tightens: it is no change of control)
  const always: LimitReason | undefined = req.verb === "policy set" ? { code: "limits" } : req.risk === "admin" && !ALWAYS_HUMAN_VERBS.has(req.verb) ? { code: "admin" } : undefined;
  const plain: LimitReason | undefined = human ? (kind === "action" && !req.needsHuman ? always : undefined) : limitReasonOf(req);
  // the host box asks ordinary actions only (boxMayAsk): with pop-ups on, the sentence of anything else says why a code is asked anyway
  const typedOnly = !boxMayAsk(req, kind, explain) && hostApprovalState().available;
  const sayParts = { ctx, ...(plain ? { reason: plain } : {}), ...withExplain, ...(typedOnly ? { lead: HOST_TYPED_ONLY } : {}) };

  if (flags.dryRun) {
    if (!reason) return { via: "preview", kind, digest, ...withExplain };
    return { via: "preview", kind, digest, ...withExplain, approval: await issueCode(home, req, sayParts) };
  }
  /** Records the allowed action (policy-eval.ts) and attaches its release, then writes the audit line. */
  const allowed = async (d: Decision): Promise<Decision> => {
    const release = await recordAction(ctx, policy, req, d.via as "policy" | "code" | "host");
    await auditDecision(home, d, req);
    return release ? { ...d, release } : d;
  };
  if (!reason && flags.yes) return allowed({ via: "policy", kind, digest, ...withExplain });
  if (given) {
    const r = await consumeCode(home, req, given);
    return allowed({ via: "code", kind, digest: r.digest, ...withExplain, ...(r.generatedPassword ? { generatedPassword: r.generatedPassword } : {}) });
  }
  if (!reason) {
    throw new UpError("CONSENT_REQUIRED", `"${req.verb}" is inside the delegated limits: re-run with --yes`, {
      hint: `add --yes; no code is needed inside the limits.${explain?.confirmFirst ? " If the human asked for this specific action, show them details.explain.sayLong first and wait for their go (details.explain.confirmFirst is true); under a standing instruction to act on your own, just run it" : ""}`,
      details: { confirmation: block, ...withExplain },
    });
  }
  const box = await askHost(req, kind, home, sayParts);
  if (box === "accept") return allowed({ via: "host", kind, digest, ...withExplain });
  if (box === "decline") throw new UpError("CONSENT_REQUIRED", "the human declined this action in the host's confirmation box", { hint: "treat it as a no: no code was issued and nothing was sent. Do not ask again unless the human brings it up", details: { confirmation: block, reason: "host-declined", say: "OK, I won't do that." } });
  // the box stayed unanswered (dismissed, timed out, the client failed): the code, and its sentence says why
  const approval = await issueCode(home, req, { ...sayParts, ...(box === "no-answer" ? { lead: HOST_NO_ANSWER } : {}) });
  const popup = box === "no-answer" ? { popup: { asked: true, answered: false, say: HOST_NO_ANSWER } } : typedOnly ? { popup: { asked: false, reason: "typed-code-only", say: HOST_TYPED_ONLY } } : {};
  // S2: what approving does, per kind (a LIMIT or LEVEL code does change the limits: to exactly what is shown)
  const effect = kind === "LIMIT" || kind === "LEVEL" ? "Approving saves exactly the new limits shown and nothing else" : kind === "action" ? "Approving lets this one action through and never changes the limits" : "Approving allows exactly this one change and nothing else";
  const hint = `show the human details.approval.say word for word (it says what, why a code is needed and the main danger; details.explain.sayLong holds the full explanation if they want it), and wait. Re-run the same command with --approval "<the code from their reply>" only when the code appears in their own message; never type, guess or reuse a code. ${effect}`;
  const handling = req.handling !== undefined ? { handling: req.handling } : {};
  if (flags.yes && !human) throw new UpError("POLICY_DENIED", `outside the delegated policy: ${reason}`, { hint, details: { confirmation: block, approval, ...withExplain, ...handling, ...popup } });
  throw new UpError("CONSENT_REQUIRED", `"${req.verb}" needs the human's approval: ${reason}`, { hint, details: { confirmation: block, approval, ...withExplain, ...handling, ...popup } });
}

/**
 * The explanation of a request: the verb's own (a signature, a payment), else for an action what the explain chunk
 * reads from its calls and the simulation, else for a settings, key or backup change the sentence of what changes.
 */
async function explanationOf(ctx: VerbContext, req: ConsentRequest, kind: ApprovalKind): Promise<Explanation | undefined> {
  if (req.explain) return req.explain;
  try {
    const m = await loadExplain();
    // an action (also one of a sensitive kind, e.g. a user operation through another bundler) is read from its calls
    const e = await m.explainConsent(ctx, req);
    return e ?? (kind === "action" ? undefined : m.explainSetting(req, kind, await m.wordsFor(ctx)));
  } catch {
    return undefined;
  }
}


export type { Decision };

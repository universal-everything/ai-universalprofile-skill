// Plain formatting for the sentences a human reads: amounts in coin units, short addresses with a name, lists.
// Pure functions; nothing here reads the network or the state folder.
import type { Lookup, TokenFacts } from "./types.ts";

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** 0x1234…5678 (six leading characters, four trailing). Anything that is not an address is returned as it is. */
export function shortAddress(a: string): string {
  return ADDRESS.test(a) ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

/**
 * Base units → a human number: exact for small amounts, at most `maxFraction` decimals otherwise (rounded down,
 * marked with "≈" by the caller when `rounded`). Thousands are grouped with a thin, unambiguous comma.
 */
export function formatUnits(value: bigint, decimals: number, maxFraction = 6): { text: string; rounded: boolean } {
  const neg = value < 0n;
  const v = neg ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = v / base;
  let frac = decimals ? (v % base).toString().padStart(decimals, "0") : "";
  let rounded = false;
  if (frac.length > maxFraction) {
    rounded = /[1-9]/.test(frac.slice(maxFraction));
    frac = frac.slice(0, maxFraction);
  }
  frac = frac.replace(/0+$/, "");
  // an amount that rounds to nothing is shown as "less than" the smallest shown step, never as 0
  if (rounded && whole === 0n && frac === "") return { text: `${neg ? "-" : ""}<${`0.${"0".repeat(maxFraction - 1)}1`}`, rounded: true };
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return { text: `${neg ? "-" : ""}${grouped}${frac ? `.${frac}` : ""}`, rounded };
}

/** "≈ 0.123456" for a rounded amount, "less than 0.000001" for one too small to show, else the number. */
export const approx = (f: { text: string; rounded: boolean }): string => (f.text.startsWith("<") ? `less than ${f.text.slice(1)}` : f.text.startsWith("-<") ? `less than ${f.text.slice(2)}` : `${f.rounded ? "≈ " : ""}${f.text}`);

/** Approvals at or above this are "unlimited" (the same threshold as the policy check, policy-eval.ts UNLIMITED_GRANT). */
export const UNLIMITED = 2n ** 255n;

/** "5 LYX", "≈ 0.123456 LYX". */
export function nativeAmount(wei: bigint | string, lookup: Pick<Lookup, "nativeSymbol">): string {
  return `${approx(formatUnits(BigInt(wei), 18))} ${lookup.nativeSymbol}`;
}

// ---------------------------------------------------------------------------
// Untrusted text (a contract's revert string, a website's sign-in message, a token's name, an alias): it is data.
// Before any of it reaches a sentence it loses what could act on a terminal or a reader (control and invisible
// characters, direction overrides, escape sequences) and anything shaped like one of the skill's own approval
// codes, and it is cut to a length. Callers quote it and say whose words it is ("the contract says: …").
// ---------------------------------------------------------------------------

const ESCAPES = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b[@-Z\\-_]/g;
/** Characters nobody sees (zero-width, direction, tags, fillers, variation selectors): taken out, so they cannot split a code or a word. */
const INVISIBLE = /[\p{Cf}\u034f\u115f\u1160\u17b4\u17b5\u180e\u2065\u3164\ufe00-\ufe0f\uffa0\u{e0000}-\u{e01ef}]/gu;
/** Control characters and line separators: a space. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/**
 * How core/approval.ts parseApproval reads a code, repeated here because the two live in different chunks
 * (test/unit/explain/review-d1-fix2.test.ts fails when they drift): an optional kind word in any case, then letters
 * and digits of the code alphabet in groups split by spaces and hyphens, six in all, in any case.
 */
export const CODE_READING = { alphabet: "23456789ABCDEFGHJKMNPQRSTVWXYZ", length: 6, kinds: ["LIMIT", "LEVEL", "CONFIG", "KEYSTORE", "EXPORT"] } as const;
const isKindWord = (g: string) => (CODE_READING.kinds as readonly string[]).includes(g.toUpperCase());
/** parseApproval's own normaliser: no spaces or hyphens, upper case; then six characters of the alphabet. */
const readsAsCode = (written: string) => {
  const code = written.replace(/[\s-]+/g, "").toUpperCase();
  return code.length === CODE_READING.length && [...code].every((ch) => CODE_READING.alphabet.includes(ch));
};
/** The names of standards whose letters and digits are all code characters ("ERC-725", "SHA-256", "erc725"); "EIP-712" or "LSP-7" hold others. */
const STANDARD_NAME = /^(?:ERC|SHA|AES|RFC)[\s-]?\d{3}$/i;
/** What may follow a standard's number as part of its name ("AES-256-GCM"). */
const CIPHER_MODE = /^(?:GCM|CBC|CTR|CCM|ECB|OFB|CFB)$/i;
const CODE_REMOVED = "(code-like text removed)";

/**
 * Whether something parseApproval reads as a code is also shaped like one. Six code characters are very often
 * ordinary text ("the red", "limit and the", "32-byte", "V2 that", "keystore pbkdf2"), and that stays:
 *  - behind a kind word in capitals (LIMIT, as the skill writes it) everything counts; behind one in lower or mixed
 *    case (an ordinary word: "limit", "config") every grouping counts, except plain words (letters only, not all
 *    in capitals: "config re-read") and one word with its number ("keystore pbkdf2");
 *  - without a kind word, only the ways a code is shown or typed count: two groups of three ("K7M-4QX", "k7m 4qx",
 *    "K7M--4QX", "ERC-4QX") where a group mixes letters and digits, or which are joined by hyphens and hold a
 *    digit or are all in capitals ("ABC-DEF", "abc-234"); and six characters in one piece that mix letters and
 *    digits ("k7m4qx"), unless it is one word with its number ("sha256", "base64", "5ether").
 */
function codeShaped(groups: string[], seps: string[], kind: string | undefined): boolean {
  const joined = groups.join("");
  const hyphens = seps.length > 0 && seps.every((s) => s.includes("-"));
  const capitals = !/[a-z]/.test(joined);
  const wordWithNumber = groups.length === 1 && /^(?:[A-Za-z]+\d+|\d+[a-z]+)$/.test(joined);
  if (kind !== undefined) return kind === kind.toUpperCase() || (/\d/.test(joined) ? !wordWithNumber : capitals);
  const mixed = groups.some((g) => /[A-Za-z]/.test(g) && /\d/.test(g));
  if (groups.length === 1) return mixed && !wordWithNumber;
  if (groups.length !== 2 || groups[0].length !== 3) return false;
  return mixed || (hyphens && (capitals || /\d/.test(joined)));
}

/** Where code-shaped text stands in a cleaned line (start and end offsets), a kind word in front included. */
function codeSpans(t: string): [number, number][] {
  const groups = [...t.matchAll(/[A-Za-z0-9]+/g)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }));
  const between = (i: number) => t.slice(groups[i].end, groups[i + 1].start);
  /** The last of the groups from `i` on that parseApproval would read as one code (six code characters in all). */
  const codeFrom = (i: number): number | undefined => {
    let n = 0;
    for (let j = i; j < groups.length; j++) {
      if (j > i && !/^[\s-]+$/.test(between(j - 1))) return undefined;
      n += groups[j].text.length;
      if (n >= CODE_READING.length) return n === CODE_READING.length && readsAsCode(t.slice(groups[i].start, groups[j].end)) ? j : undefined;
    }
    return undefined;
  };
  const shaped = (i: number, j: number, kind?: string) => codeShaped(groups.slice(i, j + 1).map((g) => g.text), groups.slice(i, j).map((_g, k) => between(i + k)), kind);
  const spans: [number, number][] = [];
  for (let i = 0; i < groups.length; i++) {
    const kind = i + 1 < groups.length && isKindWord(groups[i].text) && /^[\s:]+$/.test(between(i)) ? groups[i].text : undefined;
    const behind = kind === undefined ? undefined : codeFrom(i + 1);
    if (behind !== undefined && shaped(i + 1, behind, kind)) {
      spans.push([groups[i].start, groups[behind].end]);
      i = behind;
      continue;
    }
    const last = codeFrom(i);
    if (last === undefined) continue;
    // the name of a standard is skipped as a whole, so its number does not start a code with the next word ("AES-256-GCM")
    const standard = STANDARD_NAME.test(t.slice(groups[i].start, groups[last].end));
    if (!standard && !shaped(i, last)) continue;
    if (!standard) spans.push([groups[i].start, groups[last].end]);
    else if (last > i) {
      // …but its number can still be the first half of a code ("ERC 479-K7M"): only a cipher mode stays a suffix
      const next = codeFrom(last);
      if (next !== undefined && shaped(last, next) && !CIPHER_MODE.test(groups[next].text)) {
        spans.push([groups[last].start, groups[next].end]);
        i = next;
        continue;
      }
    }
    i = last;
  }
  return spans;
}
const looksLikeCode = (s: string) => codeSpans(s).length > 0;
function removeCodes(t: string): string {
  let out = "";
  let at = 0;
  for (const [start, end] of codeSpans(t)) {
    out += t.slice(at, start) + CODE_REMOVED;
    at = end;
  }
  return out + t.slice(at);
}

/** One line of plain text: no control, invisible or direction characters, no escape sequences, nothing code-shaped. */
export function stripUnsafe(s: string, max = 400): string {
  // a hostile string can be megabytes long: only its start is ever looked at. Invisible characters are taken out
  // (not turned into spaces) before anything is matched, so a code split by them is still found.
  const t = removeCodes(String(s).slice(0, Math.max(max * 4, 2048)).replace(ESCAPES, " ").replace(INVISIBLE, "").replace(CONTROL, " ").replace(/\s+/g, " ").trim());
  return t.length > max ? `${t.slice(0, max).trimEnd()}…` : t;
}

/** Untrusted words for the inside of a quotation: stripUnsafe, and no quote marks or backticks that could end it. */
export function untrusted(s: string | undefined, max = 200): string {
  return stripUnsafe(String(s ?? "").replace(/["“”„‟«»`´]/g, "'"), max);
}

/** Untrusted token text for a sentence: printable, short, never something that looks like an address, a URL or a code. */
export function safeLabel(s: string | undefined, max = 24): string | undefined {
  if (!s) return undefined;
  // (some invisible fillers count as letters: they go first, so they cannot split a code)
  const t = s.replace(INVISIBLE, "").replace(/[^\p{L}\p{N} ._+\-$€£¥]/gu, "").replace(/\s+/g, " ").trim().slice(0, max).trim();
  if (!t || /^0x[0-9a-fA-F]{6,}/.test(t) || /https?:|www\./i.test(s) || looksLikeCode(t)) return undefined;
  return t;
}

/** A website's host name for a sentence ("www.example.com", "localhost:8545"): plain ASCII host characters only. */
export function safeHost(s: string | undefined, max = 80): string | undefined {
  if (!s) return undefined;
  const h = String(s).trim().toLowerCase();
  if (h.length > max || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::\d{1,5})?$/.test(h) || looksLikeCode(h)) return undefined;
  return h;
}

/**
 * The name of a token for a sentence: its symbol, else its name, else "the token at 0x12…78". A token that calls
 * itself like the network's own coin is said to be a token, with its address, so it cannot pass for the coin.
 */
export function tokenName(token: string, lookup: Pick<Lookup, "tokens"> & Partial<Pick<Lookup, "nativeSymbol">>): string {
  const f = lookup.tokens[token.toLowerCase()];
  const label = safeLabel(f?.symbol, 12) ?? safeLabel(f?.name);
  if (!label) return `the token at ${shortAddress(token)}`;
  return lookup.nativeSymbol && label.toLowerCase() === lookup.nativeSymbol.toLowerCase() ? `the token "${label}" at ${shortAddress(token)} (not the ${lookup.nativeSymbol} coin)` : label;
}

/** "25 USDC", "3 items of COOL", "1,500 base units of the token at 0x12…78" (decimals unknown: never guessed). */
export function tokenAmount(token: string, amount: bigint | string, lookup: Pick<Lookup, "tokens"> & Partial<Pick<Lookup, "nativeSymbol">>): string {
  const f: TokenFacts | undefined = lookup.tokens[token.toLowerCase()];
  const v = BigInt(amount);
  const name = tokenName(token, lookup);
  if (f?.standard === "LSP8" || f?.standard === "ERC721") return `${v} ${v === 1n ? "item" : "items"} of ${name}`;
  if (f?.decimals === undefined) return `${formatUnits(v, 0).text} base units of ${name}`;
  return `${approx(formatUnits(v, f.decimals))} ${name}`;
}

/** "0x1234…5678 (Marie)", or "my profile" / "my key" for the agent's own addresses. */
export function who(address: string, lookup: Pick<Lookup, "names" | "profile" | "signer">): string {
  const a = address.toLowerCase();
  if (lookup.profile && a === lookup.profile.toLowerCase()) return "my profile";
  if (lookup.signer && a === lookup.signer.toLowerCase()) return "my key";
  const name = safeLabel(lookup.names[a], 32);
  return name ? `${shortAddress(address)} (${name})` : shortAddress(address);
}

export function joinAnd(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

export const plural = (n: number | bigint, one: string, many = `${one}s`) => `${n} ${BigInt(n) === 1n ? one : many}`;

/** First letter upper case (sentences are stored lower-case where they can also continue another sentence). */
export const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** "5 minutes", "2 hours", "3 days" from seconds. */
export function duration(seconds: number | bigint): string {
  const s = Number(seconds);
  // a whole number of days or hours is said as such ("1 hour", not "60 minutes")
  if (s >= 86_400 && s % 86_400 === 0) return plural(s / 86_400, "day");
  if (s >= 3600 && s % 3600 === 0 && s < 172_800) return plural(s / 3600, "hour");
  if (s < 90) return plural(Math.max(1, Math.round(s)), "second");
  if (s < 5400) return plural(Math.round(s / 60), "minute");
  if (s < 172_800) return plural(Math.round(s / 3600), "hour");
  return plural(Math.round(s / 86_400), "day");
}

/** A unix time (seconds) as "2026-12-19 14:05 UTC". */
export function utcTime(unixSeconds: number | bigint): string {
  const d = new Date(Number(unixSeconds) * 1000);
  return Number.isNaN(d.getTime()) ? String(unixSeconds) : `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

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
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu;
const KIND_WORD = "(?:LIMIT|LEVEL|CONFIG|KEYSTORE|EXPORT)";
/**
 * The shapes of a one-time code (core/approval.ts): "K7M-4QX", "LIMIT K7M-4QX", "LIMIT K7M4QX", "k7m-4qx". Only
 * the code alphabet counts (no 0, 1, I, L, O, U), so "EIP-712", "ERC-721" or "USD-EUR" are never taken for one, and
 * the names of standards ("ERC-725", "ERC-777") are left alone.
 */
const C = "[2-9A-HJKMNP-TV-Z]";
const c = "[2-9A-HJKMNP-TV-Za-hjkmnp-tv-z]";
const CODE_LIKE = new RegExp(`\\b(?:${KIND_WORD}[\\s:]+)?(?!ERC-)${C}{3}-${C}{3}\\b|\\b${KIND_WORD}[\\s:]+${C}{6}\\b|\\b(?=[A-Za-z0-9-]*\\d)(?![Ee][Rr][Cc]-)${c}{3}-${c}{3}\\b`, "g");
const CODE_REMOVED = "(code-like text removed)";
const looksLikeCode = (s: string) => new RegExp(CODE_LIKE.source).test(s);

/** One line of plain text: no control, invisible or direction characters, no escape sequences, nothing code-shaped. */
export function stripUnsafe(s: string, max = 400): string {
  // a hostile string can be megabytes long: only its start is ever looked at
  const t = String(s).slice(0, Math.max(max * 4, 2048)).replace(ESCAPES, " ").replace(UNSAFE_CHARS, " ").replace(/\s+/g, " ").trim().replace(CODE_LIKE, CODE_REMOVED);
  return t.length > max ? `${t.slice(0, max).trimEnd()}…` : t;
}

/** Untrusted words for the inside of a quotation: stripUnsafe, and no quote marks or backticks that could end it. */
export function untrusted(s: string | undefined, max = 200): string {
  return stripUnsafe(String(s ?? "").replace(/["“”„‟«»`´]/g, "'"), max);
}

/** Untrusted token text for a sentence: printable, short, never something that looks like an address, a URL or a code. */
export function safeLabel(s: string | undefined, max = 24): string | undefined {
  if (!s) return undefined;
  const t = s.replace(/[^\p{L}\p{N} ._+\-$€£¥]/gu, "").replace(/\s+/g, " ").trim().slice(0, max).trim();
  if (!t || /^0x[0-9a-fA-F]{6,}/.test(t) || /https?:|www\./i.test(s) || looksLikeCode(t)) return undefined;
  return t;
}

/** A website's host name for a sentence ("www.example.com", "localhost:8545"): plain ASCII host characters only. */
export function safeHost(s: string | undefined, max = 80): string | undefined {
  if (!s) return undefined;
  const h = String(s).trim().toLowerCase();
  if (h.length > max || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::\d{1,5})?$/.test(h) || looksLikeCode(h.toUpperCase())) return undefined;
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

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

/** Untrusted token text for a sentence: printable, short, never something that looks like an address or a URL. */
export function safeLabel(s: string | undefined, max = 24): string | undefined {
  if (!s) return undefined;
  const t = s.replace(/[^\p{L}\p{N} ._+\-$€£¥]/gu, "").trim().slice(0, max);
  if (!t || /^0x[0-9a-fA-F]{6,}/.test(t) || /https?:|www\./i.test(s)) return undefined;
  return t;
}

/** The name of a token for a sentence: its symbol, else its name, else "the token at 0x12…78". */
export function tokenName(token: string, lookup: Pick<Lookup, "tokens">): string {
  const f = lookup.tokens[token.toLowerCase()];
  return safeLabel(f?.symbol, 12) ?? safeLabel(f?.name) ?? `the token at ${shortAddress(token)}`;
}

/** "25 USDC", "3 items of COOL", "1,500 base units of the token at 0x12…78" (decimals unknown: never guessed). */
export function tokenAmount(token: string, amount: bigint | string, lookup: Pick<Lookup, "tokens">): string {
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

// One HTTPS GET. No proxy (HTTPS_PROXY is ignored: the socket connects to the checked address itself),
// redirects, cookies, user headers, fallback transports or automatic retries.
import { lookup } from "node:dns";
import { get } from "node:https";
import { isIP } from "node:net";
import { UpError } from "../core/errors.ts";
import { isBlockedAddress } from "../tokens/safe-fetch.ts";

export function resourceUrl(raw: string): string {
  const invalid = new UpError("BAD_ARGS", "use a public HTTPS URL with a DNS name, no credentials or fragment, on port 443");
  if (!URL.canParse(raw) || raw.length > 4096 || raw.includes("#") || /[\s\\]/.test(raw)) throw invalid;
  const u = new URL(raw);
  if (u.protocol !== "https:" || u.port || u.username || u.password || !u.hostname.includes(".") ||
      isIP(u.hostname) || u.hostname.includes(":") || /(^|\.)(localhost|local|internal)\.?$/i.test(u.hostname)) throw invalid;
  // Never send recognizable credentials, even on an unpaid probe. Only public resources are supported.
  // The error names the rule and the part, never the value.
  const refuse = (rule: string, part: string) => new UpError("BAD_ARGS",
    `refused before any request: ${part} ${rule}. Only public, credential-free resources can be bought`,
    { details: { rule, part }, hint: "use the seller's public URL; never put an API key, token, password or session in it" });
  let i = 0;
  for (const [k, v] of u.searchParams) {
    const part = `query parameter ${++i} (${shownName(k)})`;
    if (opaque(k)) throw refuse("name looks like an opaque token", part);
    if (credentialName(k) && !ADDRESS.test(v)) throw refuse("name looks like a credential", part);
    if (opaque(v)) throw refuse("value looks like an opaque token, or holds control characters or percent-encoding", part);
  }
  let segments: string[];
  try { segments = decodeURIComponent(u.pathname).split("/"); } catch { throw refuse("is not valid percent-encoding", "the path"); }
  // Path words are not matched by name (/tokens/, /authors/, /sessions/ are ordinary resources): a credential
  // value in the path is caught as an opaque token. Parameters inside a segment (/r;jsessionid=…, /api_key=…/) are
  // checked by name like query parameters.
  segments.forEach((s, n) => {
    if (opaque(s)) throw refuse("looks like an opaque token", `path segment ${n}`);
    for (const p of s.split(/[;&]/)) {
      const at = p.indexOf("=");
      if (at > 0 && credentialName(p.slice(0, at)) && !ADDRESS.test(p.slice(at + 1))) {
        throw refuse("holds a parameter whose name looks like a credential", `path segment ${n}`);
      }
    }
  });
  return u.href;
}

// Request rule for query names: whole words (split at non-alphanumerics and camelCase; trailing digits and a plural
// s ignored), so ?keyword=, ?author= and ?postal_code= pass while ?api_key=, ?accessToken=, ?key2=, ?JSESSIONID= and
// X-Amz-Signature are refused. `code` is allowed only next to a word that says what kind (postal_code, country_code,
// status_code), `access` only as access_level, access_mode or access_type. A name that sounds secret is allowed only
// for a plain 0x address value (?token=0x…, ?tokenAddress=0x…).
const CREDENTIAL_WORD = new Set(["key", "token", "secret", "password", "passwd", "passphrase", "pwd", "pass", "pin",
  "passcode", "auth", "authn", "authz", "authorization", "authentication", "authenticate", "oauth", "credential", "session", "sid", "jwt", "bearer", "cookie", "signature",
  "sig", "hmac", "csrf", "xsrf", "saml", "otp", "totp", "ticket", "assertion"]);
// Compound words written without a separator (accesstoken, userpassword, apisecret, appkey, privkey, jsessionid,
// phpsessid). Any word ending in "key" counts: a rare ?monkey= is refused, which fails safe; ?keyword= passes.
const CREDENTIAL_END = /(token|secret|password|passwd|passphrase|signature|credential|sessionid|sessid|key|accesscode|authcode)$/;
const CODE_KIND = new Set(["postal", "zip", "post", "country", "currency", "lang", "language", "locale", "region",
  "area", "state", "province", "city", "airport", "iata", "icao", "station", "iso", "product", "item", "sku", "status",
  "error", "response", "color", "colour", "source", "promo", "coupon", "discount", "tax", "hs", "naics", "mcc", "swift",
  "bic", "timezone"]);
const ACCESS_KIND = new Set(["level", "mode", "type"]);
const secretWord = (w: string) => CREDENTIAL_WORD.has(w) || CREDENTIAL_END.test(w);
const words = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
  .toLowerCase().split(/[^a-z0-9]+/).map((w) => w.replace(/[0-9]+$/, "")).filter(Boolean)
  .map((w) => w.length > 3 && w.endsWith("s") && secretWord(w.slice(0, -1)) ? w.slice(0, -1) : w);
function credentialName(name: string) {
  const w = words(name);
  return w.some(secretWord) || (w.includes("code") && !w.some((p) => CODE_KIND.has(p))) ||
    (w.includes("access") && !w.some((p) => ACCESS_KIND.has(p)));
}

// Long public identifiers are not credentials: a plain address, a transaction or block hash, a canonical UUID, an
// IPFS CID (v0 Qm…, or v1 base32 baf…) and a lowercase hyphenated slug. Each 32+ character run is checked on its
// own, so a suffix like .json does not matter. Base64url and base58 keys, JWTs and bare hex keys stay refused.
const ADDRESS = /^0x[0-9a-f]{40}$/i;
const PUBLIC_ID = [ADDRESS, /^0x[0-9a-f]{64}$/i, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^Qm[1-9A-HJ-NP-Za-km-z]{44}$/, /^baf[a-z2-7]{56}$/, /^[a-z0-9]{1,24}(?:-[a-z0-9]{1,24})+$/];
const opaque = (s: string) => /[\x00-\x1f\x7f]|%[a-f0-9]{2}/i.test(s) ||
  (s.match(/[a-z0-9_-]{32,}/gi) ?? []).some((run) => !PUBLIC_ID.some((r) => r.test(run)));
/** A query name as it may appear in an error: short plain names only, anything else redacted. */
const shownName = (name: string) => /^[A-Za-z0-9_.-]{1,40}$/.test(name) && !tokenLike(name) ? JSON.stringify(name) : "name redacted";

// The display keeps the earlier, stricter rules: any credential-sounding name (substring) in the query or in a path
// segment, and every 32+ character run except a plain address, with no other exemptions.
const SECRET_NAME = /key|token|secret|signature|password|passwd|passphrase|auth|credential|session|jwt|bearer|cookie|hmac|csrf|xsrf|saml/i;
const SECRET_PART = new Set(["sig", "pwd", "pass", "otp", "pin", "code", "sid", "ticket", "assertion", "access"]);
const secretName = (name: string) => SECRET_NAME.test(name) || name.toLowerCase().split(/[^a-z0-9]+/).some((p) => SECRET_PART.has(p));
const opaqueStrict = (s: string) => !ADDRESS.test(s) && /[a-z0-9_-]{32,}|[\x00-\x1f\x7f]|%[a-f0-9]{2}/i.test(s);
function sensitivePath(u: URL) {
  try {
    return decodeURIComponent(u.pathname).split("/").some(part => tokenLike(part) || secretName(part));
  } catch { return true; }
}
// The display is stricter than the request check: it also hides shorter random-looking tokens (16+ hex digits,
// or 16+ characters mixing upper case, lower case and digits, as in base64url keys and JWTs), so a secret the
// request check lets through never reaches the human's chat, the error details or a log.
const tokenLike = (s: string): boolean => opaqueStrict(s) || (!ADDRESS.test(s) && (/^[0-9a-f]{16,}$/i.test(s) ||
  (s.length >= 16 && /^[A-Za-z0-9_\-+/=.~]+$/.test(s) && /[0-9]/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s))));

/** The URL as shown to the human: scheme, host, path and the full query, with secret-looking values redacted. */
export function displayUrl(url: string): { text: string; redacted: string[] } {
  const u = new URL(url);
  // A secret-looking path segment (a name like /token/ or a random token) hides the whole path and query.
  if (sensitivePath(u)) return { text: u.origin + "/[redacted]", redacted: ["path"] };
  const redacted: string[] = [];
  const query = u.search.slice(1).split("&").filter(Boolean).map((pair) => {
    const params = new URLSearchParams(pair);
    const name = [...params.keys()][0] ?? "";
    if (tokenLike(name)) return "[redacted]";
    if (!secretName(name) && !tokenLike([...params.values()][0] ?? "")) return pair;
    redacted.push(name);
    return `${pair.split("=")[0]}=[redacted]`;
  });
  return { text: `${u.protocol}//${u.host}${u.pathname}${query.length ? `?${query.join("&")}` : ""}`, redacted };
}

// IPv4 only (IPv6-only hosts are unsupported), checked against the shared blocklist of safe-fetch.ts.
export function publicIPv4(ip: string) {
  return isIP(ip) === 4 && !isBlockedAddress(ip);
}

export interface Reply {
  status: number;
  required?: string;
  response?: string;
  body: string;
  bodyError?: "oversize" | "interrupted" | "invalid-utf8";
}

export async function request(url: string, payment?: string,
  onHeaders?: (reply: Reply) => Promise<void>): Promise<Reply> {
  const failure = new UpError("NETWORK_ERROR", "x402 HTTPS request failed or exceeded its limits");
  return new Promise<Reply>((resolve, reject) => {
    let interrupted = () => reject(failure);
    const req = get(resourceUrl(url), {
      agent: false, family: 4, signal: AbortSignal.timeout(15_000),
      maxHeaderSize: 24_576,
      headers: payment ? { "PAYMENT-SIGNATURE": payment } : {},
      // Validate the actual socket address during lookup, preserving TLS hostname verification.
      lookup(host, _options, callback) {
        lookup(host, { family: 4 }, (err, ip) => {
          if (err || !publicIPv4(ip)) return callback(failure, "", 4);
          callback(null, ip, 4);
        });
      },
    }, (res) => {
      const status = res.statusCode ?? 0;
      const reply = { status, required: res.headersDistinct["payment-required"]?.join(","),
        response: res.headersDistinct["payment-response"]?.join(","), body: "" };
      // Capture the settlement header before a slow, truncated or oversized body can fail.
      const saved = onHeaders?.(reply) ?? Promise.resolve();
      let done = false;
      function finish(result: Reply) {
        if (done) return;
        done = true;
        saved.then(() => resolve(result), () => reject(failure));
      }
      interrupted = () => finish({ ...reply, bodyError: "interrupted" });
      saved.catch(() => { reject(failure); res.destroy(); });
      res.on("error", interrupted);
      res.on("aborted", interrupted);
      res.on("close", interrupted);
      if (!payment || status < 200 || status >= 300) {
        finish(reply);
        res.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 256 * 1024) { finish({ ...reply, bodyError: "oversize" }); res.destroy(); return; }
        chunks.push(chunk);
      });
      res.on("end", () => {
        try {
          finish({ ...reply, body: new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)) });
        } catch { finish({ ...reply, bodyError: "invalid-utf8" }); }
      });
    });
    req.on("error", () => interrupted());
  }).catch(() => { throw failure; });
}

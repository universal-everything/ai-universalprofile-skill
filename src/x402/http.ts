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
  for (const [k, v] of u.searchParams) if (secretName(k) || opaque(v) || opaque(k)) throw invalid;
  if (sensitivePath(u)) throw invalid;
  return u.href;
}

// Use the same rules for outgoing requests and untrusted resource URLs declared by a seller.
const SECRET_NAME = /key|token|secret|signature|password|passwd|passphrase|auth|credential|session|jwt|bearer|cookie|hmac|csrf|xsrf|saml/i;
const SECRET_PART = new Set(["sig", "pwd", "pass", "otp", "pin", "code", "sid", "ticket", "assertion", "access"]);
const secretName = (name: string) => SECRET_NAME.test(name) || name.toLowerCase().split(/[^a-z0-9]+/).some((p) => SECRET_PART.has(p));

const opaque = (s: string) => !/^0x[0-9a-f]{40}$/i.test(s) && /[a-z0-9_-]{32,}|[\x00-\x1f\x7f]|%[a-f0-9]{2}/i.test(s);
function sensitivePath(u: URL, secret = opaque) {
  try {
    return decodeURIComponent(u.pathname).split("/").some(part => secret(part) || secretName(part));
  } catch { return true; }
}
// The display is stricter than the request check: it also hides shorter random-looking tokens (16+ hex digits,
// or 16+ characters mixing upper case, lower case and digits, as in base64url keys and JWTs), so a secret the
// request check lets through never reaches the human's chat, the error details or a log.
const tokenLike = (s: string) => opaque(s) || (!/^0x[0-9a-f]{40}$/i.test(s) && (/^[0-9a-f]{16,}$/i.test(s) ||
  (s.length >= 16 && /^[A-Za-z0-9_\-+/=.~]+$/.test(s) && /[0-9]/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s))));

/** The URL as shown to the human: scheme, host, path and the full query, with secret-looking values redacted. */
export function displayUrl(url: string): { text: string; redacted: string[] } {
  const u = new URL(url);
  // A secret-looking path segment (a name like /token/ or a random token) hides the whole path and query.
  if (sensitivePath(u, tokenLike)) return { text: u.origin + "/[redacted]", redacted: ["path"] };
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

// One HTTPS GET. No proxy, redirects, cookies, user headers, fallback transports or automatic retries.
import { lookup } from "node:dns";
import { get } from "node:https";
import { BlockList, isIP } from "node:net";
import { UpError } from "../core/errors.ts";

export function resourceUrl(raw: string): string {
  const invalid = new UpError("BAD_ARGS", "use a public HTTPS URL with a DNS name, no credentials or fragment, on port 443");
  if (!URL.canParse(raw) || raw.length > 4096 || raw.includes("#") || /[\s\\]/.test(raw)) throw invalid;
  const u = new URL(raw);
  if (u.protocol !== "https:" || u.port || u.username || u.password || !u.hostname.includes(".") ||
      isIP(u.hostname) || u.hostname.includes(":") || /(^|\.)(localhost|local|internal)\.?$/i.test(u.hostname)) throw invalid;
  for (const k of u.searchParams.keys()) if (/key|token|password|secret|auth|signature/i.test(k)) throw invalid;
  return u.href;
}

// Query parameters whose values look like credentials. resourceUrl() already refuses the obvious names;
// the display redacts a wider set, because the human sees (and the audit log keeps) the full URL.
const SECRET_NAME = /key|token|secret|signature|password|passwd|auth|credential|session|jwt|bearer|cookie/i;
const SECRET_PART = new Set(["sig", "pwd", "pass", "otp", "pin"]);
const secretName = (name: string) => SECRET_NAME.test(name) || name.toLowerCase().split(/[^a-z0-9]+/).some((p) => SECRET_PART.has(p));

/** The URL as shown to the human: scheme, host, path and the full query, with secret-looking values redacted. */
export function displayUrl(url: string): { text: string; redacted: string[] } {
  const u = new URL(url);
  const redacted: string[] = [];
  const query = u.search.slice(1).split("&").filter(Boolean).map((pair) => {
    const name = [...new URLSearchParams(pair).keys()][0] ?? "";
    if (!secretName(name)) return pair;
    redacted.push(name);
    return `${pair.split("=")[0]}=[redacted]`;
  });
  return { text: `${u.protocol}//${u.host}${u.pathname}${query.length ? `?${query.join("&")}` : ""}`, redacted };
}

const excluded = new BlockList();
for (const subnet of ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "168.63.129.16/32", "169.254.0.0/16", "172.16.0.0/12",
  "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24",
  "203.0.113.0/24", "224.0.0.0/3"]) {
  const [ip, bits] = subnet.split("/");
  excluded.addSubnet(ip, Number(bits));
}

export function publicIPv4(ip: string) {
  return isIP(ip) === 4 && !excluded.check(ip);
}

export interface Reply {
  status: number;
  required?: string;
  response?: string;
  body: string;
}

export async function request(url: string, payment?: string): Promise<Reply> {
  const failure = new UpError("NETWORK_ERROR", "x402 HTTPS request failed or exceeded its limits");
  return new Promise<Reply>((resolve, reject) => {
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
      if (!payment || status < 200 || status >= 300) {
        resolve(reply);
        res.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 256 * 1024) { reject(failure); res.destroy(); return; }
        chunks.push(chunk);
      });
      res.on("error", () => reject(failure));
      res.on("end", () => resolve({ ...reply, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", () => reject(failure));
  }).catch(() => { throw failure; });
}

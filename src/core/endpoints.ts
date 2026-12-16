// Endpoint URLs the skill sends signed calls or chain reads to (RPC overrides, relayers,
// bundlers): https only; plain http only for this machine (loopback), never across a network.
import { UpError } from "./errors.ts";

/** localhost, 127.0.0.0/8 and ::1 (URL.hostname keeps IPv6 brackets). */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

/** Parses an endpoint URL and refuses anything but https (http only for loopback). Returns the parsed URL. */
export function assertEndpointUrl(raw: string, what: string): URL {
  let u: URL;
  try {
    u = new URL(String(raw).trim());
  } catch {
    throw new UpError("BAD_ARGS", `${what}: not a URL`, { hint: "pass a full https://… URL" });
  }
  if (u.protocol === "https:") return u;
  if (u.protocol === "http:" && isLoopbackHost(u.hostname)) return u;
  throw new UpError("BAD_ARGS", `${what} must use https:// (plain http:// only for this machine: localhost, 127.0.0.1, ::1)`, { hint: "plain http lets anyone on the network read and change the answers" });
}

import { describe, expect, it } from "vitest";
import { hashTypedData, maxUint256, zeroAddress } from "viem";
import { displayUrl, resourceUrl, publicIPv4 } from "../../../src/x402/http.ts";
import { authorization, selectOffer, settlement, units, usdc } from "../../../src/x402/protocol.ts";

const url = "https://api.example.org/report?day=1";
const payTo = "0x1111111111111111111111111111111111111111";
const req = { scheme: "exact", network: "eip155:8453", amount: "12500", asset: usdc(8453).asset, payTo,
  maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } };
const encode = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64");
const challenge = (changes = {}) => encode({ x402Version: 2, resource: { url }, accepts: [{ ...req, ...changes }] });
const offer = selectOffer(challenge(), url, 8453);

describe("x402 v2 exact", () => {
  it("chooses only native USDC for the requested chain and constructs a fresh EIP-3009 authorization", () => {
    const sepolia = { ...req, network: "eip155:84532", asset: usdc(84532).asset, maxTimeoutSeconds: 900,
      extra: { name: "USDC", version: "2", assetTransferMethod: "eip3009" } };
    const h = encode({ x402Version: 2, resource: { url }, accepts: [req, sepolia] });
    const o = selectOffer(h, url, 84532);
    expect(o.accepted).toEqual(sepolia);
    const a = authorization(o, payTo, 1000);
    expect(a.domain).toEqual({ name: "USDC", version: "2", verifyingContract: sepolia.asset, chainId: 84532 });
    expect(a.message).toMatchObject({ value: 12500n, validAfter: 0n, validBefore: 1300n });
    expect(hashTypedData(a)).not.toBe(hashTypedData(authorization(o, payTo, 1000)));
  });

  it.each([
    { scheme: "upto" }, { network: "eip155:42" }, { asset: payTo }, { payTo: zeroAddress }, { payTo: "someone" },
    { extra: { ...req.extra, assetTransferMethod: "permit2" } }, { extra: { ...req.extra, version: "1" } },
    { extra: { ...req.extra, name: "USDC" } }, { maxTimeoutSeconds: 1 }, { maxTimeoutSeconds: 60.5 },
    ...[1, "0", "01", "1.5", "1e2", "-1", String(maxUint256 + 1n)].map((amount) => ({ amount })),
  ])("rejects unsafe terms %j", (change) => {
    expect(() => selectOffer(challenge(change), url, 8453)).toThrow();
  });

  it("names the resource URL the seller declared, sanitized, when it differs", () => {
    const other = (u: unknown) => encode({ x402Version: 2, resource: { url: u }, accepts: [req] });
    const err = (u: unknown) => { try { selectOffer(other(u), url, 8453); } catch (e) { return e as { code: string; message: string; details: { declaredUrl: string } }; } throw new Error("accepted"); };
    expect(err("https://api.example.org/report")).toMatchObject({ code: "BAD_ARGS", details: { declaredUrl: "https://api.example.org/report" } });
    expect(err("https://api.example.org/report/?day=1").message).toContain("https://api.example.org/report/?day=1");
    expect(err("https://u:p@api.example.org/r?sig=abc#frag").details.declaredUrl).toBe("https://api.example.org/r?sig=[redacted]");
    expect(err("https://api.example.org/r?x=" + "ab".repeat(40)).details.declaredUrl).toBe("https://api.example.org/r?x=[redacted]");
    for (const bad of [undefined, 42, "javascript:alert(1)", "not a url", "https://x.org/" + "a".repeat(5000)]) {
      expect(err(bad).details.declaredUrl).toBe("<missing or invalid URL>");
    }
  });

  it("rejects v1, a different resource, unsupported chains, duplicate and oversized headers", () => {
    expect(() => selectOffer(challenge(), url + "0", 8453)).toThrow();
    expect(() => selectOffer(challenge(), url, 42)).toThrow();
    for (const header of [undefined, encode({ x402Version: 1, accepts: [req] }), challenge() + ",abc", "A".repeat(16500)]) {
      expect(() => selectOffer(header, url, 8453)).toThrow();
    }
  });

  it("parses limits exactly and never rounds up", () => {
    expect(units("0.000001")).toBe(1n);
    expect(units("9007199254740993.1")).toBe(9007199254740993100000n);
    for (const bad of [0, "0.0000001", "5e4", "1.", "-1", " 5", {}, undefined]) expect(() => units(bad)).toThrow();
  });

  it("refuses failed and mismatched settlement assertions", () => {
    const ok = { success: true, network: req.network, payer: payTo, transaction: "0x" + "12".repeat(32) };
    expect(settlement(encode(ok), offer, payTo)).toEqual({ transaction: ok.transaction, pending: false });
    expect(settlement(encode({ ...ok, success: false, errorReason: "settlement_pending" }), offer, payTo)).toEqual({ transaction: ok.transaction, pending: true });
    for (const bad of [{ payer: zeroAddress }, { network: "base" }, { success: false }, { amount: "1" }, { transaction: "" }]) {
      expect(() => settlement(encode({ ...ok, ...bad }), offer, payTo)).toThrow();
    }
  });
});

describe("public HTTPS transport", () => {
  it("shows the full query to the human and redacts secret-looking values", () => {
    expect(displayUrl("https://api.example.org/report?city=berlin&days=30")).toEqual({ text: "https://api.example.org/report?city=berlin&days=30", redacted: [] });
    expect(displayUrl("https://api.example.org/r?city=berlin&sig=abc&session_id=s1&x-Pwd=1&design=a&q=%20b")).toEqual({
      text: "https://api.example.org/r?city=berlin&sig=[redacted]&session_id=[redacted]&x-Pwd=[redacted]&design=a&q=%20b",
      redacted: ["sig", "session_id", "x-Pwd"],
    });
    expect(displayUrl("https://api.example.org/r?api%5Fkey=1&flag").text).toBe("https://api.example.org/r?api%5Fkey=[redacted]&flag");
  });

  it("uses a canonical public URL without credentials", () => {
    expect(resourceUrl(url)).toBe(url);
    for (const bad of ["http://example.org", "https://example.org:8443", "https://0x7f000001", "https://[::1]",
      "https://user@example.org", url + "#x", url + "&api_key=abc", "https://x.local", "https://localhost"]) {
      expect(() => resourceUrl(bad)).toThrow();
    }
  });
  it("checks the socket target including private, metadata, reserved and IPv4-mapped addresses", () => {
    for (const ip of ["10.1.1.1", "127.0.0.1", "100.64.5.1", "169.254.169.254", "172.20.1.2", "192.168.10.1",
      "192.0.2.1", "198.18.0.1", "224.1.2.3", "255.255.255.255", "::ffff:127.0.0.1", "192.88.99.1", "168.63.129.16",
      "2606:4700:4700::1111", "not-an-ip"]) expect(publicIPv4(ip)).toBe(false);
    expect(publicIPv4("1.1.1.1")).toBe(true);
  });
});

it("rejects credential-like query and path values before the network and masks seller paths", () => {
  for (const suffix of ["?code=example", "?sid=example", "?sig=value", "?session_id=x", "?%74icket=value",
    "/" + "a".repeat(40), "?x=" + "a".repeat(40)]) {
    expect(() => resourceUrl("https://api.example.org/report" + suffix)).toThrow();
  }
  // a word in the path is not a credential (no name matching on path segments), but the display still hides it
  for (const path of ["/auth/example", "/%73ecret/value", "/session/value"]) {
    expect(resourceUrl("https://api.example.org/report" + path)).toBe("https://api.example.org/report" + path);
    expect(displayUrl("https://api.example.org/report" + path).text).toBe("https://api.example.org/[redacted]");
  }
  const profile = "https://api.example.org/profile/" + payTo;
  expect(resourceUrl(profile)).toBe(profile);
});

it("redacts passphrase, code, hmac, sid, ticket, auth and session names and random tokens in the display", () => {
  const shown = displayUrl("https://api.example.org/r?city=berlin&passphrase=a&hmac=b&code=c&sid=d&ticket=e&oauth_state=f&SessionId=g&ref=AbCdEf1234567890xyZ&id=9f86d081884c7d65&days=30");
  expect(shown.text).toBe("https://api.example.org/r?city=berlin&passphrase=[redacted]&hmac=[redacted]&code=[redacted]&sid=[redacted]&ticket=[redacted]&oauth_state=[redacted]&SessionId=[redacted]&ref=[redacted]&id=[redacted]&days=30");
  expect(shown.redacted).toEqual(["passphrase", "hmac", "code", "sid", "ticket", "oauth_state", "SessionId", "ref", "id"]);
  for (const path of ["/files/9f86d081884c7d65/report", "/dl/AbCdEf1234567890xyZ", "/v1/eyJhbGciOiJIUzI1NiJ9.e30/x", "/" + "z".repeat(32), "/hmac/abc"]) {
    expect(displayUrl("https://api.example.org" + path + "?q=1")).toEqual({ text: "https://api.example.org/[redacted]", redacted: ["path"] });
  }
  // ordinary words, dates, numbers and addresses stay visible: they define what is bought
  for (const path of ["/reports/2024-annual-summary", "/weather/berlin/2026-12-18", "/items/1234567", "/profile/" + payTo]) {
    expect(displayUrl("https://api.example.org" + path).text).toBe("https://api.example.org" + path);
  }
  for (const bad of ["?passphrase=x", "?hmac=y", "?csrf_token=z"]) expect(() => resourceUrl("https://api.example.org/r" + bad)).toThrow();
});

describe("resource URL matrix (review M1)", () => {
  const base = "https://api.example.com";
  const usdcBase = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const hash = "0x" + "ab12".repeat(16);
  // ordinary paid resources: token and transaction lookups, UUIDs, slugs, CIDs and words that merely sound secret
  const accepted = [
    `/v1/tokens/${usdcBase}/price`, `/v1/token/${usdcBase}`, `/v1/price?tokenAddress=${usdcBase}`, `/v1/price?token=${usdcBase}`,
    `/v1/tx/${hash}`, `/v1/blocks/${hash}.json`, "/orders/550e8400-e29b-41d4-a716-446655440000",
    "/v1/orders?id=550E8400-E29B-41D4-A716-446655440000", "/articles/how-to-build-an-autonomous-payment-agent",
    "/ipfs/bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi", "/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG",
    "/keyboards/mechanical", "/authors/42", "/sessions/2026-12-18/agenda", "/cookies/recipes", "/postal-code/10115",
    "/source-code/review", "/search?keyword=bitcoin", "/books?author=tolkien", "/geo?postal_code=10115&country_code=DE",
    "/rates?currencyCode=EUR&access_level=public", "/v1/weather?city=berlin", "/v1/chat/completions",
    "/v1/models/claude-sonnet-5-5/completions", "/map;lat=52;lon=13", `/v1/balance;token=${usdcBase}`,
  ];
  // credentials, signed URLs and opaque tokens: refused before any request (key-shaped samples are assembled at
  // run time so secret scanners do not mistake these fakes for real keys)
  const refused = [
    "/r?api_key=abc", "/r?apiKey=abc", "/r?x-api-key=abc", "/r?access_token=abc", "/r?accessToken=abc", "/r?accesstoken=abc",
    "/r?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIA%2F20261218&X-Amz-Signature=abc", "/r?Signature=abc",
    "/r?code=abc", "/r?pin=1234", "/r?code_verifier=abc", "/r?pass=x", "/r?SessionId=x", "/r?oauth_state=x",
    "/r?client_secret=x", `/r?api_key=${usdcBase}x`, `/r?private_key=${hash}`, `/r?apikey=550e8400-e29b-41d4-a716-446655440000`,
    "/v1/keys/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCdEf",
    "/v1/eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c/x",
    "/files/" + "9f86d081884c7d65".repeat(4), "/r?ref=" + ["sk", "live", "abcdefghijklmnopqrstuvwx"].join("_"), "/v1/" + ["sk", "proj", "AbCdEfGhIjKlMnOpQrStUvWxYz012345"].join("-") + "/x",
    "/solana/account/9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", "/r?q=%2541", "/r?x=" + "a".repeat(40),
    // whole words still catch numbered, plural and compound names, and weak words without a kind
    "/r?JSESSIONID=x", "/r?PHPSESSID=x", "/r?userpassword=x", "/r?apisecret=x", "/r?tokens=x", "/r?keys=x", "/r?key2=x",
    "/r?token1=x", "/r?one_time_code=1", "/r?one_time_pin=1", "/r?one_time_pass=1", "/r?http_pass=x", "/r?zip_pass=x",
    "/r?item_pin=1", "/r?access=x", "/r?access_id=x", "/r?authcode=x", "/r?appkey=x", "/r?privkey=x", "/r?userkey=x",
    "/r?authentication=x", "/r?authz=x",
    // parameters inside a path segment are checked by name too
    "/r;jsessionid=abc123", "/r;token=abc", "/v1/api_key=abc/x", "/v1/r;a=1;sig=abc",
    // only an address value is exempt under a secret-sounding name
    "/r?token=USDC", "/r?tokenId=1",
  ];
  // Known trade-off: a lowercase hyphenated key whose parts are at most 24 characters passes as a slug.
  accepted.push("/v1/" + ["sk", "live", "abcdefghijklmnopqrstuvwx"].join("-"));
  it.each(accepted)("accepts %s", (path) => expect(resourceUrl(base + path)).toBe(new URL(base + path).href));
  it.each(refused)("refuses %s", (path) => expect(() => resourceUrl(base + path)).toThrow(/^refused before any request/));

  it("names the refusing rule and the part, never the value", () => {
    const fail = (path: string) => { try { resourceUrl(base + path); } catch (e) { return e as { message: string; details: unknown }; } throw new Error("accepted"); };
    expect(fail("/r?city=berlin&api_key=s3cr3tvalue")).toMatchObject({ details: { rule: "name looks like a credential", part: 'query parameter 2 ("api_key")' } });
    const opaqueValue = fail("/r?ref=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789");
    expect(opaqueValue.details).toMatchObject({ part: 'query parameter 1 ("ref")', rule: expect.stringMatching(/^value looks like an opaque token/) });
    expect(opaqueValue.message).not.toContain("AbCdEf");
    const opaqueName = fail("/r?AbCdEfGhIjKlMnOpQrStUvWxYz0123456789=1");
    expect(opaqueName.details).toMatchObject({ part: "query parameter 1 (name redacted)", rule: "name looks like an opaque token" });
    expect(opaqueName.message).not.toContain("AbCdEf");
    expect(fail("/v1/r;jsessionid=abc123").details).toEqual({ rule: "holds a parameter whose name looks like a credential", part: "path segment 2" });
    const path = fail("/v1/keys/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/x");
    expect(path.details).toEqual({ rule: "looks like an opaque token", part: "path segment 3" });
    expect(path.message).not.toContain("AbCdEf");
  });

  it("keeps the display conservative: secret-sounding words and every long run stay hidden from the human", () => {
    expect(displayUrl(base + `/v1/tokens/${usdcBase}/price`).text).toBe(base + "/[redacted]");
    expect(displayUrl(base + `/v1/tx/${hash}`).text).toBe(base + "/[redacted]");
    expect(displayUrl(base + `/v1/price?tokenAddress=${usdcBase}`)).toEqual({ text: base + "/v1/price?tokenAddress=[redacted]", redacted: ["tokenAddress"] });
    expect(displayUrl(base + "/orders/550e8400-e29b-41d4-a716-446655440000").text).toBe(base + "/[redacted]");
  });
});

it("rejects malformed or preassigned payment identifiers", () => {
  for (const info of [{}, { required: "true" }, { required: true, id: "seller-selected" }]) {
    const header = encode({ x402Version: 2, resource: { url }, accepts: [req], extensions: { "payment-identifier": { info } } });
    expect(() => selectOffer(header, url, 8453)).toThrow(/payment-identifier/);
  }
});

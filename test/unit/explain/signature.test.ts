// Signature requests (src/explain/signature.ts): what a signature lets someone else do, who, how much, until when.
import { describe, expect, it } from "vitest";
import { getAddress } from "viem";
import { explainSignature, parseSiwe, readGrants } from "../../../src/explain/signature.ts";
import type { Lookup } from "../../../src/explain/types.ts";

const PROFILE = getAddress("0x7f88f355fbdaf681c7b8341dffd02375ab5a0ed2");
const USDC = getAddress("0x1000000000000000000000000000000000000022");
const SELLER = getAddress("0x1000000000000000000000000000000000000033");
const NOW = 1_800_000_000;
const lookup: Lookup = { chainId: 8453, chainName: "Base", nativeSymbol: "ETH", profile: PROFILE, names: {}, tokens: { [USDC.toLowerCase()]: { symbol: "USDC", decimals: 6, standard: "ERC20" } } };
const siwe = (o: { domain?: string; uri?: string; chain?: number; nonce?: string | null; expires?: string } = {}) =>
  [`${o.domain ?? "app.example.org"} wants you to sign in with your Ethereum account:`, PROFILE, "", "Sign in to Example.", "", `URI: ${o.uri ?? "https://app.example.org/login"}`, "Version: 1", `Chain ID: ${o.chain ?? 8453}`, ...(o.nonce === null ? [] : [`Nonce: ${o.nonce ?? "a1b2c3d4"}`]), "Issued At: 2026-12-19T10:00:00Z", ...(o.expires ? [`Expiration Time: ${o.expires}`] : [])].join("\n");
const typed = (primaryType: string, message: Record<string, unknown>, domain: Record<string, unknown> = { name: "USD Coin", chainId: 8453, verifyingContract: USDC }) => explainSignature({ request: { type: "typed-data", domain, primaryType, message }, lookup, now: NOW });

describe("sign-in messages (EIP-4361)", () => {
  it("parses the message", () => {
    expect(parseSiwe(siwe({ expires: "2027-01-20T10:00:00Z" }))).toMatchObject({ domain: "app.example.org", address: PROFILE, statement: "Sign in to Example.", uri: "https://app.example.org/login", chainId: 8453, nonce: "a1b2c3d4", expirationTime: "2027-01-20T10:00:00Z" });
    expect(parseSiwe("hello")).toBeUndefined();
  });
  it("a well-formed sign-in: which site, as whom, until when; it moves nothing", () => {
    const e = explainSignature({ request: { type: "message", message: siwe({ expires: "2027-01-20T10:00:00Z" }) }, lookup, now: NOW });
    expect(e).toMatchObject({ severity: "notable", headline: "Sign in to app.example.org", confirmFirst: true, reversible: "no", confirmReason: "it signs in to a website as the profile" });
    expect(e.what).toBe("sign in to app.example.org as my profile");
    expect(e.effects[0]).toBe("app.example.org will treat me as logged in as 0x7F88…0ed2, until 2027-01-20 10:00:00 UTC.");
    expect(e.effects[1]).toBe("It moves nothing by itself: no coins, no tokens, no permissions.");
    expect(e.dangers).toEqual([]);
  });
  it("a sign-in whose address points elsewhere, for another network or without a one-time number is a caution", () => {
    const e = explainSignature({ request: { type: "message", message: siwe({ uri: "https://evil.example.net/x", chain: 1, nonce: null }) }, lookup, now: NOW });
    expect(e.severity).toBe("caution");
    expect(e.dangers.map((d) => d.id)).toEqual(["X-SIWE1", "X-SIWE2", "X-SIWE4"]);
    expect(e.dangers[0].text).toMatch(/says it is for app\.example\.org, but its address points to evil\.example\.net/);
  });
});

describe("plain messages", () => {
  it("an arbitrary message gets the one advisory of the mobile app", () => {
    const e = explainSignature({ request: { type: "message", message: "I agree to the terms of Example." }, lookup, now: NOW });
    expect(e).toMatchObject({ severity: "caution", headline: "Sign a message" });
    expect(e.dangers[0].text).toBe("Signing an arbitrary message can be dangerous. Only do it if you understand the message and trust who asked for it. Readable text is no proof of what it will be used for.");
    expect(e.effects[0]).toBe('The message: "I agree to the terms of Example."');
  });
  it("unreadable data is a danger: it could stand for anything", () => {
    const e = explainSignature({ request: { type: "message", message: `0x${"ab".repeat(32)}`, raw: true }, lookup, now: NOW });
    expect(e.severity).toBe("danger");
    expect(e.dangers[0].id).toBe("X-MSG2");
    expect(e.sayShort).not.toContain("abab");
  });
});

describe("typed data that moves or grants tokens", () => {
  it("x402 / ERC-3009 TransferWithAuthorization: who gets how much, until when, and that anyone can submit it", () => {
    const e = explainSignature({ request: { type: "typed-data", domain: { verifyingContract: USDC, chainId: 8453 }, primaryType: "TransferWithAuthorization", message: { from: PROFILE, to: SELLER, value: "500000", validAfter: "0", validBefore: String(NOW + 300), nonce: `0x${"01".repeat(32)}` } }, lookup, now: NOW, payFor: "news.example.com" });
    // a payment built by the skill's own x402 verb: one fixed amount to one fixed recipient, for five minutes. As
    // routine as a send: inside the limits it just runs (the owner's rule), and the result says what was paid.
    expect(e).toMatchObject({ severity: "routine", headline: "Pay 0.5 USDC to news.example.com", confirmFirst: false, reversible: "no" });
    expect(e.confirmReason).toBeUndefined();
    expect(e.what).toBe("pay 0.5 USDC to 0x1000…0033 for news.example.com");
    expect(e.effects[0]).toBe("Whoever holds this signature can move 0.5 USDC from my profile to 0x1000…0033, until 2027-01-15 08:05 UTC (5 minutes from now).");
    expect(e.effects[1]).toBe("Anyone who gets hold of the signature can submit it, but the money can only go to that recipient.");
    expect(e.reversibleNote).toMatch(/can't be taken back once it is handed over/);
    expect(e.sayShort).toBe("I'll pay 0.5 USDC to 0x1000…0033 for news.example.com. Off it goes!");
  });
  it("the same structure outside the x402 verb, or one that stays valid for long, is not routine", () => {
    const message = { from: PROFILE, to: SELLER, value: "500000", validAfter: "0", validBefore: String(NOW + 300) };
    const raw = typed("TransferWithAuthorization", message);
    expect(raw).toMatchObject({ severity: "caution", confirmFirst: true, confirmReason: "it lets someone else move tokens later" });
    expect(raw.sayShort).toMatch(/^⚠️ I'd sign a transfer authorisation that lets someone move 0\.5 USDC from my profile to 0x1000…0033/);
    const long = explainSignature({ request: { type: "typed-data", domain: { verifyingContract: USDC, chainId: 8453 }, primaryType: "TransferWithAuthorization", message: { ...message, validBefore: String(NOW + 7 * 86_400) } }, lookup, now: NOW, payFor: "news.example.com" });
    expect(long).toMatchObject({ severity: "caution", confirmFirst: true });
    const otherPayer = explainSignature({ request: { type: "typed-data", domain: { verifyingContract: USDC, chainId: 8453 }, primaryType: "TransferWithAuthorization", message: { ...message, from: SELLER } }, lookup, now: NOW, payFor: "news.example.com" });
    expect(otherPayer.severity).toBe("caution");
  });
  it("EIP-2612 Permit: the spender, the amount, the deadline; unlimited and open-ended are dangers", () => {
    const finite = typed("Permit", { owner: PROFILE, spender: SELLER, value: 25_000_000n, nonce: 0, deadline: NOW + 3600 });
    expect(finite.severity).toBe("caution");
    expect(finite.effects[0]).toBe("Whoever holds this signature can let 0x1000…0033 take up to 25 USDC from my profile, until 2027-01-15 09:00 UTC (1 hour from now).");
    expect(finite.effects[1]).toBe("Only 0x1000…0033 can use it.");
    const unlimited = typed("Permit", { owner: PROFILE, spender: SELLER, value: 2n ** 256n - 1n, nonce: 0, deadline: 2n ** 256n - 1n });
    expect(unlimited.severity).toBe("danger");
    expect(unlimited.dangers.map((d) => d.id)).toEqual(["X3", "X-SIG2"]);
    expect(unlimited.dangers[0].text).toMatch(/could take everything: all USDC of my profile, now and later/);
    expect(unlimited.effects[0]).toMatch(/take an unlimited amount of USDC from my profile, with no end date/);
  });
  it("DAI-style permit (allowed: true) is unlimited", () => {
    const e = typed("Permit", { holder: PROFILE, spender: SELLER, nonce: 0, expiry: 0, allowed: true });
    expect(e.severity).toBe("danger");
    expect(e.dangers.map((d) => d.id)).toContain("X3");
  });
  it("Permit2: single, batch and transfer forms name the token inside the message", () => {
    const P2 = { name: "Permit2", chainId: 8453, verifyingContract: getAddress("0x000000000022d473030f116ddee9f6b43ac78ba3") };
    const single = typed("PermitSingle", { details: { token: USDC, amount: 1_000_000n, expiration: NOW + 86_400, nonce: 0 }, spender: SELLER, sigDeadline: NOW + 600 }, P2);
    expect(single.effects[0]).toBe("Whoever holds this signature can let 0x1000…0033 take up to 1 USDC from my profile, until 2027-01-16 08:00 UTC (1 day from now).");
    const max160 = typed("PermitSingle", { details: { token: USDC, amount: 2n ** 160n - 1n, expiration: 2n ** 48n - 1n, nonce: 0 }, spender: SELLER, sigDeadline: NOW + 600 }, P2);
    expect(max160.severity).toBe("danger");
    const transfer = typed("PermitTransferFrom", { permitted: { token: USDC, amount: 2_000_000n }, spender: SELLER, nonce: 1, deadline: NOW + 60 }, P2);
    expect(transfer.what).toMatch(/let 0x1000…0033 take up to 2 USDC from my profile/);
    expect(readGrants("PermitBatch", { details: [{ token: USDC, amount: 1n, expiration: 1 }, { token: SELLER, amount: 2n, expiration: 1 }], spender: SELLER }, P2)).toHaveLength(2);
  });
  it("a permit that names another payer, or another network, says so", () => {
    const e = typed("Permit", { owner: SELLER, spender: SELLER, value: 1n, nonce: 0, deadline: NOW + 60 }, { name: "USD Coin", chainId: 1, verifyingContract: USDC });
    expect(e.dangers.map((d) => d.id)).toEqual(expect.arrayContaining(["X-SIG4", "X-SIG5"]));
  });
  it("an expired authorisation is said to be expired", () => {
    const e = typed("Permit", { owner: PROFILE, spender: SELLER, value: 1n, nonce: 0, deadline: NOW - 1 });
    expect(e.dangers.map((d) => d.id)).toContain("X-SIG3");
  });
});

describe("typed data the skill cannot read", () => {
  it("is a danger: it says it cannot tell what the signature allows and shows only the names of its parts", () => {
    const e = typed("OrderComponents", { offerer: PROFILE, zone: SELLER, offer: [], consideration: [], salt: "1" }, { name: "Seaport", chainId: 8453, verifyingContract: SELLER });
    expect(e).toMatchObject({ severity: "danger", headline: 'Sign "OrderComponents" for Seaport', confirmFirst: true, confirmReason: "I can't tell what this signature allows" });
    expect(e.dangers[0].text).toBe("I can't tell what this signature allows. Signed data like this can authorise orders, swaps or moving assets, without any transaction that you would see first.");
    expect(e.effects[1]).toBe("Its parts are named: offerer, zone, offer, consideration, salt.");
  });
  it("a known structure with missing parts is not guessed", () => {
    const e = typed("Permit", { owner: PROFILE, spender: SELLER }, { name: "X" });
    expect(e.severity).toBe("danger");
    expect(e.dangers.map((d) => d.id)).toEqual(["X-SIG1", "X-SIG6"]);
  });
});

describe("after signing", () => {
  it("says what was signed, without asking again", () => {
    const e = explainSignature({ request: { type: "message", message: siwe() }, lookup, now: NOW, done: true });
    expect(e).toMatchObject({ done: true, confirmFirst: false });
    expect(e.sayShort).toBe("Done: I signed in to app.example.org as my profile.");
  });
});

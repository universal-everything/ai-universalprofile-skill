// Canonical deployed UP + KM in the local EVM. Only the Base chain identity, USDC, HTTPS
// seller and receipt are fixtures. No public RPCs, facilitator, real USDC or persistent key.
import { beforeAll, expect, it, vi } from "vitest";
import { createHash, createHmac } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashTypedData, keccak256, pad, parseEther, stringToHex, toHex, type Address, type Hex } from "viem";
import { getHarness, type Harness } from "./harness.ts";
import { testContext, testSigner } from "../support/context.ts";
import { deployProfileFor, runVerb } from "../support/mock-relayer.ts";
import { DEFAULT_POLICY, savePolicy } from "../../src/core/policy.ts";
import { paths } from "../../src/core/home.ts";
import { assertNothingSecretToWrite, clearSecretsForTests, registerSecret } from "../../src/core/secret-guard.ts";
import { UpError } from "../../src/core/errors.ts";
import { renderError, renderResult } from "../../src/core/output.ts";
import type { VerbContext, VerbResult } from "../../src/core/types.ts";
import { pay, status } from "../../src/x402/run.ts";
import { suspendX402, suspensionFile } from "../../src/x402/suspension.ts";
import { getVerb } from "../../src/core/verbs.ts";
import { usdc } from "../../src/x402/protocol.ts";
import { isValidSignature1271 } from "../../src/lsp/verbs-sign.ts";
import "../../src/x402/verbs.ts";
import "../../src/verbs/setup.ts";

let h: Harness;
const agent = testSigner();
let profile: Address;
let unsigned: Address;
const args = { chain: "base", url: "https://api.example.org/item", "max-usdc": "0.05" };
const asset = usdc(8453).asset;
const to = "0x1111111111111111111111111111111111111111";
const tx = toHex(123, { size: 32 });
const encode = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");
const terms = { scheme: "exact", network: "eip155:8453", asset, amount: "50000", payTo: to,
  maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } };
const challenge = (change = {}) => ({ status: 402, body: "", required: encode({
  x402Version: 2, resource: { url: args.url, description: "untrusted" }, accepts: [{ ...terms, ...change }],
}) });
const approved = { approval: "I approve one test request" };
const preview = { dryRun: true };
const preview_ = preview;
const topic = (sig: string) => keccak256(stringToHex(sig));
const addressTopic = (a: Address) => pad(a.toLowerCase() as Hex);

beforeAll(async () => {
  h = await getHarness();
  await h.fund(agent.address, parseEther("10"));
  const c = testContext(h.newHome(), agent, approved);
  profile = (await deployProfileFor(c, agent, h.chainId)).profile;
  unsigned = (await deployProfileFor(c, agent, h.chainId, { permissions: 16n })).profile;
});

async function fixture(limits: { x402MonthlyUSDC?: string; x402MaxPerPaymentUSDC?: string } = { x402MonthlyUSDC: "0.10" }, chainId = 8453) {
  const token = usdc(chainId).asset;
  const home = h.newHome();
  await savePolicy(home, { ...DEFAULT_POLICY, allowAdmin: true, allowTokenMoves: true, ...limits });
  let logs: unknown[] = [];
  let balance = 50000n;
  let receiptValue = 50000n;
  let missingReceipts = 0;
  const sign = vi.fn(agent.signTypedData);
  const ctx = (flags = {}) => {
    const c = testContext(home, { ...agent, signTypedData: sign }, flags);
    const request = async (id: number, method: string, params: any[] = []) => {
      expect(id).toBe(chainId);
      if (method === "eth_blockNumber") return "0x100";
      if (method === "eth_getLogs") return logs.length ? [{ transactionHash: tx }] : [];
      if (method === "eth_chainId") return toHex(chainId);
      if (method === "eth_getTransactionReceipt") return missingReceipts-- > 0 ? null : { status: "0x1", transactionHash: tx, logs };
      if (method === "eth_call" && params[0].to === token) return toHex(balance, { size: 32 });
      if (method !== "eth_call" && method !== "eth_getCode") throw new Error("unexpected RPC");
      return h.request(method, params);
    };
    c.rpc.request = request as VerbContext["rpc"]["request"];
    return c;
  };
  const input = { ...args, profile };
  const probe = async () => challenge();
  const quote = async () => {
    const { data } = await pay(ctx(preview), input, probe);
    if (!("quote" in data)) throw new Error("expected a preview");
    return data.quote;
  };
  return { ctx, input, quote, home, sign, probe, setBalance: (v: bigint) => { balance = v; }, receiptAmount: (v: bigint) => { receiptValue = v; }, receiptMissing: (n: number) => { missingReceipts = n; }, receipt(nonce: Hex) {
    logs = [
      { address: token, topics: [topic("AuthorizationUsed(address,bytes32)"), addressTopic(profile), nonce], data: "0x" },
      { address: token, topics: [topic("Transfer(address,address,uint256)"), addressTopic(profile), addressTopic(to)], data: toHex(receiptValue, { size: 32 }) },
    ];
  } };
}

it("registers the command, requires an explicit supported chain and previews without signing or counting", async () => {
  const f = await fixture();
  for (const chain of ["lukso", ""]) await expect(runVerb(f.ctx(preview), "x402 pay", { ...args, chain })).rejects.toThrow();
  const quote = await f.quote();
  expect(f.sign).not.toHaveBeenCalled();
  expect(existsSync(join(f.home, "x402"))).toBe(false);
  // above the per-payment limit (zero here): --yes is refused, only the human's approval passes
  await expect(pay(f.ctx({ yes: true }), { ...f.input, quote }, f.probe)).rejects.toMatchObject({ code: "POLICY_DENIED" });
  await expect(pay(f.ctx(approved), f.input, f.probe)).rejects.toMatchObject({ code: "POLICY_DENIED", message: /x402MaxPerPaymentUSDC/ });
  await expect(pay(f.ctx(approved), { ...f.input, quote }, async () => challenge({ payTo: agent.address }))).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
  await expect(pay(f.ctx(approved), { ...f.input, quote }, async () => challenge({ amount: "49999" }))).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
  await expect(pay(f.ctx(approved), { ...f.input, quote }, async () => challenge({ amount: "50001" }))).rejects.toMatchObject({ code: "POLICY_DENIED" });
  await expect(pay(f.ctx(preview), { ...f.input, profile: unsigned }, f.probe)).rejects.toThrow(/SIGN/);
  f.setBalance(49999n);
  await expect(f.quote()).rejects.toThrow(/insufficient/);
  expect(f.sign).not.toHaveBeenCalled();
});

it("pays once as the UP, verifies ERC-1271 and checks the exact receipt without logging the signature", async () => {
  const f = await fixture();
  const quote = await f.quote();
  const payments: string[] = [];
  const c = f.ctx(approved);
  const get = vi.fn(async (url: string, payment?: string) => {
    expect(url).toBe(args.url);
    if (!payment) return challenge();
    payments.push(payment);
    const a = JSON.parse(Buffer.from(payment, "base64").toString()).payload.authorization;
    f.receipt(a.nonce);
    return { status: 200, body: "result", response: encode({ success: true, network: terms.network, payer: profile, transaction: tx }) };
  });
  const result = await pay(c, { ...f.input, quote }, get);
  expect(get).toHaveBeenCalledTimes(2);
  expect(payments).toHaveLength(1);
  const wire = JSON.parse(Buffer.from(payments[0], "base64").toString());
  expect(wire).toMatchObject({ x402Version: 2, resource: { url: args.url }, accepted: terms,
    payload: { authorization: { from: profile, to, value: "50000", validAfter: "0" } } });
  const td = f.sign.mock.calls[0][0];
  const hash = hashTypedData({ ...td, message: wire.payload.authorization } as any);
  expect((await isValidSignature1271(c, 8453, profile, hash, wire.payload.signature)).valid).toBe(true);
  // by default the paid content goes to the agent directly, flagged as untrusted; nothing is written to a file
  expect(result.data).toMatchObject({ settled: true, transaction: tx, untrustedBody: "result" });
  expect(result.data).not.toHaveProperty("bodyFile");
  expect(result.warnings[0]).toMatch(/untrusted/);
  const audit = readFileSync(paths.audit(f.home), "utf8");
  expect(audit).toContain(hash);
  for (const secret of [wire.payload.signature, payments[0]]) expect(audit + JSON.stringify(result)).not.toContain(secret);
  await expect(pay(c, { ...f.input, quote }, get)).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
  expect(f.sign).toHaveBeenCalledOnce();
});

it("never resends on timeout, keeps the reservation and rejects an unrelated receipt and a third charge", async () => {
  const f = await fixture({ x402MonthlyUSDC: "0.10", x402MaxPerPaymentUSDC: "0.05" });
  let paid = 0;
  const c = f.ctx({ yes: true });
  const get = async (_url: string, payment?: string) => {
    if (!payment) return challenge();
    if (++paid === 1) throw new Error(payment);
    f.receipt(toHex(1, { size: 32 }));
    return { status: 500, body: "", response: encode({ success: true, transaction: tx, network: terms.network }) };
  };
  for (let i = 0; i < 2; i++) {
    if (i) await expect(pay(c, f.input, get)).rejects.toMatchObject({ code: "POLICY_DENIED" });
    const once = i ? { ...f.input, quote: await f.quote() } : f.input;
    await expect(pay(i ? f.ctx(approved) : c, once, get)).rejects.toMatchObject({ code: "X402_DELIVERY_FAILED", details: { profile, confirmedOnChain: false } });
    expect(paid).toBe(i + 1);
  }
  await expect(pay(c, f.input, get)).rejects.toMatchObject({ code: "POLICY_DENIED", message: /remaining monthly/ });
  expect(f.sign).toHaveBeenCalledTimes(2);
});

it("pays alone inside the human-set limits and needs the human above them, without changing the limits", async () => {
  const f = await fixture({ x402MonthlyUSDC: "0.10", x402MaxPerPaymentUSDC: "0.05" });
  const paidGet = (body: string) => vi.fn(async (_url: string, payment?: string) => {
    if (!payment) return challenge();
    f.receipt(JSON.parse(Buffer.from(payment, "base64").toString()).payload.authorization.nonce);
    return { status: 200, body, response: encode({ success: true, network: terms.network, payer: profile, transaction: tx }) };
  });
  // inside both limits: --yes, no preview, quote or approval
  const preview = await pay(f.ctx(preview_), f.input, f.probe);
  expect(preview).toMatchObject({ data: { withinLimits: true, maxPerPaymentUSDC: "0.05", monthlyUSDC: "0.1" }, warnings: [] });
  expect((await pay(f.ctx({ yes: true }), f.input, paidGet("one"))).data).toMatchObject({ settled: true, withinLimits: true });
  const audit = readFileSync(paths.audit(f.home), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  expect(audit.at(-1)).toMatchObject({ action: "x402 pay", decision: "policy" });
  expect(audit.at(-1).approval).toBeUndefined();
  // without --yes or --approval nothing is signed
  await expect(pay(f.ctx({ yes: false }), f.input, paidGet("x"))).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
  // above the per-payment limit: refused with --yes, one payment with the human's approval and the preview's quote
  const policyBefore = readFileSync(paths.policy(f.home), "utf8");
  const pricey = async () => challenge({ amount: "60000" });
  f.setBalance(10n ** 9n);
  const input = { ...f.input, "max-usdc": "1" };
  await expect(pay(f.ctx({ yes: true }), input, pricey)).rejects.toMatchObject({ code: "POLICY_DENIED", message: /x402MaxPerPaymentUSDC/ });
  const over = await pay(f.ctx(preview_), input, pricey);
  expect(over.data).toMatchObject({ withinLimits: false });
  expect(over.warnings[0]).toMatch(/human's approval.*does not change the limits/);
  const get = vi.fn(async (_url: string, payment?: string) => {
    if (!payment) return challenge({ amount: "60000" });
    const a = JSON.parse(Buffer.from(payment, "base64").toString()).payload.authorization;
    f.receipt(a.nonce);
    return { status: 200, body: "two", response: encode({ success: true, network: terms.network, transaction: tx }) };
  });
  f.receiptAmount(60000n);
  const result = await pay(f.ctx({ ...approved, yes: true }), { ...input, quote: (over.data as { quote: string }).quote }, get);
  expect(result.data).toMatchObject({ settled: true, delivery: "delivered" });
  const approvedLine = readFileSync(paths.audit(f.home), "utf8").trim().split("\n").map((l) => JSON.parse(l)).at(-1);
  expect(approvedLine).toMatchObject({ action: "x402 pay", decision: "code", kind: "action" });
  expect(approvedLine.approval).toBeUndefined();
  expect(readFileSync(paths.policy(f.home), "utf8")).toBe(policyBefore);
  // the approved payment counted (0.05 + 0.06 > 0.10): the next autonomous one is outside the monthly budget
  f.receiptAmount(50000n);
  await expect(pay(f.ctx({ yes: true }), f.input, paidGet("three"))).rejects.toMatchObject({ code: "POLICY_DENIED", message: /remaining monthly/ });
  expect(f.sign).toHaveBeenCalledTimes(2);
});

it("needs the human with unset limits and fails closed with a corrupt counter or policy value", async () => {
  const f = await fixture();
  await savePolicy(f.home, DEFAULT_POLICY);
  const { data, warnings } = await pay(f.ctx(preview), f.input, f.probe);
  expect(data).toMatchObject({ withinLimits: false, monthlyUSDC: "0", maxPerPaymentUSDC: "0" });
  expect(warnings[0]).toMatch(/x402MaxPerPaymentUSDC/);
  await expect(pay(f.ctx({ yes: true }), f.input, f.probe)).rejects.toMatchObject({ code: "POLICY_DENIED" });
  await expect(pay(f.ctx({ yes: true }), { ...f.input, quote: (data as { quote: string }).quote }, f.probe)).rejects.toMatchObject({ code: "POLICY_DENIED" });
  for (const bad of [0.1, "1e3", "-1", "0.0000001"]) {
    writeFileSync(paths.policy(f.home), JSON.stringify({ ...DEFAULT_POLICY, x402MonthlyUSDC: bad }));
    await expect(f.quote()).rejects.toMatchObject({ code: "POLICY_DENIED", message: /x402MonthlyUSDC/ });
  }
  await savePolicy(f.home, { ...DEFAULT_POLICY, x402MonthlyUSDC: "1" });
  mkdirSync(join(f.home, "x402"));
  writeFileSync(join(f.home, "x402", "8453-" + new Date().toISOString().slice(0, 7) + ".json"), '{"authorized":-1}');
  await expect(f.quote()).rejects.toMatchObject({ code: "POLICY_DENIED" });
  expect(f.sign).not.toHaveBeenCalled();
});

it("retains a pending settlement hash for reconciliation without claiming the resource", async () => {
  const f = await fixture();
  const outcome = await pay(f.ctx(approved), { ...f.input, quote: await f.quote() }, async (_url, header) =>
    !header ? challenge() : { status: 503, body: "", response: encode({
      success: false, errorReason: "settlement_pending", network: terms.network, transaction: tx,
    }) }).catch((e) => e);
  expect(outcome).toMatchObject({ code: "X402_DELIVERY_FAILED", details: { transaction: tx, status: 503, confirmedOnChain: false } });
  expect(f.sign).toHaveBeenCalledOnce();
});

it("stops a bad signature at the profile before any paid request", async () => {
  const f = await fixture();
  const quote = await f.quote();
  f.sign.mockImplementationOnce(testSigner().signTypedData);
  const get = vi.fn(f.probe);
  await expect(pay(f.ctx(approved), { ...f.input, quote }, get)).rejects.toMatchObject({ code: "NOT_AUTHORISED" });
  expect(get).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledWith(args.url);
  await expect(pay(f.ctx(approved), { ...f.input, quote }, get)).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
});

it("rejects a stale quote without issuing a signature", async () => {
  const f = await fixture();
  const quote = await f.quote();
  const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301000);
  try {
    await expect(pay(f.ctx(approved), { ...f.input, quote }, f.probe)).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    expect(f.sign).not.toHaveBeenCalled();
  } finally { time.mockRestore(); }
});

it("waits a bounded time for a lagging receipt and keeps paid content whose settlement stays unconfirmed", async () => {
  const f = await fixture({ x402MonthlyUSDC: "1", x402MaxPerPaymentUSDC: "0.05" });
  const sleeps: number[] = [];
  const poll = { everyMs: 2000, forMs: 20000, sleep: async (ms: number) => { sleeps.push(ms); } };
  let paidGets = 0;
  const seller = (response?: (nonce: Hex) => string | undefined) => async (_url: string, payment?: string) => {
    if (!payment) return challenge();
    paidGets++;
    const nonce = JSON.parse(Buffer.from(payment, "base64").toString()).payload.authorization.nonce;
    f.receipt(nonce);
    return { status: 200, body: "paid content", response: response ? response(nonce) : encode({ success: true, network: terms.network, transaction: tx }) };
  };
  // the RPC is three polls behind the facilitator: still settled
  f.receiptMissing(3);
  const late = await pay(f.ctx({ yes: true }), f.input, seller(), poll);
  expect(late.data).toMatchObject({ settled: true, untrustedBody: "paid content" });
  expect(sleeps).toEqual([2000, 2000, 2000]);
  // never visible within the bound: the paid body comes back, flagged, with reconciliation details, and nothing is paid twice
  sleeps.length = 0;
  f.receiptMissing(1000);
  const lost = await pay(f.ctx({ yes: true }), f.input, seller(), poll);
  expect(sleeps).toHaveLength(10);
  expect(lost.data).toMatchObject({ settled: "unconfirmed", untrustedBody: "paid content", transaction: tx, status: 200,
    reconcile: { asset, authorizer: profile, transaction: tx, chainId: 8453 } });
  expect((lost.data as { reconcile: { nonce: string } }).reconcile.nonce).toMatch(/^0x[0-9a-f]{64}$/);
  expect(lost.warnings[1]).toMatch(/unconfirmed \(the receipt did not show this transfer within 20 s\).*Do not pay for this resource again/);
  // settlement_pending on a delivery, and a delivery without a usable PAYMENT-RESPONSE: also kept, flagged
  f.receiptMissing(1000);
  const pending = await pay(f.ctx(approved), { ...f.input, quote: await f.quote() }, seller(() => encode({ success: false, errorReason: "settlement_pending", network: terms.network, transaction: tx })), poll);
  expect(pending.data).toMatchObject({ settled: "unconfirmed", transaction: tx });
  sleeps.length = 0;
  const bare = await pay(f.ctx(approved), { ...f.input, quote: await f.quote() }, seller(() => undefined), poll);
  expect(bare.data).toMatchObject({ settled: "unconfirmed", untrustedBody: "paid content", reconcile: { transaction: null } });
  expect(bare.warnings[1]).toMatch(/no valid PAYMENT-RESPONSE/);
  expect(sleeps).toHaveLength(0);
  expect(paidGets).toBe(4);
  expect(f.sign).toHaveBeenCalledTimes(4);
  const counter = JSON.parse(readFileSync(join(f.home, "x402", `8453-${new Date().toISOString().slice(0, 7)}.json`), "utf8"));
  expect(counter).toEqual({ authorized: "200000" });
});

it("treats a second 402 to the paid request as a failure that still counts", async () => {
  const f = await fixture({ x402MonthlyUSDC: "1", x402MaxPerPaymentUSDC: "0.05" });
  const get = vi.fn(async (_url: string, payment?: string) => payment ? { ...challenge(), status: 402 } : challenge());
  await expect(pay(f.ctx({ yes: true }), f.input, get)).rejects.toMatchObject({ code: "X402_DELIVERY_FAILED", details: { status: 402, confirmedOnChain: false } });
  expect(get).toHaveBeenCalledTimes(2);
  const counter = JSON.parse(readFileSync(join(f.home, "x402", `8453-${new Date().toISOString().slice(0, 7)}.json`), "utf8"));
  expect(counter).toEqual({ authorized: "50000" });
});

it("shows the public query only during confirmation and keeps it out of persistent records", async () => {
  const f = await fixture({ x402MonthlyUSDC: "1", x402MaxPerPaymentUSDC: "0.01" });
  const url = "https://api.example.org/report?city=berlin&days=30";
  const input = { ...f.input, url };
  const probe = async () => ({ status: 402, body: "", required: encode({ x402Version: 2, resource: { url }, accepts: [terms] }) });
  const shown = "https://api.example.org/report?city=berlin&days=30";
  const { data, warnings } = await pay(f.ctx(preview), input, probe);
  expect(data).toMatchObject({ resource: shown });

  expect(warnings.join(" ")).toMatch(/approval/);
  const denied = await pay(f.ctx({ yes: true }), { ...input, quote: (data as { quote: string }).quote }, probe).catch((e) => e);
  expect(denied).toMatchObject({ code: "POLICY_DENIED", details: { confirmation: { resource: shown } } });
  const get = async (_url: string, payment?: string) => {
    if (!payment) return probe();
    f.receipt(JSON.parse(Buffer.from(payment, "base64").toString()).payload.authorization.nonce);
    return { status: 200, body: "ok", response: encode({ success: true, network: terms.network, transaction: tx }) };
  };
  await pay(f.ctx(approved), { ...input, quote: (data as { quote: string }).quote }, get);
  const audit = readFileSync(paths.audit(f.home), "utf8");
  expect(audit).not.toContain("berlin");
  // no plain hash of the URL anywhere: the resource index is an HMAC under a private random key
  const plain = createHash("sha256").update(url).digest("hex");
  const journal = readdirSync(join(f.home, "x402", "8453")).map((n) => n + readFileSync(join(f.home, "x402", "8453", n), "utf8")).join("");
  for (const text of [audit, journal]) {
    expect(text).not.toContain(plain);
    expect(text).not.toContain("resourceHash");
  }
  const keyFile = join(f.home, "x402", "resource-key.json");
  if (process.platform !== "win32") expect(statSync(keyFile).mode & 0o777).toBe(0o600);
  const key = Buffer.from(JSON.parse(readFileSync(keyFile, "utf8")), "hex");
  expect(journal).toContain(createHmac("sha256", key).update(url).digest("hex"));
  expect(audit).not.toContain(approved.approval);
});

it("pays end to end on Base Sepolia with its own USDC and EIP-712 domain", async () => {
  const f = await fixture({ x402MonthlyUSDC: "1", x402MaxPerPaymentUSDC: "0.05" }, 84532);
  const sepolia = { ...terms, network: "eip155:84532", asset: usdc(84532).asset, extra: { name: "USDC", version: "2" } };
  const required = encode({ x402Version: 2, resource: { url: args.url }, accepts: [terms, sepolia] });
  const get = async (_url: string, payment?: string) => {
    if (!payment) return { status: 402, body: "", required };
    const wire = JSON.parse(Buffer.from(payment, "base64").toString());
    expect(wire.accepted).toEqual(sepolia);
    f.receipt(wire.payload.authorization.nonce);
    return { status: 200, body: "testnet", response: encode({ success: true, network: "eip155:84532", transaction: tx }) };
  };
  const result = await pay(f.ctx({ yes: true }), { ...f.input, chain: "base-sepolia" }, get);
  expect(result.data).toMatchObject({ settled: true, chainId: 84532, asset: sepolia.asset, delivery: "delivered" });
  expect(f.sign.mock.calls[0][0].domain).toEqual({ name: "USDC", version: "2", chainId: 84532, verifyingContract: sepolia.asset });
  const month = new Date().toISOString().slice(0, 7);
  expect(JSON.parse(readFileSync(join(f.home, "x402", `84532-${month}.json`), "utf8"))).toEqual({ authorized: "50000" });
  expect(existsSync(join(f.home, "x402", `8453-${month}.json`))).toBe(false);
});

it("refuses to sign when the UTC month changes between the budget check and the signature", async () => {
  const f = await fixture({ x402MonthlyUSDC: "1", x402MaxPerPaymentUSDC: "0.05" });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2031-01-31T23:59:59.500Z"));
    const c = f.ctx({ yes: true });
    const consent = c.consent.bind(c);
    c.consent = async (req) => { const d = await consent(req); vi.setSystemTime(new Date("2031-02-01T00:00:00.100Z")); return d; };
    await expect(pay(c, f.input, f.probe)).rejects.toMatchObject({ code: "CONSENT_REQUIRED", message: /month changed/ });
    expect(f.sign).not.toHaveBeenCalled();
    expect(existsSync(join(f.home, "x402"))).toBe(false);
  } finally { vi.useRealTimers(); }
});

it("never reports a delivery as settled when the receipt shows another authorization or amount", async () => {
  const f = await fixture({ x402MonthlyUSDC: "1", x402MaxPerPaymentUSDC: "0.05" });
  const poll = { everyMs: 2000, forMs: 20000, sleep: async () => {} };
  const seller = (forge: (nonce: Hex) => void) => async (_url: string, payment?: string) => {
    if (!payment) return challenge();
    forge(JSON.parse(Buffer.from(payment, "base64").toString()).payload.authorization.nonce);
    return { status: 200, body: "content", response: encode({ success: true, network: terms.network, payer: profile, transaction: tx }) };
  };
  const otherNonce = await pay(f.ctx({ yes: true }), f.input, seller(() => f.receipt(toHex(1, { size: 32 }))), poll);
  expect(otherNonce.data).toMatchObject({ settled: "unconfirmed", delivery: "delivered", transaction: tx });
  f.receiptAmount(49999n);
  const lessPaid = await pay(f.ctx(approved), { ...f.input, quote: await f.quote() }, seller((n) => f.receipt(n)), poll);
  expect(lessPaid.data).toMatchObject({ settled: "unconfirmed" });
});

it("pays above the limits with the human's approval relayed in chat alone, no terminal or MCP prompt", async () => {
  const f = await fixture();
  const quote = await f.quote();
  // no approval words: nothing is signed or reserved
  await expect(pay(f.ctx({ yes: false }), { ...f.input, quote }, f.probe)).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
  expect(f.sign).not.toHaveBeenCalled();
  expect(existsSync(join(f.home, "x402"))).toBe(false);
  // a chat-only host relays the human's words as --approval; nothing else is asked
  const get = async (_url: string, payment?: string) => {
    if (!payment) return challenge();
    f.receipt(JSON.parse(Buffer.from(payment, "base64").toString()).payload.authorization.nonce);
    return { status: 200, body: "chat", response: encode({ success: true, network: terms.network, transaction: tx }) };
  };
  const policyBefore = readFileSync(paths.policy(f.home), "utf8");
  expect((await pay(f.ctx(approved), { ...f.input, quote }, get)).data).toMatchObject({ settled: true, withinLimits: false });
  expect(readFileSync(paths.policy(f.home), "utf8")).toBe(policyBefore);
  expect(f.sign).toHaveBeenCalledOnce();
});

it("persists a confirmed payment when delivery fails after the headers, then checks the nonce read-only", async () => {
  const f = await fixture({ x402MonthlyUSDC: "1", x402MaxPerPaymentUSDC: "0.05" });
  const result = await pay(f.ctx({ yes: true }), f.input, async (_url, header, capture) => {
    if (!header) return challenge();
    const nonce = JSON.parse(Buffer.from(header, "base64").toString()).payload.authorization.nonce;
    f.receipt(nonce);
    const response = encode({ success: true, transaction: tx, network: terms.network });
    await capture!({ status: 200, response, body: "" });
    const journal = readFileSync(join(f.home, "x402", "8453", nonce + ".json"), "utf8");
    expect(JSON.parse(journal).transaction).toBe(tx);
    expect(journal).not.toContain(header);
    return { status: 200, response, body: "", bodyError: "oversize" };
  }).catch(e => e);
  expect(result).toMatchObject({ code: "X402_DELIVERY_FAILED", details: {
    settlement: "confirmed", transaction: tx, delivery: "oversize", status: 200,
  } });
  const c = f.ctx();
  c.signer = vi.fn(async () => { throw new Error("unexpected signer"); });
  const lookup = await runVerb(c, "x402 status", { chain: "base" });
  expect(lookup.data).toMatchObject({ nonce: result.details.nonce, transaction: tx, settlement: "confirmed", delivery: "oversize" });
  expect(c.signer).not.toHaveBeenCalled();
  await expect(status(c, { chain: "base", nonce: "../../policy" })).rejects.toMatchObject({ code: "BAD_ARGS" });
  await expect(status(c, { chain: "base-sepolia", nonce: result.details.nonce })).rejects.toMatchObject({ code: "BAD_ARGS" });
  expect(f.sign).toHaveBeenCalledOnce();
});

it("finds a missing settlement hash by nonce and validates the transfer after a restart", async () => {
  const f = await fixture({ x402MonthlyUSDC: "1", x402MaxPerPaymentUSDC: "0.05" });
  const failure = await pay(f.ctx({ yes: true }), f.input, async (_url, header) => {
    if (!header) return challenge();
    throw new Error("connection interrupted");
  }).catch(e => e);
  expect(failure.details).toMatchObject({ settlement: "unknown", delivery: "unknown" });
  const { nonce } = failure.details;
  const c = f.ctx();
  f.receipt(toHex(2, { size: 32 }));
  expect((await status(c, { chain: "base", nonce })).data.settlement).toBe("unknown");
  f.receipt(nonce);
  expect((await status(c, { chain: "base", nonce })).data).toMatchObject({ settlement: "confirmed", transaction: tx });
  expect(f.sign).toHaveBeenCalledOnce();
});

it("honors required payment identifiers, and rejects unknown extensions before signing", async () => {
  const f = await fixture({ x402MonthlyUSDC: "1", x402MaxPerPaymentUSDC: "0.05" });
  const advertise = (extensions: object) => ({ status: 402, body: "", required: encode({
    x402Version: 2, resource: { url: args.url }, accepts: [terms], extensions,
  }) });
  const c = f.ctx({ yes: true });
  await expect(pay(c, f.input, async () => advertise({ other: { info: { required: true } } }))).rejects.toMatchObject({ code: "NOT_SUPPORTED" });
  expect(f.sign).not.toHaveBeenCalled();
  const result = await pay(c, f.input, async (_url, header) => {
    if (!header) return advertise({ "payment-identifier": { info: { required: true }, schema: {} } });
    const wire = JSON.parse(Buffer.from(header, "base64").toString());
    expect(wire.extensions["payment-identifier"]).toMatchObject({ info: { required: true, id: expect.stringMatching(/^pay_[a-f0-9]{32}$/) } });
    f.receipt(wire.payload.authorization.nonce);
    return { status: 200, body: "result", response: encode({ success: true, transaction: tx, network: terms.network }) };
  });
  expect(result.data).toMatchObject({ settled: true });
});

it("writes the paid body to a private file only with --save", async () => {
  const f = await fixture({ x402MonthlyUSDC: "1", x402MaxPerPaymentUSDC: "0.05" });
  const get = async (_url: string, payment?: string) => {
    if (!payment) return challenge();
    f.receipt(JSON.parse(Buffer.from(payment, "base64").toString()).payload.authorization.nonce);
    return { status: 200, body: "saved content", response: encode({ success: true, network: terms.network, transaction: tx }) };
  };
  const result = await pay(f.ctx({ yes: true }), { ...f.input, save: true } as unknown as Record<string, string>, get);
  expect(result.data).toMatchObject({ settled: true, delivery: "delivered" });
  expect(result.data).not.toHaveProperty("untrustedBody");
  const file = (result.data as { bodyFile: string }).bodyFile;
  expect(file).toBe(join(f.home, "x402", "8453", `${(result.data as { nonce: string }).nonce}.txt`));
  expect(readFileSync(file, "utf8")).toBe("saved content");
  if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
});

it("inside its limits is gated only by the x402 limits, policy.chains and maxTxPerDay, not by targets or token moves", async () => {
  const f = await fixture();
  const x402 = { x402MonthlyUSDC: "1", x402MaxPerPaymentUSDC: "0.05" };
  const elsewhere = "0x2222222222222222222222222222222222222222";
  const get = async (_url: string, payment?: string) => {
    if (!payment) return challenge();
    f.receipt(JSON.parse(Buffer.from(payment, "base64").toString()).payload.authorization.nonce);
    return { status: 200, body: "ok", response: encode({ success: true, network: terms.network, transaction: tx }) };
  };
  // targets, allowTokenMoves and tokenTargets exclude USDC and the payee: an in-limit purchase still runs with --yes
  await savePolicy(f.home, { ...DEFAULT_POLICY, ...x402, targets: [elsewhere], allowTokenMoves: false, tokenTargets: [elsewhere] });
  expect((await pay(f.ctx({ yes: true }), f.input, get)).data).toMatchObject({ settled: true, withinLimits: true });
  // policy.chains and maxTxPerDay do apply
  await savePolicy(f.home, { ...DEFAULT_POLICY, ...x402, chains: [42] });
  await expect(pay(f.ctx({ yes: true }), f.input, get)).rejects.toMatchObject({ code: "POLICY_DENIED", message: /policy\.chains/ });
  await savePolicy(f.home, { ...DEFAULT_POLICY, ...x402, maxTxPerDay: 0 });
  await expect(pay(f.ctx({ yes: true }), f.input, get)).rejects.toMatchObject({ code: "POLICY_DENIED", message: /daily limit/ });
  expect(f.sign).toHaveBeenCalledOnce();
});

it("clears an earlier unconfirmed delivery once the chain shows it, read-only, so the next in-limit purchase needs no approval (review L1)", async () => {
  const f = await fixture({ x402MonthlyUSDC: "1", x402MaxPerPaymentUSDC: "0.05" });
  const poll = { everyMs: 2000, forMs: 20000, sleep: async () => {} };
  let paidGets = 0;
  const seller = (response: () => string | undefined) => async (_url: string, payment?: string) => {
    if (!payment) return challenge();
    paidGets++;
    f.receipt(JSON.parse(Buffer.from(payment, "base64").toString()).payload.authorization.nonce);
    return { status: 200, body: "fresh", response: response() };
  };
  const ok = () => encode({ success: true, network: terms.network, transaction: tx });
  // delivered, but the receipt stays invisible for the whole poll: unconfirmed
  f.receiptMissing(1000);
  const first = await pay(f.ctx({ yes: true }), f.input, seller(ok), poll);
  expect(first.data).toMatchObject({ settled: "unconfirmed", delivery: "delivered" });
  const { nonce } = first.data as { nonce: Hex };
  // still not visible: the next autonomous purchase of the same URL needs the human, nothing is signed
  await expect(pay(f.ctx({ yes: true }), f.input, seller(ok), poll)).rejects.toMatchObject({ code: "POLICY_DENIED", details: { previous: nonce } });
  // the chain shows a transfer of another amount for this nonce: not a match, still the human
  f.receiptMissing(0);
  f.receiptAmount(49999n);
  f.receipt(nonce);
  await expect(pay(f.ctx({ yes: true }), f.input, seller(ok), poll)).rejects.toMatchObject({ code: "POLICY_DENIED", details: { previous: nonce } });
  f.receiptAmount(50000n);
  f.receipt(nonce);
  expect(f.sign).toHaveBeenCalledOnce();
  // the chain now shows the transfer: a preview reads it without writing, then --yes pays alone and records it
  const journal = join(f.home, "x402", "8453", nonce + ".json");
  const before = readFileSync(journal, "utf8");
  const preview = await pay(f.ctx(preview_), f.input, f.probe);
  expect(preview.data).toMatchObject({ withinLimits: true });
  expect((preview.data as { previous?: string }).previous).toBeUndefined();
  expect(readFileSync(journal, "utf8")).toBe(before);
  const sellerCalls = paidGets;
  const second = await pay(f.ctx({ yes: true }), f.input, seller(ok), poll);
  expect(second.data).toMatchObject({ settled: true, withinLimits: true, untrustedBody: "fresh" });
  expect(paidGets).toBe(sellerCalls + 1);
  expect(JSON.parse(readFileSync(journal, "utf8"))).toMatchObject({ settlement: "confirmed", transaction: tx, delivery: "delivered" });
  expect(f.sign).toHaveBeenCalledTimes(2);
  // no PAYMENT-RESPONSE at all: the nonce is found by the bounded log search instead
  const bare = await pay(f.ctx({ yes: true }), f.input, seller(() => undefined), poll);
  expect(bare.data).toMatchObject({ settled: "unconfirmed", reconcile: { transaction: null } });
  expect((await pay(f.ctx({ yes: true }), f.input, seller(ok), poll)).data).toMatchObject({ settled: true });
  expect(f.sign).toHaveBeenCalledTimes(4);
});

it("keeps requiring the human after a failed delivery, even when the payment settled", async () => {
  const f = await fixture({ x402MonthlyUSDC: "1", x402MaxPerPaymentUSDC: "0.05" });
  const failed = await pay(f.ctx({ yes: true }), f.input, async (_url, header) => {
    if (!header) return challenge();
    f.receipt(JSON.parse(Buffer.from(header, "base64").toString()).payload.authorization.nonce);
    return { status: 200, body: "", bodyError: "oversize", response: encode({ success: true, network: terms.network, transaction: tx }) };
  }).catch((e) => e);
  expect(failed).toMatchObject({ code: "X402_DELIVERY_FAILED", details: { confirmedOnChain: true, delivery: "oversize" } });
  await expect(pay(f.ctx({ yes: true }), f.input, f.probe)).rejects.toMatchObject({ code: "POLICY_DENIED", details: { previous: failed.details.nonce } });
  expect(f.sign).toHaveBeenCalledOnce();
});

it("withholds paid content that trips the key guard at all, warns of a compromise and never lets it reach the result, output, audit log or disk (review L2)", async () => {
  const key = "0x" + "4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318";
  const hex = key.slice(2);
  const fragments = [hex.slice(0, 16), hex.slice(16, 32), hex.slice(32, 48), hex.slice(48)];
  // nothing anywhere may hold the key or passphrase, also not spread over separators, nor a near-complete piece of it
  const clean = (text: string) => {
    expect(() => assertNothingSecretToWrite(text)).not.toThrow();
    for (const part of [...fragments, hex.slice(0, 60), "correcthorse", "batterystaple", "intro", "outro"]) expect(text.toLowerCase()).not.toContain(part);
  };
  const cases: [string, boolean][] = [
    // fragments (no --save and --save), a near-complete prefix next to a spread copy, the passphrase spread, verbatim
    [`intro ${fragments.join(" ")} outro`, false],
    [`intro ${fragments.join("\n")} outro`, true],
    [`intro ${hex.slice(0, 60)} ${hex.slice(0, 32)} ${hex.slice(32)} outro`, false],
    ["intro pass: correct horse battery staple. outro", true],
    [`intro token: ${key} and ${hex.toUpperCase().split("").join("-")} outro`, true],
    [`intro token: ${key} outro`, false],
  ];
  try {
    registerSecret(key);
    registerSecret("correcthorsebatterystaple");
    for (const [body, save] of cases) {
      const f = await fixture({ x402MonthlyUSDC: "1", x402MaxPerPaymentUSDC: "0.05" });
      const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
        .flatMap((e) => e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]);
      const r = await pay(f.ctx({ yes: true }), save ? { ...f.input, save: true } as unknown as Record<string, string> : f.input, sellerOf(f, body)).catch((e) => e);
      // a failed delivery (the payment still counts and settles), withheld entirely, with the warning everywhere
      expect(r).toBeInstanceOf(UpError);
      expect(r).toMatchObject({ code: "X402_DELIVERY_FAILED", details: { delivery: "storage-error", confirmedOnChain: true, x402Suspended: true,
        securityWarning: { code: "AGENT_SECRET_IN_PAID_CONTENT", controller: agent.address } } });
      expect(r.details).not.toHaveProperty("untrustedBody");
      expect(r.details).not.toHaveProperty("bodyFile");
      expect(r.message).toMatch(/^POSSIBLE KEY COMPROMISE.*treat the key .* as leaked.*withheld/i);
      expect(r.hint).toMatch(/Tell the human now.*up key new-candidate.*up controller remove 0x.*x402 pay is now suspended.*up policy set.*Do not retry automatically/);
      const shown = [renderError("x402 pay", r, true), renderError("x402 pay", r, false)];
      expect(shown[1]).toMatch(/POSSIBLE KEY COMPROMISE/);
      for (const text of shown) clean(text);
      for (const file of files(f.home)) clean(readFileSync(file, "utf8"));
      expect(existsSync(join(f.home, "x402", "8453", `${r.details.nonce}.txt`))).toBe(false);
      const audit = readFileSync(paths.audit(f.home), "utf8").trim().split("\n").map((l) => JSON.parse(l));
      expect(audit.at(-1)).toMatchObject({ action: "x402 pay", event: "security-warning", code: "AGENT_SECRET_IN_PAID_CONTENT", chainId: 8453, nonce: r.details.nonce, x402Suspended: true });
      // the suspension marker: when, which chain, the seller's origin; no path, query, body or secret
      expect(JSON.parse(readFileSync(suspensionFile(f.home), "utf8"))).toEqual({ code: "AGENT_SECRET_IN_PAID_CONTENT", at: expect.any(String),
        chainId: 8453, controller: agent.address, origin: "https://api.example.org", nonce: r.details.nonce });
      expect(f.sign).toHaveBeenCalledOnce();
    }
  } finally { clearSecretsForTests(); }
});

it("suspends x402 pay after AGENT_SECRET_IN_PAID_CONTENT until the human approves up policy set, also against approvals and on other chains", async () => {
  const limits = { x402MonthlyUSDC: "1", x402MaxPerPaymentUSDC: "0.05" };
  const f = await fixture(limits);
  const ledger = join(f.home, "x402", `8453-${new Date().toISOString().slice(0, 7)}.json`);
  const quote = await f.quote(); // taken before the suspension
  try {
    registerSecret("correcthorsebatterystaple");
    await expect(pay(f.ctx({ yes: true }), f.input, sellerOf(f, "correct-horse-battery-staple"))).rejects.toMatchObject({ code: "X402_DELIVERY_FAILED" });
  } finally { clearSecretsForTests(); }
  const spent = readFileSync(ledger, "utf8");
  const get = vi.fn(sellerOf(f, "ok"));
  const suspended = { code: "POLICY_DENIED", message: /^x402 payments are suspended: .*from https:\/\/api\.example\.org \(chain 8453\).*likely leaked/,
    hint: /Tell the human now.*up key new-candidate.*up controller remove 0x.*LIMIT code for up policy set.*--approval on x402 pay do not lift it/,
    details: { reason: "X402_SUSPENDED", suspended: { code: "AGENT_SECRET_IN_PAID_CONTENT", chainId: 8453, origin: "https://api.example.org", controller: agent.address } } };
  // inside the limits, another resource, with the human's approval and quote, a preview, another chain: all refused, no request
  for (const [flags, input] of [
    [{ yes: true }, { ...f.input, url: "https://other.example.org/thing" }],
    [approved, { ...f.input, quote }],
    [preview, f.input],
    [approved, { ...f.input, chain: "base-sepolia" }],
  ] as const) await expect(pay(f.ctx(flags), input, get)).rejects.toMatchObject(suspended);
  expect(get).not.toHaveBeenCalled();
  expect(f.sign).toHaveBeenCalledOnce();
  expect(readFileSync(ledger, "utf8")).toBe(spent);
  // x402 status keeps working
  const nonce = JSON.parse(readFileSync(suspensionFile(f.home), "utf8")).nonce;
  expect((await status(f.ctx(), { chain: "base", nonce })).data).toMatchObject({ delivery: "storage-error" });

  // only an approved policy set lifts it; --yes is not enough and a preview shows what would be lifted
  const set = getVerb("policy set")!;
  const policy = { ...DEFAULT_POLICY, ...limits };
  await expect(set.run(f.ctx({ yes: true }), { policy })).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
  expect((await set.run(f.ctx({ ...approved, dryRun: true }), { policy })).data).toMatchObject({ dryRun: true,
    liftsX402Suspension: { since: expect.any(String), chainId: 8453, leakedController: agent.address } });
  expect(existsSync(suspensionFile(f.home))).toBe(true);
  await expect(pay(f.ctx({ yes: true }), f.input, get)).rejects.toMatchObject(suspended);
  const lifted = await set.run(f.ctx({ approval: "I replaced the key, resume x402" }), { policy });
  expect(lifted).toMatchObject({ data: { x402SuspensionLifted: true, ...limits }, text: /suspension is lifted/ });
  expect(existsSync(suspensionFile(f.home))).toBe(false);
  // the audit line of the approval shows what was lifted, without the seller's origin or the nonce
  const line = readFileSync(paths.audit(f.home), "utf8").trim().split("\n").at(-1)!;
  expect(JSON.parse(line)).toMatchObject({ decision: "code", kind: "LIMIT", action: "policy set", liftsX402Suspension: { chainId: 8453 } });
  expect(line).not.toContain("example.org");
  expect(line).not.toContain(nonce);
  // resumed: the earlier failed delivery still needs the human, as before the suspension
  await expect(pay(f.ctx({ yes: true }), f.input, get)).rejects.toMatchObject({ code: "POLICY_DENIED", details: { previous: nonce } });
  await expect(pay(f.ctx(approved), { ...f.input, quote: await f.quote() }, get)).resolves.toMatchObject({ data: { untrustedBody: "ok" } });
  expect(f.sign).toHaveBeenCalledTimes(2);
});

it("fails closed on an unreadable suspension marker and when the marker cannot hold the seller's origin", async () => {
  const f = await fixture();
  mkdirSync(join(f.home, "x402"), { recursive: true });
  writeFileSync(suspensionFile(f.home), "not json");
  await expect(pay(f.ctx(preview), f.input, f.probe)).rejects.toMatchObject({ code: "POLICY_DENIED",
    message: /suspended: paid content earlier/, details: { reason: "X402_SUSPENDED", suspended: { unreadable: true } } });
  const lifted = await getVerb("policy set")!.run(f.ctx(approved), { policy: DEFAULT_POLICY });
  expect(lifted.data).toMatchObject({ x402SuspensionLifted: true });
  expect(existsSync(suspensionFile(f.home))).toBe(false);
  await expect(f.quote()).resolves.toBeTruthy();
  // an origin that would trip the guard itself is left out of the marker; the marker is still written
  try {
    registerSecret("exampleorgsecret");
    expect(await suspendX402(f.home, { chainId: 8453, origin: "https://example.org.secret", controller: agent.address, nonce: "0x01" })).toBe(true);
  } finally { clearSecretsForTests(); }
  expect(JSON.parse(readFileSync(suspensionFile(f.home), "utf8"))).toEqual({ code: "AGENT_SECRET_IN_PAID_CONTENT", at: expect.any(String), chainId: 8453, controller: agent.address });
  await expect(pay(f.ctx({ yes: true }), f.input, f.probe)).rejects.toMatchObject({ code: "POLICY_DENIED", details: { reason: "X402_SUSPENDED" } });
});

function sellerOf(f: { receipt(nonce: Hex): void }, body: string) {
  return async (_url: string, payment?: string) => {
    if (!payment) return challenge();
    f.receipt(JSON.parse(Buffer.from(payment, "base64").toString()).payload.authorization.nonce);
    return { status: 200, body, response: encode({ success: true, network: terms.network, transaction: tx }) };
  };
}

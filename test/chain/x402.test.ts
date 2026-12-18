// Canonical deployed UP + KM in the local EVM. Only the Base chain identity, USDC, HTTPS
// seller and receipt are fixtures. No public RPCs, facilitator, real USDC or persistent key.
import { beforeAll, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashTypedData, keccak256, pad, parseEther, stringToHex, toHex, type Address, type Hex } from "viem";
import { getHarness, type Harness } from "./harness.ts";
import { testContext, testSigner } from "../support/context.ts";
import { deployProfileFor, runVerb } from "../support/mock-relayer.ts";
import { DEFAULT_POLICY, savePolicy } from "../../src/core/policy.ts";
import { paths } from "../../src/core/home.ts";
import type { VerbContext } from "../../src/core/types.ts";
import { pay } from "../../src/x402/run.ts";
import { usdc } from "../../src/x402/protocol.ts";
import { isValidSignature1271 } from "../../src/lsp/verbs-sign.ts";
import "../../src/x402/verbs.ts";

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
const topic = (sig: string) => keccak256(stringToHex(sig));
const addressTopic = (a: Address) => pad(a.toLowerCase() as Hex);

beforeAll(async () => {
  h = await getHarness();
  await h.fund(agent.address, parseEther("10"));
  const c = testContext(h.newHome(), agent, approved);
  profile = (await deployProfileFor(c, agent, h.chainId)).profile;
  unsigned = (await deployProfileFor(c, agent, h.chainId, { permissions: 16n })).profile;
});

async function fixture() {
  const home = h.newHome();
  await savePolicy(home, { ...DEFAULT_POLICY, allowAdmin: true, allowTokenMoves: true, x402MonthlyUSDC: "0.10" });
  let logs: unknown[] = [];
  let balance = 50000n;
  const sign = vi.fn(agent.signTypedData);
  const ctx = (flags = {}) => {
    const c = testContext(home, { ...agent, signTypedData: sign }, flags);
    const request = async (id: number, method: string, params: any[] = []) => {
      expect(id).toBe(8453);
      if (method === "eth_chainId") return "0x2105";
      if (method === "eth_getTransactionReceipt") return { status: "0x1", transactionHash: tx, logs };
      if (method === "eth_call" && params[0].to === asset) return toHex(balance, { size: 32 });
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
  return { ctx, input, quote, home, sign, probe, setBalance: (v: bigint) => { balance = v; }, receipt(nonce: Hex) {
    logs = [
      { address: asset, topics: [topic("AuthorizationUsed(address,bytes32)"), addressTopic(profile), nonce], data: "0x" },
      { address: asset, topics: [topic("Transfer(address,address,uint256)"), addressTopic(profile), addressTopic(to)], data: toHex(50000, { size: 32 }) },
    ];
  } };
}

it("registers the command, requires an explicit supported chain and previews without signing or counting", async () => {
  const f = await fixture();
  for (const chain of ["lukso", ""]) await expect(runVerb(f.ctx(preview), "x402 pay", { ...args, chain })).rejects.toThrow();
  const quote = await f.quote();
  expect(f.sign).not.toHaveBeenCalled();
  expect(existsSync(join(f.home, "x402"))).toBe(false);
  await expect(pay(f.ctx({ yes: true }), { ...f.input, quote }, f.probe)).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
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
  expect(result.data).toMatchObject({ settled: true, transaction: tx, untrustedBody: "result" });
  const audit = readFileSync(paths.audit(f.home), "utf8");
  expect(audit).toContain(hash);
  for (const secret of [wire.payload.signature, payments[0]]) expect(audit + JSON.stringify(result)).not.toContain(secret);
  await expect(pay(c, { ...f.input, quote }, get)).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
  expect(f.sign).toHaveBeenCalledOnce();
});

it("never resends on timeout, keeps the reservation and rejects an unrelated receipt and a third charge", async () => {
  const f = await fixture();
  let paid = 0;
  const c = f.ctx(approved);
  const get = async (_url: string, payment?: string) => {
    if (!payment) return challenge();
    if (++paid === 1) throw new Error(payment);
    f.receipt(toHex(1, { size: 32 }));
    return { status: 200, body: "", response: encode({ success: true, transaction: tx, network: terms.network }) };
  };
  for (let i = 0; i < 2; i++) {
    await expect(pay(c, { ...f.input, quote: await f.quote() }, get)).rejects.toMatchObject({ code: "TX_FAILED", details: { profile } });
    expect(paid).toBe(i + 1);
  }
  await expect(pay(c, { ...f.input, quote: await f.quote() }, get)).rejects.toMatchObject({ code: "POLICY_DENIED" });
  expect(f.sign).toHaveBeenCalledTimes(2);
});

it("fails closed with an unset cap or corrupt counter", async () => {
  const f = await fixture();
  const quote = await f.quote();
  await savePolicy(f.home, DEFAULT_POLICY);
  await expect(pay(f.ctx(approved), { ...f.input, quote }, f.probe)).rejects.toMatchObject({ code: "POLICY_DENIED" });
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
  expect(outcome).toMatchObject({ code: "TX_FAILED", details: { transaction: tx, status: 503, confirmedOnChain: false } });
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

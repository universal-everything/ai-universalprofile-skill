// 2.0.0 session D1 rewrote the sentences a human reads (approval.ts say, the verbs' describe). The binding did not
// change: the digest of a fixed action is byte-identical to the one sessions A+B+C computed. The values below were
// computed with digestOf at commit 8b237bf (origin/next/2.0.0 before D1) from exactly these requests.
import { describe, expect, it } from "vitest";
import { digestOf } from "../../../src/core/approval.ts";
import type { ConsentRequest } from "../../../src/core/types.ts";

const P = "0x00000000000000000000000000000000000000A1";
const K = "0x00000000000000000000000000000000000000c3";
const TO = "0x00000000000000000000000000000000000000B2";
const PIN_REQUESTS = {
  send: { verb: "exec send", risk: "write", chainId: 42, profile: P, signer: K, summary: { path: "km", totalValueFormatted: "5.0 LYX" }, value: 5n * 10n ** 18n, target: TO, selector: "0x", calls: [{ to: TO, value: 5n * 10n ** 18n, data: "0x", operation: 0 }] },
  relayedToken: { verb: "token transfer", risk: "write", chainId: 8453, profile: P, signer: K, summary: { description: "transfer 25 USDC" }, relayValidity: 660n, calls: [{ to: K, value: 0n, data: "0xa9059cbb00000000000000000000000000000000000000000000000000000000000000b20000000000000000000000000000000000000000000000000000000001312d00", operation: 0 }], verbArgs: { asset: K, to: TO, amount: "25" } },
  userop: { verb: "exec userop", risk: "write", chainId: 42, profile: P, signer: K, summary: {}, feeCeiling: 10n ** 16n, calls: [{ to: TO, value: 1n, data: "0x", operation: 0 }] },
  payload: { verb: "controller add", risk: "admin", chainId: 42, profile: P, signer: K, summary: { action: "add controller" }, body: { payload: "0x7f23690c" + "00".repeat(64) }, needsHuman: "this removes the LAST controller that can change permissions or ownership: nobody could change controllers again, nobody could ever add, edit or recover controllers" },
  config: { verb: "config set", risk: "config", summary: { key: "default-profile", value: P }, verbArgs: { key: "default-profile", value: P } },
  limit: { verb: "policy set", risk: "admin", kind: "LIMIT", summary: { newPolicy: {} }, body: { resultingPolicySha256: "ab".repeat(32), currentPolicySha256: null, liftsX402Suspension: false }, describe: "loosen my limits" },
  level: { verb: "policy preset", risk: "admin", kind: "LEVEL", summary: {}, body: { level: "budget", resultingPolicySha256: "cd".repeat(32), currentPolicySha256: "ef".repeat(32) } },
  exportBackup: { verb: "backup export", risk: "secret", summary: {}, body: { mode: "encrypted", legacy: false, dest: "backups folder (default name)", profiles: [P.toLowerCase()], keys: [K.toLowerCase()], chains: [42] }, passwordSource: "generated", handling: { channel: "direct" } },
  x402: { verb: "x402 pay", risk: "write", chainId: 8453, profile: P, signer: K, summary: { usdc: "0.5" }, body: { quote: "1797634000.abc" }, outside: "the price 0.5 USDC exceeds the per-payment limit x402MaxPerPaymentUSDC (0.1 USDC)" },
  sign: { verb: "sign typed-data", risk: "admin", chainId: 42, profile: P, signer: K, summary: { scheme: "EIP-712 typed data" }, value: 0n, target: TO, body: { as: "profile", scheme: "EIP-712 typed data", hash: "0x" + "11".repeat(32) }, needsHuman: "\"Permit\" typed data (USD Coin) can authorise actions off-chain: every EIP-712 signature needs the human's code" },
  summaryOnly: { verb: "relayer remove", risk: "config", summary: { effect: "stop using relayer x (r.example) on chain(s) 42", gas: "1" } },
} as const;

/** digestOf at 8b237bf. */
const PINNED: Record<keyof typeof PIN_REQUESTS, string> = {
  send: "ea9bf83d022e48070905f660e71202e2e1355ee5590291460a231f45c1f84d2c",
  relayedToken: "82b473a710b3ca88fd09d90f491f89ab6b4b9794f1ba4f6d68b0901cbcc39dcf",
  userop: "8852d72fcee7c54a3dcb193369e832d5277fe31b00739f4bdcb4eca2aa5cb4b8",
  payload: "2a5c6373eb2e40cada5b4b5b615adb6e4a2df6135f05759ed242e79797ebaf78",
  config: "58e24a9fcc45bd7f07f1bd38e1a31b31b37719a1822a58a224934b8fea2f4fc1",
  limit: "7dd14ca8d7131fd24bd94d81b93fa2560a086b7802c4860ffc009ceefda8bc28",
  level: "2c63bc6bc95386fa6c3888eeffd179a88f07e5ba31897a2b76305db0dfb55775",
  exportBackup: "cf5937e34415f8a93c7e42d5212661df7e437ce032250c1aafd738897b65fdca",
  x402: "5144cd8d5aa8ee8d7e54bf5c27421aeeea0e084e365a77ddf0f96a2fcefb433a",
  sign: "58793cb582a9262f07eb28603b29363f8f36c0216ed90853ca7fcd3ba92f42ab",
  summaryOnly: "f337e5b40d97ce7295a3fd1bf176806957b35b1aec48f5ae1fa41da2f6a5121a",
};

describe("the approval digest is unchanged by session D1 (pinned at 8b237bf)", () => {
  for (const name of Object.keys(PIN_REQUESTS) as (keyof typeof PIN_REQUESTS)[]) {
    it(`${name}: byte-identical digest`, () => {
      expect(digestOf(PIN_REQUESTS[name] as unknown as ConsentRequest)).toBe(PINNED[name]);
    });
  }

  it("what D1 added to a request is display only: an explanation or another sentence never changes the digest", async () => {
    const { explainAction } = await import("../../../src/explain/explain.ts");
    const base = PIN_REQUESTS.send as unknown as ConsentRequest;
    const explain = explainAction({ verb: "exec send", lookup: { chainId: 42, chainName: "LUKSO", nativeSymbol: "LYX", names: {}, tokens: {} }, calls: [{ to: TO, value: 1n, data: "0x", operation: 0 }] });
    expect(digestOf({ ...base, explain })).toBe(PINNED.send);
    expect(digestOf({ ...base, describe: "send 5 LYX to Bob" })).toBe(PINNED.send);
    expect(digestOf({ ...(PIN_REQUESTS.limit as unknown as ConsentRequest), describe: "lower my limits: at most 10 actions a day (was 50)" })).toBe(PINNED.limit);
    // what IS bound still changes it
    expect(digestOf({ ...base, calls: [{ to: TO, value: 5n * 10n ** 18n + 1n, data: "0x", operation: 0 }] })).not.toBe(PINNED.send);
    expect(digestOf({ ...base, chainId: 4201 })).not.toBe(PINNED.send);
  });
});

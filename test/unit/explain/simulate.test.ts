// Simulation with real state changes (src/explain/simulate.ts): what is simulated for each execution path, the
// eth_simulateV1 request, and the fallback order (eth_simulateV1 → eth_call → nothing). The node is a recorded
// fixture: the answers have the shape the LUKSO testnet RPC gave on 2026-12-19.
import { beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeFunctionData, getAddress } from "viem";
import type { ConsentRequest, VerbContext } from "../../../src/core/types.ts";
import { CAVEATS, NO_PREVIEW, runSimulation, simulationPlan } from "../../../src/explain/simulate.ts";
import { encodeUpExecute } from "../../../src/exec/common.ts";
import { KM_ABI } from "../../../src/lsp/abis.ts";

const PROFILE = getAddress("0x7f88f355fbdaf681c7b8341dffd02375ab5a0ed2");
const KM = getAddress("0x5756a334c87a27a08757a9dc725601d5f0b2eb89");
const KEY = getAddress("0x00000000000000000000000000000000000000a9");
const TO = getAddress("0x1000000000000000000000000000000000000022");
const CALL = { to: TO, value: 10n ** 18n, data: "0x" as const, operation: 0 };
const payload = encodeUpExecute(CALL as any);
const base = (over: Partial<ConsentRequest> = {}): ConsentRequest => ({ verb: "exec send", risk: "write", chainId: 4201, profile: PROFILE, signer: KEY, summary: {}, calls: [CALL], ...over });

describe("what is simulated, per execution path", () => {
  it("km and lsp0 (direct): the transport's own entry call from the agent's key, exactly", () => {
    const km = simulationPlan(base({ summary: { path: "km", signer: KEY, keyManager: KM, entry: { to: KM, calldata: "0x09c5eabe1234", value: "0" } } }))!;
    expect(km).toEqual({ exact: true, calls: [{ from: KEY, to: KM, data: "0x09c5eabe1234", value: 0n }] });
    const lsp0 = simulationPlan(base({ summary: { path: "lsp0", signer: KEY, entry: { to: PROFILE, calldata: payload, value: "7" } } }))!;
    expect(lsp0).toEqual({ exact: true, calls: [{ from: KEY, to: PROFILE, data: payload, value: 7n }] });
  });
  it("relay: its entry needs a signature that does not exist yet → the equivalent KeyManager.execute from the key, and it says so", () => {
    const p = simulationPlan(base({ relayValidity: 660n, summary: { path: "relay", signer: KEY, keyManager: KM } }))!;
    expect(p.exact).toBe(false);
    expect(p.note).toBe("A relayed call carries a signature that does not exist before you approve, so I simulated the same action sent directly by my key through the Key Manager.");
    expect(p.calls).toHaveLength(1);
    expect(p.calls[0]).toMatchObject({ from: KEY, to: KM, value: 0n });
    expect(decodeFunctionData({ abi: KM_ABI, data: p.calls[0].data })).toMatchObject({ functionName: "execute", args: [payload] });
  });
  it("a gasless operation (4337): the same, with its own note; without a known Key Manager the payload goes to the profile (LSP20)", () => {
    const withKm = simulationPlan(base({ verb: "exec userop", feeCeiling: 1n, summary: { path: "userop", signer: KEY, keyManager: KM } }))!;
    expect(withKm.note).toMatch(/^A gasless operation carries a signature that does not exist before you approve/);
    expect(withKm.calls[0].to).toBe(KM);
    const without = simulationPlan(base({ verb: "exec userop", summary: { path: "userop" } }))!;
    expect(without).toMatchObject({ exact: false, calls: [{ from: KEY, to: PROFILE, data: payload, value: 0n }] });
    expect(without.note).toMatch(/sent directly by my key to the profile\.$/);
  });
  it("a raw profile payload (setData, ownership) and a plain transaction from the key", () => {
    const raw = simulationPlan(base({ calls: undefined, body: { payload: "0x7f23690c00" }, summary: { path: "relay", keyManager: KM } }))!;
    expect(decodeFunctionData({ abi: KM_ABI, data: raw.calls[0].data }).args).toEqual(["0x7f23690c00"]);
    const plain = simulationPlan(base({ profile: undefined, calls: [{ to: TO, value: 5n, data: "0x1234" }, { to: KM, value: 0n, data: "0xabcd" }] }))!;
    expect(plain).toEqual({ exact: true, calls: [{ from: KEY, to: TO, data: "0x1234", value: 5n }, { from: KEY, to: KM, data: "0xabcd", value: 0n }] });
  });
  it("nothing to simulate without a network or a key", () => {
    expect(simulationPlan(base({ chainId: undefined }))).toBeUndefined();
    expect(simulationPlan(base({ signer: undefined }))).toBeUndefined();
    expect(simulationPlan({ verb: "config set", risk: "config", summary: {} })).toBeUndefined();
  });
});

describe("running it: eth_simulateV1, then eth_call, then nothing", () => {
  let home: string;
  let asked: { method: string; params: any[] }[];
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "up-sim-"));
    asked = [];
  });
  const ctx = (answer: (method: string, params: any[]) => unknown): VerbContext =>
    ({ home, rpc: { ask: async (_c: number, method: string, params: any[]) => { asked.push({ method, params }); return answer(method, params); } } }) as unknown as VerbContext;
  const plan = { exact: true, calls: [{ from: KEY, to: KM, data: "0x09c5eabe" as const, value: 3n }] };
  const LOG = { address: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"], data: "0x05", blockNumber: "0x8c5b97", logIndex: "0x0" };

  it("asks eth_simulateV1 with traceTransfers, on the latest block; returns the logs and the caveats", async () => {
    const r = await runSimulation(ctx(() => [{ number: "0x8c5b97", calls: [{ status: "0x1", returnData: "0x", gasUsed: "0xa178", logs: [LOG] }] }]), 4201, plan);
    expect(asked).toEqual([{ method: "eth_simulateV1", params: [{ blockStateCalls: [{ calls: [{ from: KEY, to: KM, data: "0x09c5eabe", value: "0x3" }] }], traceTransfers: true, validation: false }, "latest"] }]);
    expect(r.report).toEqual({ method: "eth_simulateV1", exact: true, block: "9198487", caveats: [...CAVEATS] });
    expect(r.logs).toEqual([{ address: LOG.address, topics: LOG.topics, data: "0x05" }]);
    expect(CAVEATS).toEqual(["This is a simulation against the latest block, not a promise.", "The state can change before it really runs.", "A contract can behave differently when it is really executed."]);
  });
  it("a simulated revert is reported with its decoded reason, not thrown", async () => {
    // NotAuthorised(address,string) as the LUKSO testnet returned it for a caller without permissions: 0xf292052a = NoPermissionsSet(address)
    const r = await runSimulation(ctx(() => [{ number: "0x1", calls: [{ status: "0x0", returnData: "0x", error: { code: 3, message: "execution reverted", data: "0xf292052a00000000000000000000000000000000000000000000000000000000000000a1" }, logs: [] }] }]), 4201, plan);
    expect(r.report.method).toBe("eth_simulateV1");
    expect(r.report.reverted).toMatch(/^NoPermissionsSet\(0x0+A1\)$/i);
    expect(r.logs).toEqual([]);
  });
  it("a node without the method: eth_call, \"I only checked that it won't fail\", and the network is remembered", async () => {
    const node = (method: string) => {
      if (method === "eth_simulateV1") throw Object.assign(new Error("the method eth_simulateV1 does not exist/is not available"), { code: -32601 });
      return "0x";
    };
    const first = await runSimulation(ctx(node), 4201, plan);
    expect(first.report).toMatchObject({ method: "eth_call", exact: true });
    expect(first.report.caveats[0]).toBe(NO_PREVIEW);
    expect(NO_PREVIEW).toBe("This network's RPC can't preview the effects; I only checked that it won't fail.");
    expect(asked.map((a) => a.method)).toEqual(["eth_simulateV1", "eth_call"]);
    expect(JSON.parse(readFileSync(join(home, "cache", "simulate-support.json"), "utf8"))["4201"].supported).toBe(false);
    asked = [];
    await runSimulation(ctx(node), 4201, plan);
    expect(asked.map((a) => a.method)).toEqual(["eth_call"]); // not asked again for six hours
    asked = [];
    const checked = await runSimulation(ctx(node), 4201, plan, true);
    expect(asked).toEqual([]); // the transport already ran its own eth_call
    expect(checked.report.method).toBe("eth_call");
  });
  it("a failed request (not \"unsupported\") falls back for this run only", async () => {
    let n = 0;
    const r = await runSimulation(ctx((method) => {
      if (method === "eth_simulateV1" && n++ === 0) throw new Error("timeout after 8000 ms");
      return method === "eth_call" ? "0x" : [{ calls: [{ status: "0x1", logs: [] }] }];
    }), 4201, plan);
    expect(r.report.method).toBe("eth_call");
    asked = [];
    await runSimulation(ctx(() => [{ calls: [{ status: "0x1", logs: [] }] }]), 4201, plan);
    expect(asked[0].method).toBe("eth_simulateV1");
  });
  it("when nothing answers it says that the effects are not verified", async () => {
    const r = await runSimulation(ctx(() => { throw new Error("fetch failed"); }), 4201, plan);
    expect(r.report).toMatchObject({ method: "none" });
    expect(r.report.caveats).toEqual(["I could not reach the network to check this, so its effects are not verified."]);
  });
  it("UP_SIMULATE=off (an operator's switch): no request at all, and the report says that nothing was previewed", async () => {
    process.env.UP_SIMULATE = "off";
    try {
      const r = await runSimulation(ctx(() => [{ calls: [{ status: "0x1", logs: [] }] }]), 4201, plan);
      expect(asked).toEqual([]);
      expect(r.report).toMatchObject({ method: "none", exact: true });
      expect(r.report.caveats).toEqual(["Previews are switched off here, so I can only tell you what the call says, not what it really does."]);
    } finally {
      delete process.env.UP_SIMULATE;
    }
  });
  it("is read-only by construction: it never asks for anything that signs or sends", async () => {
    await runSimulation(ctx(() => [{ calls: [{ status: "0x1", logs: [] }] }]), 4201, plan);
    const src = readFileSync(new URL("../../../src/explain/simulate.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/eth_sendRawTransaction|eth_sendTransaction|signTransaction|signMessage|ctx\.signer|sendTx\(/);
    for (const f of ["explain.ts", "risk.ts", "changes.ts", "signature.ts", "say.ts", "run.ts"]) expect(readFileSync(new URL(`../../../src/explain/${f}`, import.meta.url), "utf8"), f).not.toMatch(/eth_sendRawTransaction|signTransaction\(|\.signMessage\(|\.signTypedData\(|ctx\.signer\(|sendTx\(/);
  });
});

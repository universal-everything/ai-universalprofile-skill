// Simulation with real state changes: eth_simulateV1 with traceTransfers (native coin moves appear as transfer
// logs). Read-only by construction: this module builds JSON-RPC read requests and nothing else. It never loads a
// signer, never signs and has no path to a send.
//
// Fallback order: eth_simulateV1 → eth_call ("it will not fail", no effects) → nothing. A network whose endpoint
// does not know eth_simulateV1 is remembered for six hours (cache/simulate-support.json), so the normal pre-send
// check costs it one round trip at most.
import { encodeFunctionData, type Address, type Hex } from "viem";
import type { ConsentRequest, VerbContext } from "../core/types.ts";
import { paths, readJson, writeJson } from "../core/home.ts";
import { decodeRevert, revertData } from "../chain/tx.ts";
import { KM_ABI } from "../lsp/abis.ts";
import { encodeUpExecute, encodeUpExecuteBatch } from "../exec/common.ts";
import type { ExecCall } from "../exec/transport.ts";
import type { RawLog, SimulationReport } from "./types.ts";

export interface EntryCall {
  from: Address;
  to?: Address;
  data: Hex;
  value: bigint;
}

export interface SimulationPlan {
  /** The calls to simulate, in order, in one simulated block (state carries from one to the next). */
  calls: EntryCall[];
  /** true: exactly what will be sent. false: an equivalent call (see note). */
  exact: boolean;
  note?: string;
}

export const CAVEATS = [
  "This is a simulation against the latest block, not a promise.",
  "The state can change before it really runs.",
  "A contract can behave differently when it is really executed.",
] as const;
export const NO_PREVIEW = "This network's RPC can't preview the effects; I only checked that it won't fail.";

const hex = (v: bigint) => `0x${v.toString(16)}`;
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const isAddress = (v: unknown): v is Address => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v);

/**
 * What to simulate for a consent request, as it will really run:
 *  - km / lsp0 (direct): the transport's own entry call (from the agent's key to the Key Manager or the profile).
 *  - relay and user operations: their entry needs a signature that does not exist before the approval, so the
 *    equivalent KeyManager.execute(payload) from the agent's key is simulated (the same permission checks and the
 *    same effects); without a known Key Manager, the same payload sent to the profile directly (LSP20).
 *  - a plain transaction from the agent's key (a deployment, an EntryPoint deposit): that transaction.
 * undefined: nothing to simulate (no chain, no key, a local change).
 */
export function simulationPlan(req: ConsentRequest): SimulationPlan | undefined {
  if (req.chainId === undefined) return undefined;
  const s = req.summary ?? {};
  const signer = req.signer ?? (isAddress(s.signer) ? s.signer : undefined);
  if (!signer) return undefined;
  const path = str(s.path);
  const entry = s.entry as { to?: unknown; calldata?: unknown; value?: unknown } | undefined;
  if ((path === "km" || path === "lsp0") && entry && isAddress(entry.to) && str(entry.calldata)) {
    return { calls: [{ from: signer, to: entry.to, data: entry.calldata as Hex, value: BigInt((entry.value as string | undefined) ?? "0") }], exact: true };
  }
  const calls = req.calls ?? [];
  const profileCalls = calls.length > 0 && calls.every((c) => c.operation !== undefined);
  const rawPayload = str((req.body as { payload?: unknown } | undefined)?.payload) as Hex | undefined;
  if (req.profile && (profileCalls || (rawPayload && !calls.length))) {
    const payload = profileCalls ? (calls.length === 1 ? encodeUpExecute(calls[0] as ExecCall) : encodeUpExecuteBatch(calls as ExecCall[])) : rawPayload!;
    const how = path === "relay" ? "A relayed call carries a signature that does not exist before you approve" : path === "userop" ? "A gasless operation carries a signature that does not exist before you approve" : "The exact entry call was not available";
    const km = isAddress(s.keyManager) ? s.keyManager : undefined;
    if (km) return { calls: [{ from: signer, to: km, data: encodeFunctionData({ abi: KM_ABI, functionName: "execute", args: [payload] }), value: 0n }], exact: false, note: `${how}, so I simulated the same action sent directly by my key through the Key Manager.` };
    return { calls: [{ from: signer, to: req.profile, data: payload, value: 0n }], exact: false, note: `${how}, so I simulated the same action sent directly by my key to the profile.` };
  }
  // plain transactions from the agent's key: one, or the steps of a plan in order
  if (calls.length && calls.every((c) => c.operation === undefined)) return { calls: calls.map((c) => ({ from: signer, to: c.to, data: c.data, value: c.value })), exact: true };
  return undefined;
}

interface SupportCache {
  [chainId: string]: { supported: boolean; at: number };
}
const SUPPORT_TTL_MS = 6 * 3_600_000;
const supportFile = (home: string) => paths.cache(home, "simulate-support.json");
const TIMEOUT_MS = () => Number(process.env.UP_SIMULATE_TIMEOUT_MS ?? 8000);

/** A node that does not offer the method (not a failed call). */
function isUnsupported(e: unknown): boolean {
  const code = (e as { code?: unknown })?.code;
  const m = String((e as Error)?.message ?? e).toLowerCase();
  return code === -32601 || /not (supported|available|whitelisted|allowed|found)|does not exist|unsupported|unknown method|only core evm/.test(m);
}

type Ask = <T>(chainId: number, method: string, params: unknown[], timeoutMs?: number) => Promise<T>;
/** One request to the endpoint in use, without failover or demotion (rpc.ts ask); a test context may only have request. */
const askOf = (ctx: VerbContext): Ask => {
  const rpc = ctx.rpc as VerbContext["rpc"] & { ask?: Ask };
  return rpc.ask ? rpc.ask.bind(rpc) : (chainId, method, params) => rpc.request(chainId, method, params);
};

export interface SimulationOutcome {
  report: SimulationReport;
  /** The logs of every simulated call, in order (empty without eth_simulateV1). */
  logs: RawLog[];
}

/**
 * Simulates the plan. Never throws: what could not be checked is said in the report. `alreadyChecked`: the caller
 * (an execution transport) has already run its own eth_call of this action, so the fallback does not repeat it.
 */
export async function runSimulation(ctx: VerbContext, chainId: number, plan: SimulationPlan, alreadyChecked = false): Promise<SimulationOutcome> {
  const base = { exact: plan.exact, ...(plan.note ? { note: plan.note } : {}) };
  // UP_SIMULATE=off: no preview requests at all (an operator's switch, e.g. for a metered RPC); the explanation then
  // rests on what the calls say, and says that the effects were not previewed
  if (/^(off|0|false)$/i.test(process.env.UP_SIMULATE ?? "")) return { report: { method: "none", ...base, caveats: ["Previews are switched off here, so I can only tell you what the call says, not what it really does."] }, logs: [] };
  const ask = askOf(ctx);
  const cache = await readJson<SupportCache>(supportFile(ctx.home), {}).catch(() => ({}) as SupportCache);
  const known = cache[String(chainId)];
  const skip = known && !known.supported && Date.now() - known.at < SUPPORT_TTL_MS;
  if (!skip) {
    try {
      const result = await ask<any[]>(chainId, "eth_simulateV1", [
        { blockStateCalls: [{ calls: plan.calls.map((c) => ({ from: c.from, ...(c.to ? { to: c.to } : {}), data: c.data, ...(c.value > 0n ? { value: hex(c.value) } : {}) })) }], traceTransfers: true, validation: false },
        "latest",
      ], TIMEOUT_MS());
      const block = result?.[0];
      const calls: any[] = Array.isArray(block?.calls) ? block.calls : [];
      if (calls.length !== plan.calls.length) throw new Error("eth_simulateV1 returned an unexpected result");
      const logs: RawLog[] = [];
      for (const c of calls) {
        if (c?.status !== "0x1") {
          const d = decodeRevert((c?.error?.data ?? (c?.returnData && c.returnData !== "0x" ? c.returnData : undefined)) as Hex | undefined);
          return { report: { method: "eth_simulateV1", ...base, reverted: d.message, ...(block?.number ? { block: BigInt(block.number).toString() } : {}), caveats: [...CAVEATS] }, logs };
        }
        for (const l of c.logs ?? []) if (l && typeof l.address === "string" && Array.isArray(l.topics)) logs.push({ address: l.address, topics: l.topics, data: typeof l.data === "string" ? l.data : "0x" });
      }
      return { report: { method: "eth_simulateV1", ...base, ...(block?.number ? { block: BigInt(block.number).toString() } : {}), caveats: [...CAVEATS] }, logs };
    } catch (e) {
      if (isUnsupported(e)) await writeJson(supportFile(ctx.home), { ...cache, [String(chainId)]: { supported: false, at: Date.now() } }).catch(() => {});
      // any other failure (a timeout, a node error): fall through to eth_call for this run
    }
  }
  // eth_call: only "it will not fail" (each call on today's state; a later step that needs an earlier one is not judged)
  if (alreadyChecked) return { report: { method: "eth_call", ...base, caveats: [NO_PREVIEW, CAVEATS[1], CAVEATS[2]] }, logs: [] };
  try {
    const first = plan.calls[0];
    await ask<Hex>(chainId, "eth_call", [{ from: first.from, ...(first.to ? { to: first.to } : {}), data: first.data, ...(first.value > 0n ? { value: hex(first.value) } : {}) }, "latest"], TIMEOUT_MS());
    return { report: { method: "eth_call", ...base, caveats: [NO_PREVIEW, CAVEATS[1], CAVEATS[2]] }, logs: [] };
  } catch (e) {
    const data = revertData(e);
    if (data !== undefined || /revert/i.test(String((e as Error)?.message ?? ""))) return { report: { method: "eth_call", ...base, reverted: decodeRevert(data).message, caveats: [NO_PREVIEW] }, logs: [] };
    return { report: { method: "none", ...base, caveats: ["I could not reach the network to check this, so its effects are not verified."] }, logs: [] };
  }
}

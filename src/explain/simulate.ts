// Simulation with real state changes: eth_simulateV1 with traceTransfers (native coin moves appear as transfer
// logs). Read-only by construction: this module builds JSON-RPC read requests and nothing else. It never loads a
// signer, never signs and has no path to a send.
//
// Fallback order: eth_simulateV1 → eth_call ("it will not fail", no effects) → nothing. A network whose endpoint
// does not know eth_simulateV1 is remembered for six hours per endpoint (cache/simulate-support.json), so the normal
// pre-send check costs it one round trip at most.
//
// The node's answer is untrusted: it is read up to a size limit, every log's shape is checked before it is decoded,
// and a contract's own revert text is cleaned, cut and quoted. A hostile answer ends in the fallback, with a note.
import { encodeFunctionData, type Address, type Hex } from "viem";
import type { ConsentRequest, VerbContext } from "../core/types.ts";
import { paths, readJson, writeJson } from "../core/home.ts";
import { decodeRevert, revertData, type DecodedRevert } from "../chain/tx.ts";
import { KM_ABI } from "../lsp/abis.ts";
import { encodeUpExecute, encodeUpExecuteBatch } from "../exec/common.ts";
import type { ExecCall } from "../exec/transport.ts";
import { stripUnsafe, untrusted } from "./format.ts";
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
export const TOO_LARGE = "The preview of this action was too large to read.";
export const BAD_ANSWER = "The preview this network returned could not be read.";
/** The largest eth_simulateV1 answer that is read (it bounds the number of events that are decoded and checked). */
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/**
 * Why a call would fail, for a sentence. The error's name is the skill's own (its error tables); its arguments
 * come from the contract, and a hostile contract can put any text there (also under a well-known error name), so
 * every piece is cleaned and cut, and text is quoted as the contract's words. No selector, no raw data.
 */
export function revertInWords(d: DecodedRevert): string {
  if (!d.errorName) return d.selector ? "with an error I can't read" : "without giving a reason";
  const args = Array.isArray(d.args) ? d.args : [];
  const says = (v: unknown) => `"${untrusted(String(v), 120)}"`;
  if (d.errorName === "Error") return `the contract says: ${says(args[0])}`;
  if (d.errorName === "FailedOp") return `the EntryPoint says: ${says(args[1])}`;
  const arg = (v: unknown): string => {
    if (typeof v === "string" && /^0x[0-9a-fA-F]*$/.test(v)) return v.length > 42 ? `${v.slice(0, 18)}…` : v;
    if (typeof v === "string") return says(v);
    if (typeof v === "bigint" || typeof v === "number" || typeof v === "boolean") return String(v).slice(0, 80);
    return "…";
  };
  return stripUnsafe(`${d.errorName}(${args.slice(0, 6).map(arg).join(", ")}${args.length > 6 ? ", …" : ""})`, 240);
}

/** Reads a JSON-RPC answer up to MAX_RESPONSE_BYTES (rpc.ts rawRpc `read`); a larger one is refused, not parsed. */
export async function readCapped(res: Response, max = MAX_RESPONSE_BYTES): Promise<unknown> {
  const tooLarge = () => new Error("response too large");
  if (Number(res.headers.get("content-length") ?? 0) > max) throw tooLarge();
  const reader = res.body?.getReader();
  if (!reader) {
    const text = await res.text();
    if (Buffer.byteLength(text) > max) throw tooLarge();
    return JSON.parse(text);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** A log as a node must return it: an address, up to four 32-byte topics, hex data. Anything else is not decoded. */
function validLog(l: unknown): l is RawLog {
  const x = l as { address?: unknown; topics?: unknown; data?: unknown } | null;
  return !!x && typeof x === "object" && isAddress(x.address) && Array.isArray(x.topics) && x.topics.length <= 4 && x.topics.every((t) => typeof t === "string" && /^0x[0-9a-fA-F]{64}$/.test(t)) && (x.data === undefined || (typeof x.data === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(x.data)));
}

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
  const body = str((req.body as { payload?: unknown } | undefined)?.payload);
  const rawPayload = body && /^0x(?:[0-9a-fA-F]{2}){4,}$/.test(body) ? (body as Hex) : undefined;
  const km = isAddress(s.keyManager) ? s.keyManager : undefined;
  /** A profile payload as the agent's key would send it: through the Key Manager when it is known, else to the profile (LSP20). */
  const viaProfile = (payload: Hex): EntryCall => (km ? { from: signer, to: km, data: encodeFunctionData({ abi: KM_ABI, functionName: "execute", args: [payload] }), value: 0n } : { from: signer, to: req.profile!, data: payload, value: 0n });
  const executeOf = (list: typeof calls): Hex => (list.length === 1 ? encodeUpExecute(list[0] as ExecCall) : encodeUpExecuteBatch(list as ExecCall[]));
  if (req.profile && rawPayload && calls.length) {
    // an action with calls AND a profile payload (account 4337 enable --deposit, disable --withdraw): both parts, in
    // the order they will run, in one simulated block, so the second sees what the first changed
    const fromProfile = calls.filter((c) => c.operation !== undefined);
    const plain = calls.filter((c) => c.operation === undefined);
    const callSteps: EntryCall[] = [...(fromProfile.length ? [viaProfile(executeOf(fromProfile))] : []), ...plain.map((c) => ({ from: signer, to: c.to, data: c.data, value: c.value }))];
    const steps = req.payloadAfterCalls ? [...callSteps, viaProfile(rawPayload)] : [viaProfile(rawPayload), ...callSteps];
    return { calls: steps, exact: false, note: `This action has ${steps.length} steps, so I simulated them one after the other, each sent directly by my key${km ? " through the Key Manager" : ""}.` };
  }
  if (req.profile && (profileCalls || (rawPayload && !calls.length))) {
    const payload = profileCalls ? executeOf(calls) : rawPayload!;
    // the user-operation transport names its path with more words ("userop (ERC-4337, EntryPoint v0.6, …)")
    const how = path === "relay" ? "A relayed call carries a signature that does not exist before you approve" : path?.startsWith("userop") ? "A gasless operation carries a signature that does not exist before you approve" : "The exact entry call was not available";
    return { calls: [viaProfile(payload)], exact: false, note: `${how}, so I simulated the same action sent directly by my key ${km ? "through the Key Manager" : "to the profile"}.` };
  }
  // plain transactions from the agent's key: one, or the steps of a plan in order
  if (calls.length && calls.every((c) => c.operation === undefined)) return { calls: calls.map((c) => ({ from: signer, to: c.to, data: c.data, value: c.value })), exact: true };
  return undefined;
}

interface SupportCache {
  /** "<chainId>" (the endpoint is not known) or "<chainId>|<endpoint url>". */
  [key: string]: { supported: boolean; at: number };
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

type Ask = <T>(chainId: number, method: string, params: unknown[], timeoutMs?: number, read?: (res: Response) => Promise<unknown>) => Promise<T>;
/** One request to the endpoint in use, without failover or demotion (rpc.ts ask); a test context may only have request. */
const askOf = (ctx: VerbContext): Ask => {
  const rpc = ctx.rpc as VerbContext["rpc"] & { ask?: Ask };
  return rpc.ask ? rpc.ask.bind(rpc) : (chainId, method, params) => rpc.request(chainId, method, params);
};
/** The endpoint requests go to right now, when the RPC manager can tell (it cannot before the first request). */
const endpointOf = async (ctx: VerbContext, chainId: number): Promise<string | undefined> => {
  try {
    return await (ctx.rpc as VerbContext["rpc"] & { inUse?: (chainId: number) => Promise<string | undefined> }).inUse?.(chainId);
  } catch {
    return undefined;
  }
};
/** "What does this endpoint support" is a fact of the endpoint, not of the network: another RPC is asked again. */
const supportKey = (chainId: number, url: string | undefined) => (url ? `${chainId}|${url}` : String(chainId));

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
  const known = cache[supportKey(chainId, await endpointOf(ctx, chainId))];
  const skip = known && !known.supported && Date.now() - known.at < SUPPORT_TTL_MS;
  // set when the node's answer was refused (too large, or not of the shape a node returns): said in the report
  let refused: string | undefined;
  if (!skip) {
    try {
      const result = await ask<any[]>(chainId, "eth_simulateV1", [
        { blockStateCalls: [{ calls: plan.calls.map((c) => ({ from: c.from, ...(c.to ? { to: c.to } : {}), data: c.data, ...(c.value > 0n ? { value: hex(c.value) } : {}) })) }], traceTransfers: true, validation: false },
        "latest",
      ], TIMEOUT_MS(), readCapped);
      const block = Array.isArray(result) ? result[0] : undefined;
      const calls: any[] = Array.isArray(block?.calls) ? block.calls : [];
      if (calls.length !== plan.calls.length) throw new Error("bad answer: eth_simulateV1 returned an unexpected result");
      const number = typeof block?.number === "string" && /^0x[0-9a-fA-F]{1,16}$/.test(block.number) ? { block: BigInt(block.number).toString() } : {};
      const logs: RawLog[] = [];
      for (const c of calls) {
        if (c?.status !== "0x1") {
          const data = c?.error?.data ?? (c?.returnData && c.returnData !== "0x" ? c.returnData : undefined);
          const d = decodeRevert(typeof data === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(data) ? (data as Hex) : undefined);
          return { report: { method: "eth_simulateV1", ...base, reverted: revertInWords(d), ...number, caveats: [...CAVEATS] }, logs };
        }
        if (c.logs !== undefined && !Array.isArray(c.logs)) throw new Error("bad answer: eth_simulateV1 returned logs that are not a list");
        for (const l of c.logs ?? []) {
          // one log of another shape and the whole answer is not believed (never decoded half, never thrown later)
          if (!validLog(l)) throw new Error("bad answer: eth_simulateV1 returned a malformed log");
          logs.push({ address: l.address, topics: [...l.topics], data: typeof l.data === "string" ? l.data : "0x" });
        }
      }
      return { report: { method: "eth_simulateV1", ...base, ...number, caveats: [...CAVEATS] }, logs };
    } catch (e) {
      const message = String((e as Error)?.message ?? e);
      if (/response too large/.test(message)) refused = TOO_LARGE;
      else if (/^bad answer: /.test(message) || e instanceof SyntaxError || e instanceof TypeError) refused = BAD_ANSWER;
      else if (isUnsupported(e)) await writeJson(supportFile(ctx.home), { ...cache, [supportKey(chainId, await endpointOf(ctx, chainId))]: { supported: false, at: Date.now() } }).catch(() => {});
      // any other failure (a timeout, a node error): fall through to eth_call for this run
    }
  }
  // eth_call: only "it will not fail" (each call on today's state; a later step that needs an earlier one is not judged)
  const noPreview = refused ? { incomplete: `${refused} I only checked that it won't fail.` } : {};
  if (alreadyChecked) return { report: { method: "eth_call", ...base, ...noPreview, caveats: [NO_PREVIEW, CAVEATS[1], CAVEATS[2]] }, logs: [] };
  try {
    const first = plan.calls[0];
    await ask<Hex>(chainId, "eth_call", [{ from: first.from, ...(first.to ? { to: first.to } : {}), data: first.data, ...(first.value > 0n ? { value: hex(first.value) } : {}) }, "latest"], TIMEOUT_MS(), readCapped);
    return { report: { method: "eth_call", ...base, ...noPreview, caveats: [NO_PREVIEW, CAVEATS[1], CAVEATS[2]] }, logs: [] };
  } catch (e) {
    const data = revertData(e);
    if (data !== undefined || /revert/i.test(String((e as Error)?.message ?? ""))) return { report: { method: "eth_call", ...base, ...noPreview, reverted: revertInWords(decodeRevert(typeof data === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(data) ? data : undefined)), caveats: [NO_PREVIEW] }, logs: [] };
    return { report: { method: "none", ...base, ...noPreview, caveats: ["I could not reach the network to check this, so its effects are not verified."] }, logs: [] };
  }
}

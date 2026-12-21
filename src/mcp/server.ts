// Minimal, dependency-free MCP server over stdio (newline-delimited JSON-RPC 2.0),
// implementing the subset every MCP client needs: initialize, ping,
// tools/list, tools/call, resources/list, resources/read (bundled references).
// Each verb is one tool named up_<verb_words>. Tool results carry the same JSON
// payload as the CLI (structuredContent + text), plus generated media paths.
// The server also sends one kind of request itself: the optional host pop-up (elicit.ts, plan WP3). Responses to
// it are routed to the waiting question and never answered.
//
// This module is a lazy chunk of the bundle (lib/mcp.mjs): app.mjs loads it when a host starts the server.
import { createInterface } from "node:readline";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { allVerbs, coerceArgs, inputSchema, mcpAnnotations, mcpToolName, verbFromToolName } from "../core/verbs.ts";
import { createContext, preloadConfig } from "../core/context.ts";
import { loadApproval } from "../core/policy.ts";
import { abandonRequests, hostProvider, noteClient, routeResponse } from "./elicit.ts";
import { withLock } from "../core/lock.ts";
import { asUpError, UpError } from "../core/errors.ts";
import { redact, replacer } from "../core/json.ts";
import { skillDir } from "../core/assets.ts";
import { VERSION } from "../version.ts";
import { WITHHELD_MESSAGE, containsSecret, flushAfterOutput } from "../core/secret-guard.ts";
import { nodeFloorProblem } from "../core/node-floor.ts";
import { withExplanation, withFailureSay, withIssuedApprovals } from "../core/output.ts";
import { safeEcho } from "../core/safe-text.ts";

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

// State-changing tools run strictly one at a time (shared controller nonce, LSP25 nonces,
// daily policy counter). Read-only tools may run concurrently.
let writeQueue: Promise<unknown> = Promise.resolve();
function serialised<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(fn, fn);
  writeQueue = run.catch(() => undefined);
  return run;
}
/**
 * Tool calls being handled (queued, waiting for the write lock, or running), by JSON-RPC id, and those of them the
 * client cancelled (notifications/cancelled). A cancellation is remembered for as long as its call is handled: a
 * call cancelled before it started never runs, and one cancelled while it prepares (lock, preflight, simulation)
 * never opens the host's box (elicit.ts asks isCancelled before it sends). Both sets are bounded by the calls in
 * flight: an id is added when its call arrives and removed when its call ends; a cancellation of anything else (a
 * finished or unknown request) is ignored, as the protocol allows.
 */
const active = new Set<string | number>();
const cancelled = new Set<string | number>();
export const isCancelled = (id: string | number | undefined): boolean => id !== undefined && cancelled.has(id);
/** How many calls are handled, and how many cancellations are remembered (tests: both return to 0). */
export const callsInFlight = (): { active: number; cancelled: number } => ({ active: active.size, cancelled: cancelled.size });
const CANCELLED_BEFORE_START = "request cancelled by the client before it started; nothing was signed or sent";
/** The write tool call that is running (they run one at a time): the one that may have a host box open. */
let runningWrite: string | number | undefined;
export const runningWriteId = () => runningWrite;
/** Messages being handled whose response is not written yet (a failed call flushes all pending passwords only when it is the only one). */
let inFlight = 0;

function send(msg: unknown) {
  const line = JSON.stringify(msg, replacer);
  // Never send key material to the client (the AI provider): replace the whole result.
  const id = (msg as { id?: unknown })?.id;
  const out = containsSecret(line) ? JSON.stringify({ jsonrpc: "2.0", id: id ?? null, error: { code: -32603, message: WITHHELD_MESSAGE } }) : line;
  process.stdout.write(out + "\n");
  // a confirmation-generated password went out in this one response (approval.say): no later output may carry it.
  // Only the passwords this line carried are registered now; a concurrent response's own stays pending until it is written.
  flushAfterOutput(out);
  // a failed call: a password its code generated but this response did not carry is registered now, so no later
  // response of this long-running server can carry it; not while another call's response (its own password) is pending
  const m = msg as { error?: unknown; result?: { isError?: unknown } };
  if ((m?.error || m?.result?.isError === true) && inFlight <= 1) flushAfterOutput();
}

function referenceFiles(): { uri: string; name: string; path: string }[] {
  const dir = join(skillDir(), "references");
  if (!existsSync(dir)) return [];
  const out: { uri: string; name: string; path: string }[] = [];
  const walk = (d: string, prefix: string) => {
    for (const n of readdirSync(d, { withFileTypes: true })) {
      if (n.isDirectory()) walk(join(d, n.name), `${prefix}${n.name}/`);
      else if (n.name.endsWith(".md")) out.push({ uri: `up://references/${prefix}${n.name}`, name: `${prefix}${n.name}`, path: join(d, n.name) });
    }
  };
  walk(dir, "");
  const skill = join(skillDir(), "SKILL.md");
  if (existsSync(skill)) out.unshift({ uri: "up://SKILL.md", name: "SKILL.md", path: skill });
  return out;
}

export async function handleMcpMessage(msg: any): Promise<unknown | undefined> {
  // a response to a request this server sent (the host pop-up): routed to whoever waits for it, never answered
  if (routeResponse(msg)) return undefined;
  const { id, method, params } = msg ?? {};
  const isRequest = id !== undefined && id !== null;
  const ok = (result: unknown) => (isRequest ? { jsonrpc: "2.0", id, result } : undefined);
  const fail = (code: number, message: string, data?: unknown) => (isRequest ? { jsonrpc: "2.0", id, error: { code, message, data } } : undefined);
  try {
    switch (method) {
      case "initialize": {
        const floor = nodeFloorProblem();
        if (floor) return fail(-32603, floor);
        const requested = params?.protocolVersion;
        const protocolVersion = PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0];
        // whether this client can show the host's own confirmation box (used only when the human switched it on)
        noteClient(params, protocolVersion);
        return ok({
          protocolVersion,
          capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
          serverInfo: { name: "universal-profile", title: "Universal Profile (LUKSO) agent skill", version: VERSION },
          instructions:
            "Gives this agent its own Universal Profile (ERC725 smart account + LSP6 Key Manager) on LUKSO and any EVM chain. Start with up_doctor, then up_init. Read up://SKILL.md for the workflow and safety rules. Never ask for or reveal private keys.",
        });
      }
      case "notifications/initialized":
        return undefined;
      case "notifications/cancelled":
        if (params?.requestId !== undefined && active.has(params.requestId)) {
          // remembered until the call ends: it does not start, and it opens no box later (lock, preflight and
          // simulation come before the box)
          cancelled.add(params.requestId);
          // a call that is already running and waits for the host's box: the box is withdrawn, the call ends in the code
          abandonRequests(params.requestId);
        }
        return undefined;
      case "ping":
        return ok({});
      case "tools/list":
        return ok({
          tools: allVerbs().map((v) => ({
            name: mcpToolName(v.name),
            title: v.name,
            description: `${v.summary}${v.description ? "\n\n" + v.description : ""}\n\nrisk: ${v.risk}`,
            inputSchema: inputSchema(v),
            annotations: mcpAnnotations(v),
          })),
        });
      case "tools/call": {
        const v = verbFromToolName(params?.name);
        if (!v) return fail(-32602, `unknown tool ${safeEcho(params?.name)}`);
        // from here (before anything is awaited) until the call ends, a cancellation of this id is remembered
        const tracked = isRequest && (typeof id === "string" || typeof id === "number") && !active.has(id);
        if (tracked) active.add(id);
        try {
          // free text never approves anything (2.0.0): refused before the arguments are read or the tool runs, on every tool
          if (params?.arguments?.approval !== undefined) (await loadApproval()).parseApproval(String(params.arguments.approval));
          const args = coerceArgs(v, params?.arguments ?? {});
          const execute = async () => {
            if (isCancelled(id)) throw new UpError("BAD_ARGS", CANCELLED_BEFORE_START);
            // the approval value is handed unread to the decision (src/core/approval.ts)
            const ctx = createContext({ flags: { json: true, dryRun: args["dry-run"] === true, yes: args.yes === true, chain: args.chain, profile: args.profile }, approval: args.approval, args });
            try {
              await preloadConfig(ctx);
              const ran = await (v.risk === "local" || v.risk === "read" ? v.run(ctx, args) : withLock(ctx.home, "write", async () => {
                // re-read the config inside the lock: another command may have switched keys meanwhile
                await ctx.refreshConfig?.();
                // cancelled while it waited for the lock: it does not start
                if (isCancelled(id)) throw new UpError("BAD_ARGS", CANCELLED_BEFORE_START);
                runningWrite = id;
                try {
                  return await v.run(ctx, args);
                } finally {
                  runningWrite = undefined;
                }
              }));
              return withIssuedApprovals(await withExplanation(ctx, ran), ctx.issuedApprovals?.() ?? []);
            } catch (e) {
              throw await withFailureSay(ctx, asUpError(e));
            }
          };
          const r = v.risk === "local" || v.risk === "read" ? await execute() : await serialised(execute);
          const payload = redact({ ok: true, verb: v.name, data: r.data, media: r.media, warnings: r.warnings });
          const content: any[] = [{ type: "text", text: (r.text ? r.text + "\n\n" : "") + JSON.stringify(payload, replacer, 2) }];
          for (const m of r.media ?? []) {
            if (m.mimeType.startsWith("image/") && existsSync(m.path)) content.push({ type: "image", data: readFileSync(m.path).toString("base64"), mimeType: m.mimeType });
          }
          return ok({ content, structuredContent: JSON.parse(JSON.stringify(payload, replacer)), isError: false });
        } catch (e) {
          const err = asUpError(e);
          const payload = redact({ ok: false, verb: v.name, error: err.toJSON() });
          return ok({ content: [{ type: "text", text: JSON.stringify(payload, replacer, 2) }], structuredContent: JSON.parse(JSON.stringify(payload, replacer)), isError: true });
        } finally {
          // the call ended (result, refusal or error): its id and a cancellation of it are forgotten
          if (tracked) {
            active.delete(id);
            cancelled.delete(id);
          }
        }
      }
      case "resources/list":
        return ok({ resources: referenceFiles().map((r) => ({ uri: r.uri, name: r.name, mimeType: "text/markdown" })) });
      case "resources/read": {
        const r = referenceFiles().find((x) => x.uri === params?.uri);
        if (!r) return fail(-32602, `unknown resource ${safeEcho(params?.uri)}`);
        return ok({ contents: [{ uri: r.uri, mimeType: "text/markdown", text: readFileSync(r.path, "utf8") }] });
      }
      default:
        return fail(-32601, `method not found: ${safeEcho(method)}`);
    }
  } catch (e) {
    return fail(-32603, safeEcho((e as Error).message, 300));
  }
}

export async function runMcpServer(): Promise<void> {
  // The host box (WP3) is the human's switch in the host's own MCP server configuration, read once here at start:
  // no verb, config.json key or tool argument can turn it on. Ordinary actions only (approval.ts boxMayAsk).
  const approval = await loadApproval();
  if (process.env[approval.HOST_CONFIRM_ENV] === "1") approval.configureHostApproval(true, hostProvider(send, undefined, runningWriteId, isCancelled));
  process.env.UP_MCP_SERVER = "1"; // standard input carries the protocol: verbs must not read it (backup --password-stdin)
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const pending = new Set<Promise<void>>();
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: any;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
      return;
    }
    const p = (async () => {
      const batch = Array.isArray(msg) ? msg : [msg];
      for (const m of batch) {
        inFlight++;
        try {
          const res = await handleMcpMessage(m);
          if (res) send(res);
        } finally {
          inFlight--;
        }
      }
    })();
    pending.add(p);
    p.finally(() => pending.delete(p));
  });
  await new Promise<void>((resolve) => rl.on("close", resolve));
  abandonRequests(); // nobody can answer an open box any more
  await Promise.allSettled([...pending]);
}

// The optional host pop-up (plan WP3): MCP elicitation in form mode, sent by this server to the client.
//
// Off by default. It exists only when the human set UP_HOST_CONFIRM=1 in the host's own MCP server configuration
// (read once at server start, server.ts) AND the client declared `capabilities.elicitation` at initialize. Then an
// ordinary action above the limits is asked in the host's own box instead of with a chat code. Ordinary is an
// allow-list (approval.ts boxMayAsk): a send of coins, tokens or NFTs, or a contract call the skill can read, rated
// routine or notable by its explanation. Every change of control (controllers, permissions, allowed lists,
// ownership, extensions), `policy set`, every signature, and any action without an explanation keep the typed code.
// The box is a convenience, not a stronger wall than the code: a host that passes the box to the model, answers it
// with a hook or offers "always allow" lets the agent approve such ordinary actions itself.
//
// What the box shows: one line that names who asks and for what, the plain sentence of the action (the same one the
// chat code would carry: what, how much, to whom, on which network, why, the main danger), and one tick box "Allow
// once". Never a code (none exists yet when the box opens), never raw units, never a request for a secret (the MCP
// specification forbids asking for passwords or keys in form mode; nothing here could use one anyway).
//
// Outcomes: accept with the box ticked → "accept". An explicit decline → "decline". Everything else (cancel or
// dismiss, accept without the tick, a malformed answer, a client error, no answer within 120 s) → "no-answer": the
// skill then issues the normal chat code and says so.
//
// The request waits inside the write lock of the tool call that asked (other writes wait behind it; reads do not:
// incoming lines are handled concurrently). The lock goes stale after 15 minutes, far above the 120 s here.
// A tool call the client cancelled never opens a box (server.ts remembers the cancellation while the call is
// handled), and one cancelled while its box is open has the box withdrawn at once: the lock is never held for a
// box nobody waits for.
//
// Protocol: a server-sent request `elicitation/create` exists in the MCP revisions 2025-06-18 and 2025-11-25 (the
// two this server negotiates that have it). A newer revision that carries elicitation inside results is never
// negotiated here, so a client that speaks only that gets no box and the code flow, as on any client without it.
import type { HostAnswer, HostApprovalProvider } from "../core/approval.ts";

/** How long the box may stay open before the skill falls back to the chat code. */
export const ELICIT_TIMEOUT_MS = 120_000;
/** The MCP revisions in which a server may send `elicitation/create` as its own request. */
const ELICIT_REVISIONS: readonly string[] = ["2025-11-25", "2025-06-18"];

type Reply = { result?: unknown; error?: unknown };
interface Waiting {
  resolve(reply: Reply | undefined): void;
  timer: ReturnType<typeof setTimeout>;
  /** The client's tool call that asked (its JSON-RPC id), so a call the client cancels takes its open box with it. */
  owner?: string | number;
  /** Tells the client that nobody waits for this request any more. */
  withdraw(reason: string): void;
}

/** Requests this server sent and whose response has not arrived (the outgoing id space is "up-1", "up-2", …). */
const waiting = new Map<string, Waiting>();
let sequence = 0;
let client: { form: boolean; namesMode: boolean } = { form: false, namesMode: false };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Records at `initialize` whether the client can show a form box. `elicitation: {}` means form mode (2025-06-18, and
 * kept as such by 2025-11-25); an object that names modes must name `form`. Anything else, or a protocol revision
 * without server-sent elicitation, is "no box".
 */
export function noteClient(params: unknown, protocolVersion: string): void {
  const e = isObject(params) && isObject(params.capabilities) ? params.capabilities.elicitation : undefined;
  const form = isObject(e) && (Object.keys(e).length === 0 || isObject(e.form));
  client = { form: form && ELICIT_REVISIONS.includes(protocolVersion), namesMode: isObject(e) && isObject(e.form) };
}

export const clientShowsBox = (): boolean => client.form;

/**
 * Routes a response (a message with `result` or `error` and no `method`) to the request of this server it answers.
 * True for every response, also one nobody waits for (late, unknown id): a response is never answered.
 */
export function routeResponse(msg: unknown): boolean {
  if (!isObject(msg) || typeof msg.method === "string" || !("result" in msg || "error" in msg)) return false;
  const w = typeof msg.id === "string" ? waiting.get(msg.id) : undefined;
  if (w) {
    waiting.delete(msg.id as string);
    clearTimeout(w.timer);
    w.resolve({ result: msg.result, error: msg.error });
  }
  return true;
}

/**
 * Ends open requests without an answer: all of them (the client closed the connection), or those asked by one tool
 * call that the client cancelled or gave up on (hosts often stop waiting for a tool before the box's own 120 s).
 */
export function abandonRequests(owner?: string | number): void {
  for (const [id, w] of waiting) {
    if (owner !== undefined && w.owner !== owner) continue;
    waiting.delete(id);
    clearTimeout(w.timer);
    if (owner !== undefined) w.withdraw("the tool call that asked was cancelled");
    w.resolve(undefined);
  }
}

/** How many requests of this server wait for a response (tests). */
export const openRequests = (): number => waiting.size;

function request(write: (msg: unknown) => void, method: string, params: unknown, timeoutMs: number, owner?: string | number): Promise<Reply | undefined> {
  const id = `up-${++sequence}`;
  return new Promise((resolve) => {
    // the box may still be open at the client: say that nobody waits any more (a later answer is dropped)
    const withdraw = (reason: string) => {
      try {
        write({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason } });
      } catch {}
    };
    const timer = setTimeout(() => {
      waiting.delete(id);
      withdraw("no answer in time; the question was asked in chat instead");
      resolve(undefined);
    }, timeoutMs);
    waiting.set(id, { resolve, timer, withdraw, ...(owner !== undefined ? { owner } : {}) });
    try {
      write({ jsonrpc: "2.0", id, method, params });
    } catch {
      waiting.delete(id);
      clearTimeout(timer);
      resolve(undefined);
    }
  });
}

/** The box: who asks for what, the plain sentence, and how to answer. No code is ever part of it. */
export function boxMessage(ask: { title: string; say: string }): string {
  return `${ask.title}\n\n${ask.say}\n\nTick "Allow once" and confirm to let this one action through. Decline for "Don't allow". I never ask for passwords or keys in this box.`;
}

const SCHEMA = {
  type: "object",
  properties: {
    allow: { type: "boolean", title: "Allow once", description: "Tick to allow this one action, once. Leave it off, or decline, for \"Don't allow\".", default: false },
  },
  required: ["allow"],
} as const;

/**
 * The approval provider of core/approval.ts for this server: asks through `write` (the server's own output).
 * `asker` names the tool call that is running (writes run one at a time, and only a write can ask). `isCancelled`
 * says whether the client has cancelled that call: then no box is opened at all (nobody waits for its answer, and an
 * unanswered box would hold the write lock for its whole 120 s); the call ends in the normal chat code instead.
 * A cancellation that arrives while the box is open withdraws it (abandonRequests). Nothing is awaited between the
 * check and the moment the request is registered, so a cancellation cannot slip in between.
 */
export function hostProvider(write: (msg: unknown) => void, timeoutMs: number = ELICIT_TIMEOUT_MS, asker?: () => string | number | undefined, isCancelled?: (id: string | number) => boolean): HostApprovalProvider {
  return {
    id: "host-elicitation",
    available: clientShowsBox,
    async confirm(ask): Promise<HostAnswer> {
      if (!client.form || ask.kind !== "action") return "unavailable";
      const owner = asker?.();
      if (owner !== undefined && isCancelled?.(owner)) return "unavailable";
      const reply = await request(write, "elicitation/create", { ...(client.namesMode ? { mode: "form" } : {}), message: boxMessage(ask), requestedSchema: SCHEMA }, timeoutMs, owner);
      if (!reply || reply.error !== undefined || !isObject(reply.result)) return "no-answer";
      const { action, content } = reply.result;
      if (action === "decline") return "decline";
      return action === "accept" && isObject(content) && content.allow === true ? "accept" : "no-answer";
    },
  };
}

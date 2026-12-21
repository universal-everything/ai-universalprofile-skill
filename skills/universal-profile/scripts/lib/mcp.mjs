// Universal Profile skill — the stdio MCP server and the optional host pop-up (MCP elicitation) (loaded on demand by app.mjs)
// Universal Profile Agent Skill v2.0.0 — MIT-0 — https://github.com/universal-everything/ai-universalprofile-skill
// Built from source fingerprint 8b2715a7a894 (sha256 of the bundled src/ modules and build inputs) with `npm ci && npm run build` (esbuild, unminified). Do not edit; edit src/ instead.
import { $s9, $s10, $s11, $s13, $s14, $s15, $s16, $s17, $s19, $s20, $s21, $s48 } from "./app.mjs";
import { createRequire as __upCreateRequire } from "node:module";
const require = __upCreateRequire(import.meta.url);


// src/mcp/server.ts
import { createInterface } from "node:readline";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const { allVerbs, coerceArgs, inputSchema, mcpAnnotations, mcpToolName, verbFromToolName } = $s21;
const { createContext, preloadConfig } = $s10;
const { loadApproval } = $s17;

// src/mcp/elicit.ts
var ELICIT_TIMEOUT_MS = 12e4;
var ELICIT_REVISIONS = ["2025-11-25", "2025-06-18"];
var waiting = /* @__PURE__ */ new Map();
var sequence = 0;
var client = { form: false, namesMode: false };
var isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
function noteClient(params, protocolVersion) {
  const e = isObject(params) && isObject(params.capabilities) ? params.capabilities.elicitation : void 0;
  const form = isObject(e) && (Object.keys(e).length === 0 || isObject(e.form));
  client = { form: form && ELICIT_REVISIONS.includes(protocolVersion), namesMode: isObject(e) && isObject(e.form) };
}
var clientShowsBox = () => client.form;
function routeResponse(msg) {
  if (!isObject(msg) || typeof msg.method === "string" || !("result" in msg || "error" in msg)) return false;
  const w = typeof msg.id === "string" ? waiting.get(msg.id) : void 0;
  if (w) {
    waiting.delete(msg.id);
    clearTimeout(w.timer);
    w.resolve({ result: msg.result, error: msg.error });
  }
  return true;
}
function abandonRequests(owner) {
  for (const [id, w] of waiting) {
    if (owner !== void 0 && w.owner !== owner) continue;
    waiting.delete(id);
    clearTimeout(w.timer);
    if (owner !== void 0) w.withdraw("the tool call that asked was cancelled");
    w.resolve(void 0);
  }
}
function request(write, method, params, timeoutMs, owner) {
  const id = `up-${++sequence}`;
  return new Promise((resolve) => {
    const withdraw = (reason) => {
      try {
        write({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason } });
      } catch {
      }
    };
    const timer = setTimeout(() => {
      waiting.delete(id);
      withdraw("no answer in time; the question was asked in chat instead");
      resolve(void 0);
    }, timeoutMs);
    waiting.set(id, { resolve, timer, withdraw, ...owner !== void 0 ? { owner } : {} });
    try {
      write({ jsonrpc: "2.0", id, method, params });
    } catch {
      waiting.delete(id);
      clearTimeout(timer);
      resolve(void 0);
    }
  });
}
function boxMessage(ask) {
  return `${ask.title}

${ask.say}

Tick "Allow once" and confirm to let this one action through. Decline for "Don't allow". I never ask for passwords or keys in this box.`;
}
var SCHEMA = {
  type: "object",
  properties: {
    allow: { type: "boolean", title: "Allow once", description: `Tick to allow this one action, once. Leave it off, or decline, for "Don't allow".`, default: false }
  },
  required: ["allow"]
};
function hostProvider(write, timeoutMs = ELICIT_TIMEOUT_MS, asker, isCancelled2) {
  return {
    id: "host-elicitation",
    available: clientShowsBox,
    async confirm(ask) {
      if (!client.form || ask.kind !== "action") return "unavailable";
      const owner = asker?.();
      if (owner !== void 0 && isCancelled2?.(owner)) return "unavailable";
      const reply = await request(write, "elicitation/create", { ...client.namesMode ? { mode: "form" } : {}, message: boxMessage(ask), requestedSchema: SCHEMA }, timeoutMs, owner);
      if (!reply || reply.error !== void 0 || !isObject(reply.result)) return "no-answer";
      const { action, content } = reply.result;
      if (action === "decline") return "decline";
      return action === "accept" && isObject(content) && content.allow === true ? "accept" : "no-answer";
    }
  };
}

// src/mcp/server.ts
const { withLock } = $s14;
const { asUpError, UpError } = $s11;
const { redact, replacer } = $s13;
const { skillDir } = $s9;
const { VERSION } = $s48;
const { WITHHELD_MESSAGE, containsSecret, flushAfterOutput } = $s20;
const { nodeFloorProblem } = $s15;
const { withExplanation, withFailureSay, withIssuedApprovals } = $s16;
const { safeEcho } = $s19;
var PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
var writeQueue = Promise.resolve();
function serialised(fn) {
  const run = writeQueue.then(fn, fn);
  writeQueue = run.catch(() => void 0);
  return run;
}
var active = /* @__PURE__ */ new Set();
var cancelled = /* @__PURE__ */ new Set();
var isCancelled = (id) => id !== void 0 && cancelled.has(id);
var callsInFlight = () => ({ active: active.size, cancelled: cancelled.size });
var CANCELLED_BEFORE_START = "request cancelled by the client before it started; nothing was signed or sent";
var runningWrite;
var runningWriteId = () => runningWrite;
var inFlight = 0;
function send(msg) {
  const line = JSON.stringify(msg, replacer);
  const id = msg?.id;
  const out = containsSecret(line) ? JSON.stringify({ jsonrpc: "2.0", id: id ?? null, error: { code: -32603, message: WITHHELD_MESSAGE } }) : line;
  process.stdout.write(out + "\n");
  flushAfterOutput(out);
  const m = msg;
  if ((m?.error || m?.result?.isError === true) && inFlight <= 1) flushAfterOutput();
}
function referenceFiles() {
  const dir = join(skillDir(), "references");
  if (!existsSync(dir)) return [];
  const out = [];
  const walk = (d, prefix) => {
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
async function handleMcpMessage(msg) {
  if (routeResponse(msg)) return void 0;
  const { id, method, params } = msg ?? {};
  const isRequest = id !== void 0 && id !== null;
  const ok = (result) => isRequest ? { jsonrpc: "2.0", id, result } : void 0;
  const fail = (code, message, data) => isRequest ? { jsonrpc: "2.0", id, error: { code, message, data } } : void 0;
  try {
    switch (method) {
      case "initialize": {
        const floor = nodeFloorProblem();
        if (floor) return fail(-32603, floor);
        const requested = params?.protocolVersion;
        const protocolVersion = PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0];
        noteClient(params, protocolVersion);
        return ok({
          protocolVersion,
          capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
          serverInfo: { name: "universal-profile", title: "Universal Profile (LUKSO) agent skill", version: VERSION },
          instructions: "Gives this agent its own Universal Profile (ERC725 smart account + LSP6 Key Manager) on LUKSO and any EVM chain. Start with up_doctor, then up_init. Read up://SKILL.md for the workflow and safety rules. Never ask for or reveal private keys."
        });
      }
      case "notifications/initialized":
        return void 0;
      case "notifications/cancelled":
        if (params?.requestId !== void 0 && active.has(params.requestId)) {
          cancelled.add(params.requestId);
          abandonRequests(params.requestId);
        }
        return void 0;
      case "ping":
        return ok({});
      case "tools/list":
        return ok({
          tools: allVerbs().map((v) => ({
            name: mcpToolName(v.name),
            title: v.name,
            description: `${v.summary}${v.description ? "\n\n" + v.description : ""}

risk: ${v.risk}`,
            inputSchema: inputSchema(v),
            annotations: mcpAnnotations(v)
          }))
        });
      case "tools/call": {
        const v = verbFromToolName(params?.name);
        if (!v) return fail(-32602, `unknown tool ${safeEcho(params?.name)}`);
        const tracked = isRequest && (typeof id === "string" || typeof id === "number") && !active.has(id);
        if (tracked) active.add(id);
        try {
          if (params?.arguments?.approval !== void 0) (await loadApproval()).parseApproval(String(params.arguments.approval));
          const args = coerceArgs(v, params?.arguments ?? {});
          const execute = async () => {
            if (isCancelled(id)) throw new UpError("BAD_ARGS", CANCELLED_BEFORE_START);
            const ctx = createContext({ flags: { json: true, dryRun: args["dry-run"] === true, yes: args.yes === true, chain: args.chain, profile: args.profile }, approval: args.approval, args });
            try {
              await preloadConfig(ctx);
              const ran = await (v.risk === "local" || v.risk === "read" ? v.run(ctx, args) : withLock(ctx.home, "write", async () => {
                await ctx.refreshConfig?.();
                if (isCancelled(id)) throw new UpError("BAD_ARGS", CANCELLED_BEFORE_START);
                runningWrite = id;
                try {
                  return await v.run(ctx, args);
                } finally {
                  runningWrite = void 0;
                }
              }));
              return withIssuedApprovals(await withExplanation(ctx, ran), ctx.issuedApprovals?.() ?? []);
            } catch (e) {
              throw await withFailureSay(ctx, asUpError(e));
            }
          };
          const r = v.risk === "local" || v.risk === "read" ? await execute() : await serialised(execute);
          const payload = redact({ ok: true, verb: v.name, data: r.data, media: r.media, warnings: r.warnings });
          const content = [{ type: "text", text: (r.text ? r.text + "\n\n" : "") + JSON.stringify(payload, replacer, 2) }];
          for (const m of r.media ?? []) {
            if (m.mimeType.startsWith("image/") && existsSync(m.path)) content.push({ type: "image", data: readFileSync(m.path).toString("base64"), mimeType: m.mimeType });
          }
          return ok({ content, structuredContent: JSON.parse(JSON.stringify(payload, replacer)), isError: false });
        } catch (e) {
          const err = asUpError(e);
          const payload = redact({ ok: false, verb: v.name, error: err.toJSON() });
          return ok({ content: [{ type: "text", text: JSON.stringify(payload, replacer, 2) }], structuredContent: JSON.parse(JSON.stringify(payload, replacer)), isError: true });
        } finally {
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
    return fail(-32603, safeEcho(e.message, 300));
  }
}
async function runMcpServer() {
  const approval = await loadApproval();
  if (process.env[approval.HOST_CONFIRM_ENV] === "1") approval.configureHostApproval(true, hostProvider(send, void 0, runningWriteId, isCancelled));
  process.env.UP_MCP_SERVER = "1";
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const pending = /* @__PURE__ */ new Set();
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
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
  await new Promise((resolve) => rl.on("close", resolve));
  abandonRequests();
  await Promise.allSettled([...pending]);
}
export {
  callsInFlight,
  handleMcpMessage,
  isCancelled,
  runMcpServer,
  runningWriteId
};

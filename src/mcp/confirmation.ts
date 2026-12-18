import { randomUUID } from "node:crypto";
import { containsSecret } from "../core/secret-guard.ts";

// The MCP host owns this channel. No tool parameter can supply the answer.
// Write calls are serialized, so there is at most one live confirmation.
export function confirmations(send: (message: unknown) => void, timeout = 90_000) {
  let supported = false;
  let active: { id: string; parent: string | number; finish(ok: boolean): void } | undefined;

  function cancel(parent?: string | number) {
    if (parent === undefined || parent === active?.parent) active?.finish(false);
  }

  return {
    initialize(version: string, modes: unknown) {
      cancel();
      supported = (version === "2025-11-25" || version === "2025-06-18") &&
        !!modes && typeof modes === "object" && !Array.isArray(modes) &&
        (Object.keys(modes).length === 0 || ("form" in modes && !!modes.form && typeof modes.form === "object"));
    },
    cancel,
    response(msg: any) {
      if (!active || msg?.method !== undefined || msg?.id !== active.id) return;
      active.finish(msg.jsonrpc === "2.0" && !msg.error && msg.result?.action === "accept" &&
        msg.result?.content?.approve === true);
    },
    ask(parent: string | number, message: string): Promise<boolean> {
      if (!supported || active || parent == null || containsSecret(message)) return Promise.resolve(false);
      return new Promise((resolve) => {
        const id = randomUUID();
        const timer = setTimeout(() => cancel(parent), timeout);
        active = { id, parent, finish(ok) { clearTimeout(timer); active = undefined; resolve(ok); } };
        send({ jsonrpc: "2.0", id, method: "elicitation/create", params: {
          message,
          requestedSchema: {
            type: "object", properties: { approve: { type: "boolean", title: "Approve this action once", default: false } },
            required: ["approve"],
          },
        } });
      });
    },
  };
}

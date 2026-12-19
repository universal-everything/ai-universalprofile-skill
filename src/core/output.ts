// Output rendering for the CLI. JSON (default when stdout is not a TTY or --json)
// is a single object: { ok, verb, data, text?, media?, warnings? } or
// { ok:false, error:{code,message,hint,details} }. Human mode prints text + media paths.
import type { ApprovalOffer, VerbContext, VerbResult } from "./types.ts";
import { toJson, redact } from "./json.ts";
import type { UpError } from "./errors.ts";
import { loadExplain } from "../explain/load.ts";

/** Adds `data.explain` (what the action does, or after a send what it did) when this run explained a decision. */
export async function withExplanation(ctx: VerbContext, r: VerbResult): Promise<VerbResult> {
  const x = ctx.explained?.();
  if (!x?.decisions.length) return r;
  try {
    return await (await loadExplain()).finishResult(ctx, r, x);
  } catch {
    return r;
  }
}

/** An error with a plain sentence for the human (`details.say`) where the skill has one; a failed allowed action is noted. */
export async function withFailureSay(ctx: VerbContext | undefined, e: UpError): Promise<UpError> {
  if (!ctx) return e;
  try {
    return await (await loadExplain()).finishError(ctx, e, ctx.explained?.());
  } catch {
    return e;
  }
}

/**
 * A --dry-run preview of an action that needs approval issued a code: the result carries it as `data.approval`
 * (the first one issued: the action itself; steps of a confirmed plan do not issue their own) and its sentence
 * ends the text, so "preview → show the human → they reply" works in one round.
 */
export function withIssuedApprovals(r: VerbResult, offers: ApprovalOffer[]): VerbResult {
  const offer = offers[0];
  if (!offer) return r;
  const data = r.data && typeof r.data === "object" && !Array.isArray(r.data) ? { ...(r.data as Record<string, unknown>), approval: offer } : { result: r.data, approval: offer };
  return { ...r, data, text: r.text ? `${r.text}\n\n${offer.say}` : r.text };
}

export function renderResult(verb: string, r: VerbResult, json: boolean): string {
  if (json) return toJson(redact({ ok: true, verb, data: r.data, text: r.text, media: r.media, warnings: r.warnings }));
  const lines: string[] = [];
  if (r.text) lines.push(r.text);
  else lines.push(toJson(redact(r.data)));
  for (const m of r.media ?? []) lines.push(`🖼  ${m.description}: ${m.path}`);
  for (const w of r.warnings ?? []) lines.push(`⚠️  ${w}`);
  return lines.join("\n");
}

export function renderError(verb: string | undefined, e: UpError, json: boolean): string {
  if (json) return toJson(redact({ ok: false, verb, error: e.toJSON() }));
  const lines = [`✗ ${e.code}: ${e.message}`];
  if (e.hint) lines.push(`→ ${e.hint}`);
  if (e.details !== undefined) lines.push(toJson(redact(e.details)));
  return lines.join("\n");
}

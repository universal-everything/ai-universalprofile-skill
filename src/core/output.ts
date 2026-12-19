// Output rendering for the CLI. JSON (default when stdout is not a TTY or --json)
// is a single object: { ok, verb, data, text?, media?, warnings? } or
// { ok:false, error:{code,message,hint,details} }. Human mode prints text + media paths.
import type { ApprovalOffer, VerbResult } from "./types.ts";
import { toJson, redact } from "./json.ts";
import type { UpError } from "./errors.ts";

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

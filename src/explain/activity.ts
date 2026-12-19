// "What did you do?" (UX review S1): the audit log as plain lines, per day or since a time, amounts in coin units.
// Pure: run.ts reads the file and hands the lines in.
//
// The audit log holds one line per allowed action (written when it was allowed, before it was sent) and, since
// 2.0.0, one line when it finished ("done") or failed. An action without a result line is reported as started, not
// as done: the log does not prove it finished.
import { formatUnits, plural } from "./format.ts";
import type { Words } from "./say.ts";

export interface AuditLine {
  at?: string;
  action?: string;
  /** done / failed (results), or a security event of a verb (e.g. x402). */
  event?: string;
  decision?: "policy" | "code" | "host";
  kind?: string;
  digest?: string;
  chainId?: number;
  /** The action in words (2.0.0 D1), e.g. "send 1 LYX from my profile to 0x12…78". */
  what?: string;
  severity?: string;
  txHash?: string;
  status?: string;
  code?: string;
  description?: string;
  effect?: string;
  totalValue?: string;
  usdc?: string;
  [k: string]: unknown;
}

export interface ActivityItem {
  at: string;
  /** What was done, as a sentence. */
  text: string;
  action: string;
  chain?: string;
  chainId?: number;
  /** on-my-own: inside the limits. approved: the human's code. allowed: the host's box. */
  how: "on-my-own" | "approved" | "allowed";
  status: "done" | "failed" | "started";
  severity?: string;
  txHash?: string;
}

export interface ActivityReport {
  since: string;
  until: string;
  count: number;
  onMyOwn: number;
  approved: number;
  failed: number;
  /** Coins sent in finished actions, per network, in coin units. */
  spent: { chainId: number; chain: string; amount: string }[];
  items: ActivityItem[];
  /** Security events in the period (e.g. x402 pay suspended). */
  events: { at: string; text: string }[];
  say: string;
}

const VERB_WORDS: Record<string, string> = {
  "exec send": "sent a transaction from the profile",
  "exec batch": "sent several calls from the profile",
  "exec relay": "sent a relayed call from the profile",
  "exec userop": "sent a gasless operation from the profile",
  "token transfer": "sent tokens",
  "token approve": "changed who may spend tokens",
  follow: "followed a profile",
  unfollow: "unfollowed a profile",
  "follow batch": "followed several profiles",
  "profile metadata set": "updated the profile's name, pictures or info",
  "account deploy": "created my profile on a network",
  "controller add": "added a controller to the profile",
  "controller edit": "changed a controller's permissions",
  "controller remove": "removed a controller from the profile",
  "sign message": "signed a message",
  "sign typed-data": "signed structured data",
  "x402 pay": "paid for web content",
  "policy set": "changed my limits",
  "policy preset": "changed how much I may do on my own",
  "config set": "changed a setting",
  "backup export": "wrote a backup of my account",
  "key backup": "wrote a backup of my key",
  "backup import": "restored from a backup",
  "contract call": "called a contract",
};

const past = (what: string): string => {
  // "send 1 LYX …" → "sent 1 LYX …": the stored phrase completes "I'd like to …"
  const irregular: Record<string, string> = { send: "sent", pay: "paid", make: "made", take: "took", let: "let", write: "wrote", run: "ran", "re-write": "re-wrote", give: "gave", read: "read", put: "put", set: "set", go: "went" };
  const m = /^([a-z-]+)(.*)$/s.exec(what);
  if (!m) return what;
  const v = m[1];
  const done = irregular[v] ?? (v.endsWith("e") ? `${v}d` : /[^aeiou]y$/.test(v) ? `${v.slice(0, -1)}ied` : /^(stop|plan|drop)$/.test(v) ? `${v}${v.slice(-1)}ed` : `${v}ed`);
  return `${done}${m[2]}`;
};

/** The start of a period: "today", "yesterday", "<n>h", "<n>d", a date (YYYY-MM-DD) or an ISO time. UTC. */
export function parseSince(input: string | undefined, now = Date.now()): { since: number; until: number } {
  const day = (ms: number) => Date.parse(new Date(ms).toISOString().slice(0, 10));
  const v = (input ?? "today").trim().toLowerCase();
  if (v === "today" || v === "") return { since: day(now), until: now };
  if (v === "yesterday") return { since: day(now) - 86_400_000, until: day(now) };
  const rel = /^(\d{1,4})\s*(h|d|w)$/.exec(v);
  if (rel) return { since: now - Number(rel[1]) * (rel[2] === "h" ? 3_600_000 : rel[2] === "d" ? 86_400_000 : 7 * 86_400_000), until: now };
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return { since: Date.parse(v), until: Math.min(now, Date.parse(v) + 86_400_000) };
  const t = Date.parse(input!);
  if (Number.isNaN(t)) throw new Error(`cannot read "${input}" as a time: use today, yesterday, 24h, 7d, a date (2026-12-19) or an ISO time`);
  return { since: t, until: now };
}

export function buildActivity(lines: AuditLine[], period: { since: number; until: number }, w: Words, now = Date.now()): ActivityReport {
  const inPeriod = (l: AuditLine) => {
    const t = Date.parse(String(l.at ?? ""));
    return !Number.isNaN(t) && t >= period.since && t <= period.until;
  };
  // results by digest, in order: each decision takes the first result after it that no earlier decision took
  const results = lines.map((l, i) => ({ l, i })).filter(({ l }) => (l.event === "done" || l.event === "failed") && typeof l.digest === "string");
  const taken = new Set<number>();
  const items: ActivityItem[] = [];
  const events: ActivityReport["events"] = [];
  const spent = new Map<number, bigint>();
  lines.forEach((l, i) => {
    if (!inPeriod(l)) return;
    if (l.decision && l.action) {
      const r = results.find((x) => x.i > i && x.l.digest === l.digest && !taken.has(x.i));
      if (r) taken.add(r.i);
      const status: ActivityItem["status"] = r ? (r.l.event === "done" ? "done" : "failed") : "started";
      const chain = typeof l.chainId === "number" ? w.chain(l.chainId) : undefined;
      const said = typeof l.what === "string" && l.what ? past(l.what) : typeof l.usdc === "string" && l.action === "x402 pay" ? `paid $${l.usdc} for web content` : VERB_WORDS[l.action.replace(/ \([^)]*\)$/, "")] ?? `ran "${l.action}"`;
      const how: ActivityItem["how"] = l.decision === "policy" ? "on-my-own" : l.decision === "code" ? "approved" : "allowed";
      const text = `${said[0].toUpperCase()}${said.slice(1)}${chain && !said.includes(chain) ? ` on ${chain}` : ""}`;
      items.push({ at: String(l.at), text, action: l.action, ...(chain ? { chain, chainId: l.chainId } : {}), how, status, ...(typeof l.severity === "string" ? { severity: l.severity } : {}), ...(r && typeof r.l.txHash === "string" ? { txHash: r.l.txHash } : {}) });
      if (status === "done" && typeof l.chainId === "number" && typeof l.totalValue === "string" && /^\d+$/.test(l.totalValue) && l.totalValue !== "0") spent.set(l.chainId, (spent.get(l.chainId) ?? 0n) + BigInt(l.totalValue));
    } else if (l.event && l.event !== "done" && l.event !== "failed") {
      events.push({ at: String(l.at), text: l.code === "AGENT_SECRET_IN_PAID_CONTENT" ? "Stopped paying for web content: something I paid for contained my own key." : `Security note from "${l.action ?? "the skill"}": ${String(l.code ?? l.event).toLowerCase().replace(/_/g, " ")}.` });
    }
  });
  const done = items.filter((x) => x.status !== "failed");
  const onMyOwn = done.filter((x) => x.how === "on-my-own").length;
  const approved = done.length - onMyOwn;
  const failed = items.length - done.length;
  const spentList = [...spent].map(([chainId, wei]) => ({ chainId, chain: w.chain(chainId), amount: `${formatUnits(wei, 18).text} ${w.symbol(chainId)}` }));
  const when = (iso: string) => iso.slice(11, 16);
  const mark = (x: ActivityItem) => (x.status === "failed" ? " (didn't go through)" : x.status === "started" ? " (started; I have no record that it finished)" : "");
  const howWords = (x: ActivityItem) => (x.how === "on-my-own" ? "" : x.how === "approved" ? " (you approved it)" : " (you allowed it)");
  const sinceDay = new Date(period.since).toISOString().slice(0, 10);
  const untilDay = new Date(period.until).toISOString().slice(0, 10);
  const span = sinceDay === untilDay ? (sinceDay === new Date(now).toISOString().slice(0, 10) ? "today" : `on ${sinceDay}`) : `since ${sinceDay}`;
  const head = !items.length
    ? `I did nothing that changes anything ${span}.`
    : `Here's what I did ${span}: ${plural(done.length, "thing")}${done.length ? ` (${onMyOwn} on my own inside my limits, ${approved} you approved)` : ""}${failed ? `, and ${plural(failed, "attempt")} that didn't go through` : ""}.`;
  const multiDay = sinceDay !== untilDay;
  const body = items.slice(-30).map((x) => `- ${multiDay ? `${x.at.slice(0, 10)} ` : ""}${when(x.at)} ${x.text}${howWords(x)}${mark(x)}`);
  const total = spentList.length ? [`In total I sent ${spentList.map((x) => `${x.amount} on ${x.chain}`).join(", ")}.`] : [];
  const notes = events.map((e) => `⚠️ ${e.at.slice(0, 16).replace("T", " ")} ${e.text}`);
  const more = items.length > 30 ? [`(${items.length - 30} earlier ones are in the list, not shown here.)`] : [];
  return {
    since: new Date(period.since).toISOString(), until: new Date(period.until).toISOString(), count: items.length, onMyOwn, approved, failed, spent: spentList, items, events,
    say: [head, ...more, ...body, ...total, ...notes, ...(items.length ? ["Times are UTC."] : [])].join("\n"),
  };
}

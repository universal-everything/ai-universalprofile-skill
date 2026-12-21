// "What did you do?" (UX review S1): the audit log as plain lines, per day or since a time, amounts in coin units.
// Pure: run.ts reads the file and hands the lines in.
//
// The audit log holds one line per allowed action (written when it was allowed, before it was sent) and, since
// 2.0.0, one line when it finished ("done") or failed. An action without a result line is reported as started, not
// as done: the log does not prove it finished.
import { approx, formatUnits, plural } from "./format.ts";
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
  const irregular: Record<string, string> = { send: "sent", pay: "paid", make: "made", take: "took", let: "let", write: "wrote", run: "ran", "re-write": "re-wrote", give: "gave", read: "read", put: "put", set: "set", go: "went", withdraw: "withdrew", do: "did", get: "got", keep: "kept", lose: "lost", spend: "spent", hold: "held" };
  const m = /^([a-z-]+)(.*)$/s.exec(what);
  if (!m) return what;
  const v = m[1];
  const done = irregular[v] ?? (v.endsWith("e") ? `${v}d` : /[^aeiou]y$/.test(v) ? `${v.slice(0, -1)}ied` : /^(stop|plan|drop)$/.test(v) ? `${v}${v.slice(-1)}ed` : `${v}ed`);
  return `${done}${m[2]}`;
};

export interface Period {
  since: number;
  until: number;
  /** One whole UTC day (yesterday, a date): `until` is the next midnight and belongs to the next day. */
  wholeDay?: boolean;
}

/** The start of a period: "today", "yesterday", "<n>h", "<n>d", a date (YYYY-MM-DD) or an ISO time. UTC. */
export function parseSince(input: string | undefined, now = Date.now()): Period {
  const day = (ms: number) => Date.parse(new Date(ms).toISOString().slice(0, 10));
  const v = (input ?? "today").trim().toLowerCase();
  if (v === "today" || v === "") return { since: day(now), until: now };
  if (v === "yesterday") return { since: day(now) - 86_400_000, until: day(now), wholeDay: true };
  const rel = /^(\d{1,4})\s*(h|d|w)$/.exec(v);
  if (rel) return { since: now - Number(rel[1]) * (rel[2] === "h" ? 3_600_000 : rel[2] === "d" ? 86_400_000 : 7 * 86_400_000), until: now };
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const start = Date.parse(v);
    if (Number.isNaN(start)) throw new Error(`cannot read "${input}" as a date`);
    // a day that is over ends at the next midnight (which is not part of it); today's ends now
    return start + 86_400_000 <= now ? { since: start, until: start + 86_400_000, wholeDay: true } : { since: start, until: now };
  }
  const t = Date.parse(input!);
  if (Number.isNaN(t)) throw new Error(`cannot read "${input}" as a time: use today, yesterday, 24h, 7d, a date (2026-12-19) or an ISO time`);
  return { since: t, until: now };
}

/** Coins a finished action sent, from its audit line: the transports' total, a gasless operation's, a gas-deposit top-up from the key. */
function sentWei(l: AuditLine): bigint {
  const digits = (v: unknown): v is string => typeof v === "string" && /^\d{1,78}$/.test(v);
  if (digits(l.totalValue)) return BigInt(l.totalValue);
  const decoded = (l.decoded as { totalValue?: unknown } | undefined)?.totalValue;
  if (digits(decoded)) return BigInt(decoded);
  const verb = String(l.action ?? "");
  if (verb === "account 4337 deposit" && digits(l.amount)) return BigInt(l.amount);
  const deposit = (l.deposit as { amount?: unknown } | undefined)?.amount;
  if (verb === "account 4337 enable" && digits(deposit)) return BigInt(deposit);
  return 0n;
}

export function buildActivity(lines: AuditLine[], period: Period, w: Words, now = Date.now()): ActivityReport {
  const inPeriod = (l: AuditLine) => {
    const t = Date.parse(String(l.at ?? ""));
    // midnight belongs to the day that starts with it: the end of a whole day is not part of that day
    return !Number.isNaN(t) && t >= period.since && (period.wholeDay ? t < period.until : t <= period.until);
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
      // a setting saved on this computer (no transaction) is done when its line is written
      const status: ActivityItem["status"] = r ? (r.l.event === "done" ? "done" : "failed") : l.local === true ? "done" : "started";
      const chain = typeof l.chainId === "number" ? w.chain(l.chainId) : undefined;
      const said = typeof l.what === "string" && l.what ? past(l.what) : typeof l.usdc === "string" && l.action === "x402 pay" ? `paid $${l.usdc} for web content` : VERB_WORDS[l.action.replace(/ \([^)]*\)$/, "")] ?? `ran "${l.action}"`;
      const how: ActivityItem["how"] = l.decision === "policy" ? "on-my-own" : l.decision === "code" ? "approved" : "allowed";
      const text = `${said[0].toUpperCase()}${said.slice(1)}${chain && !said.includes(chain) ? ` on ${chain}` : ""}`;
      items.push({ at: String(l.at), text, action: l.action, ...(chain ? { chain, chainId: l.chainId } : {}), how, status, ...(typeof l.severity === "string" ? { severity: l.severity } : {}), ...(r && typeof r.l.txHash === "string" ? { txHash: r.l.txHash } : {}) });
      const wei = status === "done" && typeof l.chainId === "number" ? sentWei(l) : 0n;
      if (wei > 0n) spent.set(l.chainId as number, (spent.get(l.chainId as number) ?? 0n) + wei);
    } else if (l.event && l.event !== "done" && l.event !== "failed") {
      events.push({ at: String(l.at), text: l.code === "AGENT_SECRET_IN_PAID_CONTENT" ? "Stopped paying for web content: something I paid for contained my own key." : `Security note from "${l.action ?? "the skill"}": ${String(l.code ?? l.event).toLowerCase().replace(/_/g, " ")}.` });
    }
  });
  const done = items.filter((x) => x.status !== "failed");
  const onMyOwn = done.filter((x) => x.how === "on-my-own").length;
  const approved = done.length - onMyOwn;
  const failed = items.length - done.length;
  const spentList = [...spent].map(([chainId, wei]) => ({ chainId, chain: w.chain(chainId), amount: `${approx(formatUnits(wei, 18))} ${w.symbol(chainId)}` }));
  const when = (iso: string) => iso.slice(11, 16);
  const mark = (x: ActivityItem) => (x.status === "failed" ? " (didn't go through)" : x.status === "started" ? " (started; I have no record that it finished)" : "");
  const howWords = (x: ActivityItem) => (x.how === "on-my-own" ? "" : x.how === "approved" ? " (you approved it)" : " (you allowed it)");
  const sinceDay = new Date(period.since).toISOString().slice(0, 10);
  // the last moment that belongs to the period names its last day (a whole day ends just before the next midnight)
  const untilDay = new Date(period.wholeDay ? period.until - 1 : period.until).toISOString().slice(0, 10);
  const today = new Date(now).toISOString().slice(0, 10);
  const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  const span = sinceDay === untilDay ? (sinceDay === today ? "today" : sinceDay === yesterday && period.wholeDay ? `yesterday (${sinceDay})` : `on ${sinceDay}`) : `since ${sinceDay}`;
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

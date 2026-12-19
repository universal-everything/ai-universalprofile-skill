// "What did you do today?" (UX review S1): the audit log as plain lines (src/explain/activity.ts, the `activity` verb).
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "../../../src/verbs/index.ts";
import { coerceArgs, getVerb } from "../../../src/core/verbs.ts";
import { buildActivity, parseSince, type AuditLine } from "../../../src/explain/activity.ts";
import type { Words } from "../../../src/explain/say.ts";
import { testContext } from "../../support/context.ts";

const words: Words = { chain: (id) => (String(id) === "42" ? "LUKSO" : `network ${id}`), symbol: () => "LYX" };
const day = "2026-12-19";
const at = (hm: string) => `${day}T${hm}:00.000Z`;
const period = { since: Date.parse(`${day}T00:00:00Z`), until: Date.parse(`${day}T23:59:59Z`) };
const lines: AuditLine[] = [
  { at: "2026-12-18T22:00:00.000Z", action: "follow", decision: "policy", kind: "action", digest: "00", chainId: 42, what: "follow 0x1111…1111" },
  { at: at("09:00"), action: "exec send", what: "send 1 LYX from my profile to 0x1234…5678 (Marie)", severity: "routine", totalValue: "1000000000000000000", decision: "policy", kind: "action", digest: "aa", chainId: 42 },
  { at: at("09:00"), action: "exec send", event: "done", digest: "aa", chainId: 42, txHash: "0xabc" },
  { at: at("10:30"), action: "controller add", what: "add 0x1000…0044 as a controller of my profile with Sign", severity: "caution", decision: "code", kind: "action", digest: "bb", chainId: 42 },
  { at: at("10:31"), action: "controller add", event: "done", digest: "bb", chainId: 42 },
  { at: at("11:00"), action: "exec send", what: "send 2 LYX from my profile to 0x1234…5678 (Marie)", totalValue: "2000000000000000000", decision: "policy", kind: "action", digest: "cc", chainId: 42 },
  { at: at("11:00"), action: "exec send", event: "failed", digest: "cc", chainId: 42, code: "TX_FAILED" },
  { at: at("12:00"), action: "token transfer", description: "LSP7 transfer", decision: "host", kind: "action", digest: "dd", chainId: 42 },
  { at: at("13:00"), action: "x402 pay", event: "suspended", code: "AGENT_SECRET_IN_PAID_CONTENT", chainId: 8453 },
  { at: at("14:00"), action: "exec send", what: "send 1 LYX from my profile to 0x1234…5678 (Marie)", totalValue: "1000000000000000000", decision: "policy", kind: "action", digest: "aa", chainId: 42 },
];

describe("the activity summary", () => {
  const LATER = Date.parse("2026-12-25T08:00:00Z"); // the report is read on another day: the period is named by its date
  const r = buildActivity(lines, period, words, LATER);
  it("one item per allowed action of the period: what, where, how it was allowed, whether it finished", () => {
    expect(r.items.map((x) => [x.at.slice(11, 16), x.text, x.how, x.status])).toEqual([
      ["09:00", "Sent 1 LYX from my profile to 0x1234…5678 (Marie) on LUKSO", "on-my-own", "done"],
      ["10:30", "Added 0x1000…0044 as a controller of my profile with Sign on LUKSO", "approved", "done"],
      ["11:00", "Sent 2 LYX from my profile to 0x1234…5678 (Marie) on LUKSO", "on-my-own", "failed"],
      ["12:00", "Sent tokens on LUKSO", "allowed", "started"],
      // the same action again (same digest): the earlier result line belongs to the earlier run, so this one is only started
      ["14:00", "Sent 1 LYX from my profile to 0x1234…5678 (Marie) on LUKSO", "on-my-own", "started"],
    ]);
    expect(r).toMatchObject({ count: 5, onMyOwn: 2, approved: 2, failed: 1 });
    expect(r.items[0].txHash).toBe("0xabc");
  });
  it("amounts are in coin units; only what finished is counted as sent", () => {
    expect(r.spent).toEqual([{ chainId: 42, chain: "LUKSO", amount: "1 LYX" }]);
  });
  it("the ready text: counts, a line per action, what did not go through, security notes; no wei, no field names", () => {
    expect(r.say.split("\n")).toEqual([
      "Here's what I did on 2026-12-19: 4 things (2 on my own inside my limits, 2 you approved), and 1 attempt that didn't go through.",
      "- 09:00 Sent 1 LYX from my profile to 0x1234…5678 (Marie) on LUKSO",
      "- 10:30 Added 0x1000…0044 as a controller of my profile with Sign on LUKSO (you approved it)",
      "- 11:00 Sent 2 LYX from my profile to 0x1234…5678 (Marie) on LUKSO (didn't go through)",
      "- 12:00 Sent tokens on LUKSO (you allowed it) (started; I have no record that it finished)",
      "- 14:00 Sent 1 LYX from my profile to 0x1234…5678 (Marie) on LUKSO (started; I have no record that it finished)",
      "In total I sent 1 LYX on LUKSO.",
      "⚠️ 2026-12-19 13:00 Stopped paying for web content: something I paid for contained my own key.",
      "Times are UTC.",
    ]);
    expect(r.say).not.toMatch(/\bwei\b|digest|decision|totalValue/);
  });
  it("a day without actions says so", () => {
    expect(buildActivity(lines, { since: Date.parse("2026-12-10T00:00:00Z"), until: Date.parse("2026-12-10T23:59:59Z") }, words, LATER).say).toBe("I did nothing that changes anything on 2026-12-10.");
    expect(buildActivity(lines, period, words, Date.parse("2026-12-19T20:00:00Z")).say).toMatch(/^Here's what I did today: 4 things/);
  });
  it("periods: today, yesterday, hours, days, a date, an ISO time", () => {
    const now = Date.parse("2026-12-19T15:30:00Z");
    expect(parseSince(undefined, now)).toEqual({ since: Date.parse("2026-12-19T00:00:00Z"), until: now });
    // a whole day that is over ends at the next midnight, which is not part of it (review D1, L2)
    expect(parseSince("yesterday", now)).toEqual({ since: Date.parse("2026-12-18T00:00:00Z"), until: Date.parse("2026-12-19T00:00:00Z"), wholeDay: true });
    expect(parseSince("24h", now).since).toBe(now - 86_400_000);
    expect(parseSince("7d", now).since).toBe(now - 7 * 86_400_000);
    expect(parseSince("2026-12-01", now)).toEqual({ since: Date.parse("2026-12-01T00:00:00Z"), until: Date.parse("2026-12-02T00:00:00Z"), wholeDay: true });
    expect(parseSince("2026-12-19T12:00:00Z", now).since).toBe(Date.parse("2026-12-19T12:00:00Z"));
    expect(() => parseSince("last week", now)).toThrow(/cannot read "last week" as a time/);
  });
});

describe("up activity", () => {
  it("reads the audit log of the state folder; a damaged line is left out and reported", async () => {
    const home = mkdtempSync(join(tmpdir(), "up-activity-"));
    writeFileSync(join(home, "audit.log"), lines.map((l) => JSON.stringify(l)).join("\n") + "\nnot json\n");
    const v = getVerb("activity")!;
    const r: any = await v.run(testContext(home), coerceArgs(v, { day }));
    expect(r.data.count).toBe(5);
    expect(r.text).toBe(r.data.say);
    expect(r.warnings).toEqual(["1 line(s) of the audit log could not be read and are left out"]);
    expect(v.risk).toBe("local");
    await expect(v.run(testContext(home), coerceArgs(v, { since: "whenever" }))).rejects.toMatchObject({ code: "BAD_ARGS" });
    const empty: any = await v.run(testContext(mkdtempSync(join(tmpdir(), "up-activity-"))), coerceArgs(v, {}));
    expect(empty.data.count).toBe(0);
  });
});

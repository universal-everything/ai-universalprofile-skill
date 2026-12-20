// Plan WP2 "Initial policy" (F3, D1, F15): the first policy.json (the Own-account limits, money 0) is written only by
// init in a brand-new state folder, with an exclusive create. It names no level before the human has picked a path
// (UX review S5); once the agent's own profile exists, account deploy names it Own account, with the same limits.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import "../../../src/verbs/index.ts";
import { createTestContext } from "../../support/context.ts";
import { coerceArgs, getVerb } from "../../../src/core/verbs.ts";
import { paths } from "../../../src/core/home.ts";
import { DEFAULT_POLICY, INITIAL_POLICY, UNCHOSEN_POLICY, chooseOwnAccount, levelUnchosen, loadPolicy, writeInitialPolicy } from "../../../src/core/policy.ts";
import { policyFromFile } from "../../../src/verbs/autonomy-run.ts";
import { setBackendsForTests } from "../../../src/signer/index.ts";
import { resetMemoryBackend } from "../../../src/signer/memory.ts";
import { tempHome } from "../signer/helpers.ts";

describe("initial policy: only init in a brand-new state folder writes it", () => {
  let home: Awaited<ReturnType<typeof tempHome>>;
  const saved = { home: process.env.UP_HOME, eph: process.env.UP_TEST_EPHEMERAL_KEY };
  beforeEach(async () => {
    home = await tempHome();
    process.env.UP_HOME = home.dir;
    process.env.UP_TEST_EPHEMERAL_KEY = "1";
    resetMemoryBackend();
  });
  afterEach(async () => {
    setBackendsForTests();
    for (const [k, v] of [["UP_HOME", saved.home], ["UP_TEST_EPHEMERAL_KEY", saved.eph]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await home.cleanup();
  });
  // `init --backend memory` is a store the agent picks: the human's KEYSTORE code (2.0.0, WP4 F5), issued and used
  // through the real code path by the test context
  const ctx = () => createTestContext({ home: home.dir, flags: { json: true, dryRun: false, yes: false, approval: "keep the key in the test store" } });
  const run = async (name: string, raw: Record<string, unknown> = {}): Promise<any> => getVerb(name)!.run(ctx(), coerceArgs(getVerb(name)!, raw));
  const file = () => paths.policy(home.dir);

  it("init in a brand-new folder writes the first limits (money 0) once, with no level yet (S5); a re-run and onboarding leave it byte-identical", async () => {
    const r = await run("init", { backend: "memory" });
    expect(r.data).toMatchObject({ created: true, policy: { written: true, level: null } });
    expect(r.data.policy.note).toMatch(/no level yet/);
    const text = readFileSync(file(), "utf8");
    // the Own-account limits, but the file does not say Own account before the human has picked a path
    expect(JSON.parse(text)).toEqual(UNCHOSEN_POLICY);
    expect(UNCHOSEN_POLICY).toEqual({ ...INITIAL_POLICY, level: "custom" });
    expect(text).not.toMatch(/own-account/);
    expect(levelUnchosen(text)).toBe(true);
    expect(INITIAL_POLICY).toMatchObject({ level: "own-account", maxValuePerTx: { "*": "0" }, maxValuePerDay: { "*": "0" }, tokenBudgets: {}, maxTxPerDay: 50, allowAdmin: false });
    expect(await loadPolicy(home.dir)).toEqual(UNCHOSEN_POLICY);
    const again = await run("init", { backend: "memory" });
    expect(again.data.created).toBe(false);
    expect(again.data.policy).toBeUndefined();
    await run("onboarding options");
    expect(readFileSync(file(), "utf8")).toBe(text);
    // what the human is told meanwhile: no level, the limits that hold, and nothing about "this profile is mine"
    const show = await run("autonomy show", { offline: true });
    expect(show.data).toMatchObject({ level: "custom", levelChosen: false, levelName: "not chosen yet" });
    expect(show.data.say).toMatch(/^No level is set for me yet: that happens once my profile exists or you pick one\. Until then, on my own I may do up to 50 actions a day, spend no coins without asking you/);
    expect(show.data.say).not.toMatch(/Own account|Custom|set by hand/);
    expect((await run("doctor", { offline: true })).data.checks.find((c: any) => c.name === "policy").detail).toMatch(/^level not chosen yet/);
  });

  it("the agent's own profile exists (account deploy): the untouched first file is named Own account, with the same limits; any other file is left alone", async () => {
    await run("init", { backend: "memory" });
    const before = JSON.parse(readFileSync(file(), "utf8"));
    expect(await chooseOwnAccount(home.dir)).toBe(true);
    const after = JSON.parse(readFileSync(file(), "utf8"));
    expect(after).toEqual(INITIAL_POLICY);
    expect({ ...after, level: before.level }).toEqual(before); // nothing but the level's name changed
    expect((await run("autonomy show", { offline: true })).data).toMatchObject({ level: "own-account", levelChosen: true, levelName: "Own account" });
    // a second time, a file a human changed, a level a human chose, a 1.x folder without a file: never touched
    expect(await chooseOwnAccount(home.dir)).toBe(false);
    for (const other of [{ ...UNCHOSEN_POLICY, maxTxPerDay: 49 }, { ...INITIAL_POLICY, level: "ask-me", maxTxPerDay: 0 }, { ...UNCHOSEN_POLICY, maxValuePerDay: { "*": "1" } }]) {
      const text = JSON.stringify(other, null, 2) + "\n";
      writeFileSync(file(), text);
      expect(await chooseOwnAccount(home.dir)).toBe(false);
      expect(readFileSync(file(), "utf8")).toBe(text);
    }
    rmSync(file());
    expect(await chooseOwnAccount(home.dir)).toBe(false);
    expect(existsSync(file())).toBe(false);
    // only account deploy calls it
    const src = join(import.meta.dirname, "..", "..", "..", "src");
    expect(readFileSync(join(src, "lsp", "verbs-account.ts"), "utf8").match(/chooseOwnAccount\(/g)).toHaveLength(1);
  });

  it("a refused KEYSTORE code (a store the agent picks) writes no policy.json and makes no key", async () => {
    const refused = createTestContext({ home: home.dir, flags: { json: true, dryRun: false, yes: false } });
    await expect(getVerb("init")!.run(refused, coerceArgs(getVerb("init")!, { backend: "memory" }))).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    expect(existsSync(file())).toBe(false);
    expect(existsSync(paths.config(home.dir)) && JSON.parse(readFileSync(paths.config(home.dir), "utf8")).controller).toBeFalsy();
  });

  it("an existing Look, Ask me, Budget or custom file is byte-identical after init", async () => {
    for (const level of ["look", "ask-me", "budget", "custom"]) {
      resetMemoryBackend();
      const h = await tempHome();
      process.env.UP_HOME = h.dir;
      const text = JSON.stringify({ ...INITIAL_POLICY, level, maxTxPerDay: level === "look" || level === "ask-me" ? 0 : 7 }, null, 1) + "\n";
      writeFileSync(paths.policy(h.dir), text);
      const r = await getVerb("init")!.run(createTestContext({ home: h.dir, flags: { json: true, dryRun: false, yes: false, approval: "keep the key in the test store" } }), coerceArgs(getVerb("init")!, { backend: "memory" }));
      expect((r.data as any).created).toBe(true);
      expect((r.data as any).policy).toBeUndefined();
      expect(readFileSync(paths.policy(h.dir), "utf8"), level).toBe(text);
      await h.cleanup();
    }
  });

  it("an existing 1.x folder without policy.json (a controller in config.json) runs on the converted 1.x defaults and gets no file", async () => {
    writeFileSync(paths.config(home.dir), JSON.stringify({ version: 1, controller: { address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", backend: "memory", createdAt: "x" } }), { mode: 0o600 });
    const r = await run("init", { backend: "memory" });
    expect(r.data.created).toBe(false);
    expect(existsSync(file())).toBe(false);
    expect(await loadPolicy(home.dir)).toEqual(policyFromFile(DEFAULT_POLICY));
    expect((await loadPolicy(home.dir)).level).toBe("custom");
  });

  it("a dry run writes nothing; the exclusive create never replaces a file written meanwhile", async () => {
    await getVerb("init")!.run(createTestContext({ home: home.dir, flags: { json: true, dryRun: true, yes: false } }), coerceArgs(getVerb("init")!, { backend: "memory" }));
    expect(existsSync(file())).toBe(false);
    writeFileSync(file(), "{\"version\":2,\"level\":\"look\"}\n");
    expect(await writeInitialPolicy(home.dir)).toBe(false);
    expect(readFileSync(file(), "utf8")).toBe("{\"version\":2,\"level\":\"look\"}\n");
  });

  it("no source file other than core/policy.ts writes policy.json (profile create, profile join and onboarding never do)", () => {
    const src = join(import.meta.dirname, "..", "..", "..", "src");
    const hits: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, f.name);
        if (f.isDirectory()) walk(p);
        else if (f.name.endsWith(".ts") && /savePolicy\(|writeInitialPolicy\(|write\w*\(paths\.policy\(/.test(readFileSync(p, "utf8"))) hits.push(p.slice(src.length + 1).split("\\").join("/"));
      }
    };
    walk(src);
    // core/policy.ts defines them; init writes the first file; policy set / policy preset (coded) replace it
    expect(hits.sort()).toEqual(["core/policy.ts", "signer/verbs.ts", "verbs/autonomy-run.ts"]);
  });
});

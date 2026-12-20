// Review D2, finding 2: `account deploy` names the first limits "Own account" (core/policy.ts chooseOwnAccount) only
// after a deployment this very call sent and saw confirmed, of a profile whose first controller is the key in use,
// and which is the profile this folder acts for. Never in a dry run, never for a profile that was already there
// (anyone's), never for another controller's profile, never after a failed or refused deployment: in each of those
// no level is named and policy.json stays byte for byte what it was.
import { beforeAll, describe, expect, it } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEther, type Address, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { getHarness, type Harness } from "./harness.ts";
import { testContext, testSigner } from "../support/context.ts";
import { runVerb as run } from "../support/mock-relayer.ts";
import "../../src/lsp/verbs.ts";
import "../../src/verbs/index.ts";
import type { Signer } from "../../src/core/types.ts";
import { paths } from "../../src/core/home.ts";
import { INITIAL_POLICY, UNCHOSEN_POLICY, levelUnchosen, writeInitialPolicy } from "../../src/core/policy.ts";

let h: Harness;
const salt = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;

/** A brand-new state folder as `init` leaves it: the first limits, no level named yet. */
async function freshHome(funded = true): Promise<{ home: string; signer: Signer; before: string }> {
  const signer = testSigner(generatePrivateKey());
  if (funded) await h.fund(signer.address, parseEther("10"));
  const home = h.newHome();
  expect(await writeInitialPolicy(home)).toBe(true);
  const before = readFileSync(paths.policy(home), "utf8");
  expect(levelUnchosen(before)).toBe(true);
  return { home, signer, before };
}
const policyText = (home: string) => readFileSync(paths.policy(home), "utf8");
const config = (home: string) => JSON.parse(readFileSync(join(home, "config.json"), "utf8"));
/** No level is named: the file is untouched, and the human is still told "no level yet". */
async function expectNoLevel(x: { home: string; signer: Signer; before: string }, why: string) {
  expect(policyText(x.home), why).toBe(x.before);
  expect(JSON.parse(policyText(x.home)), why).toEqual(UNCHOSEN_POLICY);
  const show = await run(testContext(x.home, x.signer), "autonomy show", { offline: true });
  expect(show.data, why).toMatchObject({ level: "custom", levelChosen: false, levelName: "not chosen yet" });
}

beforeAll(async () => {
  h = await getHarness();
}, 120_000);

describe("account deploy names Own account only for a fresh deployment of the agent's own profile", () => {
  let a: Awaited<ReturnType<typeof freshHome>>;
  let profileA: Address;
  let txA: Hex;

  it("a dry run names no level and writes no settings", async () => {
    a = await freshHome();
    const cfg = readFileSync(join(a.home, "config.json"), "utf8");
    const r = await run(testContext(a.home, a.signer, { dryRun: true }), "account deploy", { salt: salt(1) });
    expect(r.data.status).toBe("dry-run");
    expect(r.data.manifestSaved).toBe(false);
    await expectNoLevel(a, "dry run");
    expect(readFileSync(join(a.home, "config.json"), "utf8")).toBe(cfg);
    expect(config(a.home).defaultProfile).toBeUndefined();
  });

  it("a deployment that fails for lack of gas, and one the human did not allow, name no level", async () => {
    const poor = await freshHome(false);
    const failed = await run(testContext(poor.home, poor.signer), "account deploy", { salt: salt(2) }).catch((e) => e);
    expect(failed).toMatchObject({ code: "TX_FAILED", details: { reason: "needs-gas" } });
    await expectNoLevel(poor, "needs gas");
    expect(config(poor.home).defaultProfile).toBeUndefined();
    // above the limits (the day's actions used up by a policy the human set would be another file; here: no --yes)
    const refused = await run(testContext(a.home, a.signer, { yes: false }), "account deploy", { salt: salt(1) }).catch((e) => e);
    expect(refused).toMatchObject({ code: "CONSENT_REQUIRED" });
    await expectNoLevel(a, "refused");
    expect(config(a.home).defaultProfile).toBeUndefined();
  });

  it("the agent's own profile, deployed now by its own key: the first limits are named Own account (same limits)", async () => {
    const r = await run(testContext(a.home, a.signer), "account deploy", { salt: salt(1) });
    expect(r.data.status).toBe("deployed");
    expect(r.data.manifestSaved).toBe(true);
    profileA = r.data.profile;
    txA = r.data.txHash;
    expect(config(a.home).defaultProfile).toBe(profileA);
    const after = JSON.parse(policyText(a.home));
    expect(after).toEqual(INITIAL_POLICY);
    expect({ ...after, level: "custom" }).toEqual(JSON.parse(a.before));
    const show = await run(testContext(a.home, a.signer), "autonomy show", { offline: true });
    expect(show.data).toMatchObject({ level: "own-account", levelChosen: true, levelName: "Own account" });
  });

  it("a profile that is already there (someone else's, public data is enough to name it): no level, in a dry run and in a real run", async () => {
    const b = await freshHome();
    const args = { salt: salt(1), controller: a.signer.address, "creation-tx": txA };
    const cfg = readFileSync(join(b.home, "config.json"), "utf8");
    const dry = await run(testContext(b.home, b.signer, { dryRun: true }), "account deploy", args);
    // a dry run saves no manifest, and says so, also for a profile that is already there (review D2 re-check, 3)
    expect(dry.data).toMatchObject({ status: "already-deployed", profile: profileA, manifestSaved: false });
    await expectNoLevel(b, "already deployed, dry run");
    // a dry run changes no settings either (it used to make this profile the default one)
    expect(readFileSync(join(b.home, "config.json"), "utf8")).toBe(cfg);
    expect(existsSync(paths.profile(b.home, profileA))).toBe(false);
    const real = await run(testContext(b.home, b.signer), "account deploy", args);
    expect(real.data).toMatchObject({ status: "already-deployed", profile: profileA, manifestSaved: true });
    expect(existsSync(paths.profile(b.home, profileA))).toBe(true);
    await expectNoLevel(b, "already deployed");
  });

  it("the agent's own profile that already exists (a second run): no level is named by it either", async () => {
    // the level the first run named is put back to "not chosen", as if nothing had named it
    writeFileSync(paths.policy(a.home), a.before);
    const again = await run(testContext(a.home, a.signer), "account deploy", { profile: profileA });
    expect(again.data.status).toBe("already-deployed");
    await expectNoLevel(a, "own profile, already deployed");
  });

  it("a profile deployed now for another controller: no level", async () => {
    const c = await freshHome();
    const other = testSigner(generatePrivateKey());
    const r = await run(testContext(c.home, c.signer), "account deploy", { salt: salt(3), controller: other.address });
    expect(r.data.status).toBe("deployed");
    expect(r.data.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(r.warnings?.join(" ")).toMatch(/is not a controller until it is added/);
    await expectNoLevel(c, "another controller");
  });

  it("the agent's own fresh profile while this folder acts for another profile by default: no level", async () => {
    const d = await freshHome();
    const cfg = config(d.home);
    writeFileSync(join(d.home, "config.json"), JSON.stringify({ ...cfg, defaultProfile: profileA }), { mode: 0o600 });
    const r = await run(testContext(d.home, d.signer), "account deploy", { salt: salt(4) });
    expect(r.data.status).toBe("deployed");
    expect(config(d.home).defaultProfile).toBe(profileA);
    await expectNoLevel(d, "another default profile");
  });

  it("a file the human changed, or a level the human chose, is never touched by a fresh own deployment", async () => {
    for (const [n, other] of [[5, { ...UNCHOSEN_POLICY, maxTxPerDay: 49 }], [6, { ...INITIAL_POLICY, level: "ask-me", maxTxPerDay: 20 }]] as const) {
      const e = await freshHome();
      const text = JSON.stringify(other, null, 2) + "\n";
      writeFileSync(paths.policy(e.home), text);
      const r = await run(testContext(e.home, e.signer), "account deploy", { salt: salt(n) });
      expect(r.data.status).toBe("deployed");
      expect(policyText(e.home)).toBe(text);
    }
  });
});

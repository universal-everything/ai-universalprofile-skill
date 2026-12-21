// Fix cycle 1 of session D2 (review D2, findings 1, 4, 5): the documents say the same as the code about
//  - what the optional pop-up takes (ordinary actions only: an allow-list) and what it never takes;
//  - the Node.js floor (22.14 or newer, everywhere; the install recipe installs or upgrades below it);
//  - approvals of x402 payments (the one-time code, never the human's words).
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { NODE_FLOOR, NODE_FLOOR_MESSAGE, meetsNodeFloor } from "../../../src/core/node-floor.ts";
import { POPUP_ON } from "../../../src/verbs/autonomy-run.ts";

const root = join(import.meta.dirname, "..", "..", "..");
const skill = join(root, "skills", "universal-profile");
const read = (f: string) => readFileSync(join(root, f), "utf8");
const SKILL_DOCS = ["SKILL.md", "README.md", "CHANGELOG.md", "platforms/meta/README.md", ...readdirSync(join(skill, "references")).filter((f) => f.endsWith(".md") && !/^(verbs|functions-)/.test(f)).map((f) => `references/${f}`)].map((f) => `skills/universal-profile/${f}`);
const ALL_DOCS = [...SKILL_DOCS, "README.md", "AGENTS.md", ...readdirSync(join(root, "docs")).filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`)];

describe("the pop-up: one statement of what it takes, in the code and in every document", () => {
  it("references/platforms.md quotes the sentence of `up autonomy show` word for word", () => {
    expect(read("skills/universal-profile/references/platforms.md")).toContain(`*"${POPUP_ON}"*`);
  });

  it("the documents that explain the pop-up name the allow-list and what never uses it", () => {
    for (const f of ["SKILL.md", "references/platforms.md", "references/security.md", "CHANGELOG.md"].map((x) => `skills/universal-profile/${x}`)) {
      const t = read(f);
      expect(t, f).toMatch(/ordinary actions only/);
      expect(t, f).toMatch(/sending coins/);
      expect(t, f).toMatch(/tokens or NFTs/);
      // never: changes of control whatever the explanation says, policy set also when it only lowers, signatures, no explanation
      expect(t, f).toMatch(/change(s)? (of|to who) control/);
      expect(t, f).toMatch(/`up policy set`/);
      expect(t, f).toMatch(/only lowers/);
      expect(t, f).toMatch(/signature/);
      expect(t, f).toMatch(/cannot (fully )?explain|without an explanation|no explanation/);
    }
    expect(read("docs/ARCHITECTURE.md")).toMatch(/`boxMayAsk` is an allow-list/);
  });

  it("no document still promises the box for every single action, a payment or a purchase", () => {
    for (const f of ALL_DOCS) {
      const t = read(f);
      expect(/single actions? above (the|my) limits/i.test(t) ? f : undefined, f).toBeUndefined();
      expect(/single purchase above a limit is asked there/i.test(t) ? f : undefined, f).toBeUndefined();
      expect(/\(a send, a payment, a call\)/.test(t) ? f : undefined, f).toBeUndefined();
    }
  });
});

describe("Node.js 22.14 or newer, everywhere", () => {
  it("the floor in the code and in package.json", () => {
    expect(NODE_FLOOR).toEqual([22, 14, 0]);
    expect(NODE_FLOOR_MESSAGE).toBe("needs Node.js 22.14 or newer");
    expect(JSON.parse(read("package.json")).engines.node).toBe(">=22.14");
  });

  it("no document names a lower floor (\"Node.js 22 or newer\", \"Node ≥ 22\", \"v22 or higher\")", () => {
    // a requirement: "Node.js 22 or newer", "Node >= 22.14", "Node ≥ 22", "`v22` or higher"
    const REQUIREMENT = /\bNode(?:\.js)?\s*(?:>=|≥)\s*v?(\d+(?:\.\d+)?)|\bNode(?:\.js)?\s+v?(\d+(?:\.\d+)?)(?:\.\d+)?\s+or\s+(?:newer|higher|later|above)|`?v(\d+(?:\.\d+)?)`?\s+or\s+(?:newer|higher|later|above)/g;
    let seen = 0;
    for (const f of ALL_DOCS) {
      for (const m of read(f).matchAll(REQUIREMENT)) {
        seen++;
        expect(m[1] ?? m[2] ?? m[3], `${f}: "${m[0]}"`).toBe("22.14");
      }
    }
    // the skill README (twice), SKILL.md, platforms.md, the Meta recipe, the CHANGELOG and the developer documents
    expect(seen).toBeGreaterThanOrEqual(9);
    for (const f of ["skills/universal-profile/README.md", "skills/universal-profile/SKILL.md", "skills/universal-profile/references/platforms.md", "skills/universal-profile/platforms/meta/README.md", "skills/universal-profile/CHANGELOG.md"]) {
      expect(read(f), f).toMatch(/Node\.js (>= )?22\.14/);
    }
  });

  it("the Meta Muse recipe installs or upgrades Node.js when it is missing or older than 22.14 (its check agrees with the skill's own)", () => {
    const t = read("skills/universal-profile/platforms/meta/README.md");
    expect(t).toMatch(/^## 2\. Node\.js 22\.14 or newer$/m);
    expect(t).toMatch(/Install or upgrade Node\.js \(only if it is missing or older than 22\.14\)/);
    expect(t).toMatch(/now prints `v22\.14` or higher/);
    // the check command of the recipe, run on sample versions: it must decide exactly as the skill's own floor does
    const m = /^node -e '([^']+)' && echo "Node\.js is new enough" \|\| echo "install or upgrade Node\.js"$/m.exec(t);
    expect(m, "the check command").not.toBeNull();
    const verdict = (version: string): boolean => {
      let code: number | undefined;
      new Function("process", m![1])({ versions: { node: version }, exit: (c: number) => void (code = c) });
      return code === 0;
    };
    for (const v of ["18.20.4", "20.11.0", "22.0.0", "22.13.1", "22.14.0", "22.21.1", "23.0.0", "24.3.0", "26.12.1"]) {
      expect(verdict(v), v).toBe(meetsNodeFloor(v));
    }
    expect(verdict("22.13.1")).toBe(false);
    expect(verdict("22.14.0")).toBe(true);
    // what it installs is a current 22.x (22.14 or newer), verified by checksum, in user space
    expect(t).toMatch(/nodejs\.org\/dist\/latest-v22\.x\/SHASUMS256\.txt/);
    expect(t).toMatch(/sha256sum -c -/);
    expect(t).not.toMatch(/\bsudo [a-z]/);
  });

  it("references/platforms.md tells every host to install or upgrade below 22.14", () => {
    expect(read("skills/universal-profile/references/platforms.md")).toMatch(/missing or older than 22\.14, also 22\.0 to 22\.13 .*install or upgrade it in user space/);
  });
});

describe("x402 approvals in the developer document follow the code model", () => {
  it("docs/ARCHITECTURE.md no longer says the human's words approve a payment", () => {
    const t = read("docs/ARCHITECTURE.md");
    expect(t).not.toMatch(/the human's words, relayed in chat/);
    expect(t).not.toMatch(/human's (own )?words[^.]*as `--approval`/);
    expect(t).toMatch(/the one-time code from the refusal or preview, which the human replies with in chat and the agent passes as `--approval` \(words never approve anything\)/);
  });
});

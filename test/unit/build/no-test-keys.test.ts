// 2.0.0, WP4 F6: the shipped bundles carry no in-memory test key store and never read the test key variable.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const scripts = join(import.meta.dirname, "..", "..", "..", "skills", "universal-profile", "scripts");

describe("release bundles have no test keys", () => {
  it("no file in scripts/ contains UP_TEST_EPHEMERAL_KEY or the memory store", () => {
    const files = readdirSync(scripts, { recursive: true, encoding: "utf8" }).filter((f) => /\.(mjs|json)$/.test(f));
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const text = readFileSync(join(scripts, f), "utf8");
      expect(text, f).not.toContain("UP_TEST_EPHEMERAL_KEY");
      expect(text, f).not.toMatch(/class MemoryBackend|in-memory test key/);
    }
  });

  it("the source keeps the memory store for tests (the define is off there)", async () => {
    const { BACKEND_IDS } = await import("../../../src/signer/index.ts");
    expect(BACKEND_IDS).toContain("memory");
  });
});

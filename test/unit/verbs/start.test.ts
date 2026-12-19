import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../src/verbs/index.ts";
import { getVerb } from "../../../src/core/verbs.ts";
import { resetMemoryBackend } from "../../../src/signer/memory.ts";
import { env, fakeContext, tempHome } from "../signer/helpers.ts";
import { testContext } from "../../support/context.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

let home: Awaited<ReturnType<typeof tempHome>>;
const saved = { home: process.env.UP_HOME, eph: process.env.UP_TEST_EPHEMERAL_KEY, host: process.env.UP_AGENT_HOST };

beforeEach(async () => {
  home = await tempHome();
  process.env.UP_HOME = home.dir;
  process.env.UP_TEST_EPHEMERAL_KEY = "1";
  delete process.env.UP_AGENT_HOST;
  resetMemoryBackend();
});
afterEach(async () => {
  for (const [k, v] of [["UP_HOME", saved.home], ["UP_TEST_EPHEMERAL_KEY", saved.eph], ["UP_AGENT_HOST", saved.host]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await home.cleanup();
});

// Words a non-technical human should never see in `say`.
const JARGON = /(`|\bup (start|init|doctor|config)\b|\bnode\b|\bscripts?\b|\.mjs|\bnpm\b|\bcli\b|\bjson\b|\bbackend\b|\bcontroller key\b|\bconfig\b|--|\bkeychain\b|protected-file|\btestnet\b)/i;

describe("start", () => {
  it("fresh machine: creates the agent's key without asking anything and returns a plain three-choice welcome", async () => {
    const { ctx, consents } = fakeContext(home.dir);
    const r: any = await getVerb("start")!.run(ctx, {});
    expect(consents).toEqual([]);
    expect(r.data).toMatchObject({ stage: "choose-path", ready: true, keyCreated: true });
    expect(r.data.controller).toMatch(/^0x[0-9a-fA-F]{40}$/);
    const say: string = r.data.say;
    expect(say).toMatch(/How would you like to do it\?/);
    expect(say).toMatch(/1\. Create my own account/);
    expect(say).toMatch(/2\. Create it with the Universal Relayer/);
    expect(say).toMatch(/3\. Use a Universal Profile you already have/);
    expect(say).toMatch(/I recommend option 1, starting on LUKSO\. I can also add .+ at any time\./);
    expect(say).not.toMatch(JARGON);
    expect(say).not.toContain(r.data.controller); // no addresses before they are needed
    expect(r.data.next.join(" ")).toMatch(/never mention commands/);
    expect(r.data.next.join(" ")).toMatch(/does not let you hold crypto or send transactions yourself, say so first/);
  });

  it("is idempotent: a second run keeps the same key", async () => {
    const { ctx } = fakeContext(home.dir);
    const first: any = await getVerb("start")!.run(ctx, {});
    const second: any = await getVerb("start")!.run(ctx, {});
    expect(second.data.keyCreated).toBe(false);
    expect(second.data.controller).toBe(first.data.controller);
  });

  it("with a profile already configured it offers help in plain words instead of onboarding again", async () => {
    writeFileSync(join(home.dir, "config.json"), JSON.stringify({ version: 1, defaultProfile: "0xCDeC110F9c255357E37f46CD2687be1f7E9B02F7", chains: [42, 8453] }));
    const ctx = testContext(home.dir); // real registry for chain names
    const r: any = await getVerb("start")!.run(ctx, {});
    expect(r.data.stage).toBe("ready");
    expect(r.data.say).toBe("My Universal Profile is set up on LUKSO and Base. What would you like me to do?");
    expect(r.data.say).not.toMatch(JARGON);
  });

  it("names the recommended networks after LUKSO from the registry", async () => {
    const ctx = testContext(home.dir);
    const r: any = await getVerb("start")!.run(ctx, {});
    expect(r.data.say).toContain("I recommend option 1, starting on LUKSO. I can also add Ethereum, Base, Arbitrum One, BNB Smart Chain and Polygon at any time.");
  });

  it("--host the agent declares itself needs the human's KEYSTORE code for a new key (WP4 F5); the host's own UP_AGENT_HOST is free", async () => {
    const denied = fakeContext(home.dir);
    await expect(getVerb("start")!.run(denied.ctx, { host: "dots" })).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    expect(denied.consents.at(-1)).toMatchObject({ verb: "init", risk: "secret", body: { host: "dots" } });
    expect(denied.getConfig().controller).toBeUndefined();
    // the refused host is forgotten: asking again needs the code again, and nothing stays declared in this process
    expect(process.env.UP_AGENT_HOST).toBeUndefined();
    const again = fakeContext(home.dir);
    await expect(getVerb("start")!.run(again.ctx, { host: "dots" })).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    expect(process.env.UP_AGENT_HOST).toBeUndefined();
    const { environment } = await import("../../../src/signer/env.ts");
    expect((await environment()).agentHost).toBeNull();
    // set by the human in the host's configuration: no code
    process.env.UP_AGENT_HOST = "dots";
    const { ctx, consents } = fakeContext(home.dir);
    await getVerb("start")!.run(ctx, { host: "dots" });
    expect(consents.filter((c) => c.verb === "init")).toEqual([]);
    expect(process.env.UP_AGENT_HOST).toBe("dots");
  });

  describe("a host the agent declares counts for that call only (never process.env; long-running MCP process)", () => {
    // memory off and no OS store: the environment decides, as on a real machine
    const realStores = async () => {
      delete process.env.UP_TEST_EPHEMERAL_KEY;
      const { setBackendsForTests } = await import("../../../src/signer/index.ts");
      const { ProtectedFileBackend } = await import("../../../src/signer/protected-file.ts");
      const { setEnvironmentForTests } = await import("../../../src/signer/env.ts");
      setBackendsForTests([new ProtectedFileBackend("protected-file"), new ProtectedFileBackend("vm-protected-file")]);
      setEnvironmentForTests(env({ platform: "linux" })); // a desktop: no agent VM declared, not headless
      return () => {
        setBackendsForTests();
        setEnvironmentForTests(undefined);
      };
    };

    it("after a cached `start` fallback, `start --host vm` asks for the KEYSTORE code (it is not refused again), and a later or concurrent `init` gets no host", async () => {
      const restore = await realStores();
      try {
        const first: any = await getVerb("start")!.run(fakeContext(home.dir).ctx, {});
        expect(first.data.stage).toBe("key-store");
        const vm = fakeContext(home.dir);
        await expect(getVerb("start")!.run(vm.ctx, { host: "vm" })).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
        expect(vm.consents.at(-1)).toMatchObject({ verb: "init", body: { backend: "vm-protected-file", host: "vm" } });
        expect(process.env.UP_AGENT_HOST).toBeUndefined();
        // the same process later: plain init does not inherit the host
        await expect(getVerb("init")!.run(fakeContext(home.dir).ctx, { backend: "auto" })).rejects.toMatchObject({ code: "SIGNER_BACKEND_UNAVAILABLE" });
        // at the same time: neither does an init running while `start --host vm` waits
        const [s, i] = await Promise.allSettled([getVerb("start")!.run(fakeContext(home.dir).ctx, { host: "vm" }), getVerb("init")!.run(fakeContext(home.dir).ctx, { backend: "auto" })]);
        expect(s).toMatchObject({ status: "rejected", reason: { code: "CONSENT_REQUIRED" } });
        expect(i).toMatchObject({ status: "rejected", reason: { code: "SIGNER_BACKEND_UNAVAILABLE" } });
        // with the human's code the key is made in the VM file store
        const ok = fakeContext(home.dir, { approval: "KEYSTORE ABC-DEF" });
        const r: any = await getVerb("start")!.run(ok.ctx, { host: "vm" });
        expect(r.data.keyCreated).toBe(true);
        expect(ok.getConfig().controller?.backend).toBe("vm-protected-file");
      } finally {
        restore();
      }
    });

    it("through the MCP server: a second call does not inherit the first call's --host", async () => {
      const restore = await realStores();
      const { handleMcpMessage } = await import("../../../src/mcp/server.ts");
      const call = async (tool: string, args: object): Promise<any> => ((await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } })) as any).result;
      try {
        const first = await call("up_start", { host: "vm" });
        expect(first.structuredContent.error.code).toBe("CONSENT_REQUIRED");
        expect(first.structuredContent.error.details.approval.kind).toBe("KEYSTORE");
        const second = await call("up_init", {});
        expect(second.structuredContent.error.code).toBe("SIGNER_BACKEND_UNAVAILABLE");
        const [a, b] = await Promise.all([call("up_start", { host: "vm" }), call("up_init", {})]);
        expect(a.structuredContent.error.code).toBe("CONSENT_REQUIRED");
        expect(b.structuredContent.error.code).toBe("SIGNER_BACKEND_UNAVAILABLE");
        expect(process.env.UP_AGENT_HOST).toBeUndefined();
      } finally {
        restore();
      }
    });

    it("a `start --host` that stops at the environment check leaves nothing declared for the next call", async () => {
      const restore = await realStores();
      const doctor = getVerb("doctor")!;
      const spy = vi.spyOn(doctor, "run").mockResolvedValue({ data: { checks: [{ name: "state-dir", ok: false, detail: "x", remedy: "y" }] } } as any);
      try {
        const r: any = await getVerb("start")!.run(fakeContext(home.dir).ctx, { host: "dots" });
        expect(r.data.stage).toBe("environment");
      } finally {
        spy.mockRestore();
      }
      try {
        expect(process.env.UP_AGENT_HOST).toBeUndefined();
        const denied = fakeContext(home.dir);
        await expect(getVerb("init")!.run(denied.ctx, { backend: "auto" })).rejects.toMatchObject({ code: "SIGNER_BACKEND_UNAVAILABLE" });
        expect(denied.getConfig().controller).toBeUndefined();
      } finally {
        restore();
      }
    });
  });

  it("--backend other than auto needs the KEYSTORE code; with it the key is created (one consent per run)", async () => {
    const denied = fakeContext(home.dir);
    await expect(getVerb("start")!.run(denied.ctx, { backend: "protected-file" })).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    const ok = fakeContext(home.dir, { approval: "KEYSTORE ABC-DEF" });
    const r: any = await getVerb("start")!.run(ok.ctx, { backend: "protected-file" });
    expect(r.data.keyCreated).toBe(true);
    expect(ok.consents.filter((c) => c.verb === "init")).toHaveLength(1);
    // the first message after a new key names its store in its honest sentence
    expect(r.data.say).toMatch(/About my key: /);
  });

  it("test mode never writes into a real OS key store", async () => {
    const { chooseBackend } = await import("../../../src/signer/index.ts");
    expect((await chooseBackend("auto")).id).toBe("memory");
  });
});

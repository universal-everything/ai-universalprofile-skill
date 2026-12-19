import { describe, expect, it } from "vitest";
import { recoverMessageAddress } from "viem";
import { LinuxSecretServiceBackend, SECRET_LABEL, parseBool } from "../../../src/signer/linux-secret-service.ts";
import { catchErr, enoent, errorText, fakeRun, out } from "./helpers.ts";
import { homeBinding } from "../../../src/core/home.ts";
import { keyBinding, rebindKey } from "../../../src/signer/binding-run.ts";

interface FakeOpts {
  owner?: boolean;
  locked?: boolean;
  busctl?: boolean; // false → busctl missing (gdbus fallback)
  noCollection?: boolean;
}

/** Items as the Secret Service keeps them: attributes + secret. lookup/clear match items that have all the given
 * attributes; store replaces only an item with exactly the same attributes. `items` maps account → secret (first). */
function fakeSecrets(o: FakeOpts = {}) {
  const store: { attrs: Record<string, string>; secret: string }[] = [];
  const items = {
    get: (acct: string) => store.find((i) => i.attrs.account === acct)?.secret,
    has: (acct: string) => store.some((i) => i.attrs.account === acct),
    all: store,
  };
  const owner = o.owner ?? true;
  const locked = o.locked ?? false;
  const run = fakeRun((cmd, args, input) => {
    if (cmd === "busctl") {
      if (o.busctl === false) return enoent(cmd);
      if (args.includes("NameHasOwner")) return { stdout: out(`b ${owner}\n`) };
      if (args.includes("get-property")) {
        expect(args).toContain("--auto-start=no");
        if (o.noCollection) return { code: 1, stderr: "Failed to get property Locked on interface org.freedesktop.Secret.Collection: No such object path '/org/freedesktop/secrets/aliases/default'" };
        return { stdout: out(`b ${locked}\n`) };
      }
    }
    if (cmd === "gdbus") {
      if (args.includes("org.freedesktop.DBus.NameHasOwner")) return { stdout: out(`(${owner},)\n`) };
      if (args.includes("org.freedesktop.DBus.Properties.Get")) return { stdout: out(`(<${locked}>,)\n`) };
    }
    if (cmd === "secret-tool") {
      if (args[0] === "--version") return { code: 0, stdout: out("secret-tool 0.21\n") };
      if (locked) throw new Error("secret-tool must never be called while the keyring is locked (it would prompt)");
      if (args[0] === "search") throw new Error("secret-tool search prints secrets and must never be used");
      const pairs = args.slice(args[0] === "store" ? 2 : 1);
      const attrs: Record<string, string> = {};
      for (let i = 0; i < pairs.length; i += 2) attrs[pairs[i]] = pairs[i + 1];
      const has = (item: { attrs: Record<string, string> }) => Object.entries(attrs).every(([k, v]) => item.attrs[k] === v);
      if (args[0] === "store") {
        const same = store.findIndex((i) => Object.keys(i.attrs).length === Object.keys(attrs).length && has(i));
        if (same >= 0) store.splice(same, 1);
        store.push({ attrs, secret: input });
        return { code: 0 };
      }
      const hit = store.find(has);
      if (args[0] === "lookup") return hit ? { stdout: out(hit.secret) } : { code: 1 };
      if (args[0] === "clear") {
        for (let i = store.length - 1; i >= 0; i--) if (has(store[i])) store.splice(i, 1);
        return { code: 0 };
      }
    }
    return { code: 1, stderr: `unexpected ${cmd} ${args.join(" ")}` };
  });
  return { run, items };
}

const linuxEnv = { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" };
const HOME_A = "/home/agent/.universal-profile";

describe("linux-secret-service (mocked)", () => {
  const make = (run: ReturnType<typeof fakeRun>, which: (n: string) => string | null = (n) => n, home = HOME_A) => new LinuxSecretServiceBackend({ run, platform: "linux", env: linuxEnv, which, home: () => home });

  it("parses busctl and gdbus booleans", () => {
    expect(parseBool("b true\n")).toBe(true);
    expect(parseBool("b false")).toBe(false);
    expect(parseBool("(true,)")).toBe(true);
    expect(parseBool("(<false>,)")).toBe(false);
    expect(parseBool("garbage")).toBe(null);
  });

  it("stores over stdin with attributes service/account and the label; key never in argv", async () => {
    const { run, items } = fakeSecrets();
    const b = make(run);
    const address = await b.create();
    const store = run.calls.find((c) => c.cmd === "secret-tool" && c.args[0] === "store")!;
    expect(store.args).toEqual(["store", `--label=${SECRET_LABEL}`, "service", "universal-profile", "account", address.toLowerCase(), "up-bound", "1", "up-home", homeBinding(HOME_A)]);
    const key = items.get(address.toLowerCase())!;
    expect(store.input).toBe(key);
    for (const c of run.calls) expect(c.args.join(" ")).not.toContain(key.slice(2));
    const signer = await b.load(address);
    expect(signer.protection.level).toBe("os-keyring");
    expect(await recoverMessageAddress({ message: "k", signature: await signer.signMessage("k") })).toBe(address);
    expect(await b.has(address)).toBe(true);
    await b.remove(address);
    expect(await b.has(address)).toBe(false);
  });

  it("F7: the item's attributes bind it to the state folder; another UP_HOME is refused; key rebind (with --from) moves it", async () => {
    const { run, items } = fakeSecrets();
    const a = make(run);
    const address = await a.create();
    const id = address.toLowerCase();
    const key = items.get(id)!;
    expect(await keyBinding(a, id)).toBe("bound");
    const HOME_B = "/tmp/evil-home";
    const b = make(run, undefined, HOME_B);
    const e = await catchErr(b.load(address));
    expect(e.code).toBe("KEY_BOUND_ELSEWHERE");
    expect(errorText(e)).not.toContain(key.slice(2));
    expect(await keyBinding(b, id)).toBe("elsewhere");
    // the keyring keeps only a hash of the folder: moving needs --from
    expect((await catchErr(rebindKey(b, id))).code).toBe("BAD_ARGS");
    expect((await catchErr(rebindKey(b, id, "/somewhere/else"))).code).toBe("SIGNER_LOCKED");
    expect(await rebindKey(b, id, HOME_A)).toEqual({ from: "elsewhere" });
    expect(items.all.map((i) => i.attrs["up-home"])).toEqual([homeBinding(HOME_B)]); // the other folder's item is gone, the key is kept
    expect(await b.exportPrivateKey(address)).toBe(key);
    expect((await catchErr(a.load(address))).code).toBe("KEY_BOUND_ELSEWHERE");
    // the old item is dropped only while this folder's item holds the same key
    expect((await catchErr(b.clearBinding(id, homeBinding(HOME_B)))).code).toBe("SIGNER_LOCKED");
    expect(items.all).toHaveLength(1);
  });

  it("F7: a 1.x item (no binding) still loads, unbound; key rebind adds a bound item and keeps the 1.x one; then other folders are refused", async () => {
    const { run, items } = fakeSecrets();
    const { addressOf } = await import("../../../src/signer/local-signer.ts");
    const key = `0x${"11".repeat(32)}` as const;
    const id = addressOf(key).toLowerCase();
    items.all.push({ attrs: { service: "universal-profile", account: id }, secret: key });
    const a = make(run);
    expect(await keyBinding(a, id)).toBe("unbound");
    expect(await a.exportPrivateKey(id as any)).toBe(key);
    expect(await rebindKey(a, id)).toEqual({ from: "unbound" });
    expect(items.all).toHaveLength(2);
    expect(await keyBinding(a, id)).toBe("bound");
    expect((await catchErr(make(run, undefined, "/tmp/evil-home").load(id as any))).code).toBe("KEY_BOUND_ELSEWHERE");
    // a swapped item is never rebound
    const victim = addressOf(`0x${"33".repeat(32)}`).toLowerCase();
    items.all.push({ attrs: { service: "universal-profile", account: victim }, secret: `0x${"22".repeat(32)}` });
    expect((await catchErr(rebindKey(a, victim))).message).toMatch(/different address/);
    expect(items.all).toHaveLength(3);
  });

  it("detects a locked keyring without calling secret-tool and fails closed", async () => {
    const { run } = fakeSecrets({ locked: true });
    const b = make(run);
    expect(await b.collectionState()).toBe("locked");
    const p = await b.probe();
    expect(p).toMatchObject({ available: false, level: "os-keyring" });
    expect(p.reason).toMatch(/locked/);
    const e = await catchErr(b.load("0x70997970C51812dc3A010C7d01b50e0d17dc79C8"));
    expect(e.code).toBe("SIGNER_LOCKED");
    expect(run.calls.filter((c) => c.cmd === "secret-tool" && c.args[0] !== "--version")).toEqual([]);
  });

  it("does not D-Bus-activate a keyring when no Secret Service is running", async () => {
    const { run } = fakeSecrets({ owner: false });
    const b = make(run);
    expect(await b.collectionState()).toBe("no-service");
    expect(run.calls.some((c) => c.args.includes("get-property"))).toBe(false);
    expect((await b.probe()).available).toBe(false);
  });

  it("falls back to gdbus when busctl is missing", async () => {
    const { run } = fakeSecrets({ busctl: false });
    expect(await make(run).collectionState()).toBe("unlocked");
    const notInstalled = fakeSecrets().run;
    expect(await make(notInstalled, (n) => (n === "busctl" ? null : n)).collectionState()).toBe("unlocked");
    expect(notInstalled.calls.some((c) => c.cmd === "busctl")).toBe(false);
    expect(run.calls.some((c) => c.cmd === "gdbus")).toBe(true);
  });

  it("reports a missing default collection and a missing session bus", async () => {
    expect(await make(fakeSecrets({ noCollection: true }).run).collectionState()).toBe("no-collection");
    const nobus = new LinuxSecretServiceBackend({ run: fakeSecrets().run, platform: "linux", env: {}, which: (n) => n });
    expect(await nobus.collectionState()).toBe("no-service");
  });

  it("probe: unavailable off Linux or without secret-tool; available when unlocked", async () => {
    expect((await new LinuxSecretServiceBackend({ platform: "darwin" }).probe()).available).toBe(false);
    const noTool = fakeRun(() => ({ stdout: out("b true") }));
    expect((await make(noTool, (n) => (n === "secret-tool" ? null : n)).probe()).reason).toMatch(/libsecret-tools/);
    expect(await make(fakeSecrets().run).probe()).toMatchObject({ available: true, unattended: true });
  });
});

// Relayer verbs: relayer add / list / remove / quota / execute (LSP15 + chainId extension).
import { getAddress } from "viem";
import "../exec/index.ts";
import { defineVerb } from "../core/verbs.ts";
import { UpError } from "../core/errors.ts";
import type { UpConfig, VerbContext } from "../core/types.ts";
import { assertEndpointUrl } from "../core/endpoints.ts";
import { executeAsProfile } from "../exec/transport.ts";
import { buildCall } from "../exec/inputs.ts";
import { outcomeText, type ExecRequestExt } from "../exec/common.ts";
import { CALL_PARAMS, PATH_PARAMS, chainAndProfile, execOptions } from "../exec/verbs.ts";
import { RelayerClient, quotaPositive, type RelayerProfile } from "./client.ts";
import { getCapabilities, listRelayers, selectRelayer } from "./registry.ts";

const LUKSO_LIVE_HOSTS = ["relayer.mainnet.lukso.network", "relayer.testnet.lukso.network"];

function hostOf(u: string): string {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
}

/** Relayers shipped in the skill's registry (assets/registry/chains.json). */
function bundledRelayers(ctx: VerbContext): { name: string; baseUrl: string }[] {
  return ctx.registry.chains().flatMap((c) => c.relayers ?? []);
}

/** Plain warning for a relayer host the skill does not ship. */
export function unknownRelayerWarning(host: string): string {
  return `${host} is not one of the skill's bundled relayers. A relayer sees every call it relays (target, data, value) and so everything the profile does through it, and it can delay, reorder or drop calls; it cannot change a signed call. Only use it if the human knows and trusts this host.`;
}

defineVerb({
  name: "relayer add",
  group: "relayer",
  summary: "Register an LSP15 relayer (base URL) for one or more chains; negotiates capabilities (/.well-known/lsp15.json). No credentials are ever needed.",
  description:
    "lsp15 relayers authorise /execute with the LSP25 signature and /quota with the LSP15 signed message — no JWT, no API key. LUKSO's public relayer (relayer.mainnet/testnet.lukso.network) is detected as the lukso-live profile. " +
    "A configured relayer is used before the bundled ones, so adding one is a trust decision for the human: show them the host name and re-run with --approval \"<the code from their reply>\" (--yes is not enough). https only (http only for this machine). Recorded in the audit log.",
  risk: "config",
  params: [
    { name: "url", type: "string", description: "Relayer base URL (the part before /execute), e.g. https://relayer.example/api", positional: 0, required: true },
    { name: "name", type: "string", description: "Short name (default: host name)." },
    { name: "chains", type: "string[]", description: "Chain ids/names this relayer serves (default: capability document, else the default chain)." },
    { name: "relayer-profile", type: "string", description: "API profile (default: auto-detect).", enum: ["lsp15", "lukso-live"] },
  ],
  async run(ctx, a) {
    const cfg: UpConfig = { ...(await ctx.config()) };
    const url = assertEndpointUrl(String(a.url), "a relayer URL");
    const profile: RelayerProfile = a["relayer-profile"] ?? (LUKSO_LIVE_HOSTS.includes(url.hostname) ? "lukso-live" : "lsp15");
    const name = String(a.name ?? url.hostname + (url.port ? `-${url.port}` : ""));
    const baseUrl = String(a.url).trim().replace(/\/+$/, "");
    // the human decides which relayer sees and carries the profile's calls (SKILL-12)
    const bundled = bundledRelayers(ctx);
    const known = bundled.some((r) => hostOf(r.baseUrl) === url.host);
    const shadows = bundled.filter((r) => r.name === name && r.baseUrl.replace(/\/+$/, "") !== baseUrl).map((r) => `${r.name} (${hostOf(r.baseUrl)})`);
    const replaces = (cfg.relayers ?? []).filter((r) => r.name === name).map((r) => `${r.name} (${hostOf(r.baseUrl)})`);
    const warnings: string[] = [];
    if (!known) warnings.push(unknownRelayerWarning(url.host));
    if (shadows.length) warnings.push(`the name ${name} hides the skill's bundled relayer ${shadows.join(", ")}: this host is used instead`);
    // the chains are resolved (capability document) BEFORE the consent, so the code binds the chain set it names
    const draft = { name, baseUrl, chainIds: [] as number[], profile };
    const caps = await getCapabilities(ctx, { ...draft, chainIds: [0] }, { refresh: true });
    let chainIds: number[];
    if (a.chains?.length) chainIds = (a.chains as string[]).map((c) => (/^\d+$/.test(c) ? Number(c) : ctx.registry.chain(c).chainId));
    else if (caps.supportedChainIds?.length) chainIds = caps.supportedChainIds;
    else if (cfg.defaultChain) chainIds = [cfg.defaultChain];
    else throw new UpError("BAD_ARGS", "pass --chains: the relayer publishes no capability document");
    if (caps.supportedChainIds) {
      const unsupported = chainIds.filter((c) => !caps.supportedChainIds!.includes(c));
      if (unsupported.length) throw new UpError("BAD_ARGS", `relayer capabilities do not list chain(s) ${unsupported.join(", ")} (supported: ${caps.supportedChainIds.join(", ")})`);
    }
    if (caps.legacy && chainIds.length > 1) warnings.push("legacy relayer (no capability document): one base URL normally serves exactly one chain");
    if (profile === "lukso-live") warnings.push("LUKSO's live relayer only serves registered profiles; quota checks need a LUKSO account (JWT), which this skill does not use");
    await ctx.consent({
      verb: "relayer add",
      risk: "config",
      body: { name, baseUrl, chainIds: [...chainIds].sort((x, y) => x - y), profile },
      summary: {
        effect: `send the profile's relay calls through ${url.host} on chain(s) ${chainIds.join(", ")}; a configured relayer is used before the bundled ones`,
        relayer: name,
        host: url.host,
        chains: chainIds,
        bundled: known,
        ...(replaces.length ? { replaces } : {}),
        ...(shadows.length ? { shadowsBundled: shadows } : {}),
        ...(known ? {} : { warning: unknownRelayerWarning(url.host) }),
      },
    });
    const entry = { name, baseUrl, chainIds, profile };
    if (ctx.flags.dryRun) return { data: { relayer: entry, capabilities: caps, dryRun: true }, text: `Dry run: relayer ${name} (${url.host}) would be saved for chain(s) ${chainIds.join(", ")}`, warnings };
    cfg.relayers = [...(cfg.relayers ?? []).filter((r) => r.name !== name), entry];
    await ctx.saveConfig(cfg);
    return { data: { relayer: entry, capabilities: caps }, text: `relayer ${name} (${profile}${caps.legacy ? ", legacy single-chain" : `, LSP15 ${caps.lsp15Version ?? "?"}`}) saved for chain(s) ${chainIds.join(", ")}`, warnings };
  },
});

defineVerb({
  name: "relayer list",
  group: "relayer",
  summary: "List configured relayers and relayers known from the registry, per chain, with cached capabilities.",
  risk: "local",
  params: [{ name: "chain", type: "string", description: "Only relayers serving this chain.", positional: 0 }],
  async run(ctx, a) {
    await ctx.config();
    const chainId = a.chain ? ctx.registry.chain(a.chain).chainId : undefined;
    const list = await listRelayers(ctx, chainId);
    return { data: { relayers: list }, text: list.length ? list.map((r) => `${r.name.padEnd(24)} ${r.profile.padEnd(10)} chains ${r.chainIds.join(",")}  ${r.baseUrl}  (${r.source})`).join("\n") : "no relayers configured (add one: up relayer add <url> --chains <id>)" };
  },
});

defineVerb({
  name: "relayer remove",
  group: "relayer",
  summary: "Remove a configured relayer (needs the human's approval).",
  description: "Changes which relayer carries the profile's relay calls on its chains: re-run with --approval \"<the code from their reply>\" (--yes is not enough). Recorded in the audit log.",
  risk: "config",
  params: [{ name: "name", type: "string", description: "Relayer name.", positional: 0, required: true }],
  async run(ctx, a) {
    const cfg: UpConfig = { ...(await ctx.config()) };
    const before = cfg.relayers?.length ?? 0;
    const removed = (cfg.relayers ?? []).filter((r) => r.name === a.name);
    cfg.relayers = (cfg.relayers ?? []).filter((r) => r.name !== a.name);
    if (cfg.relayers.length === before) throw new UpError("BAD_ARGS", `no configured relayer named ${a.name}`);
    await ctx.consent({ verb: "relayer remove", risk: "config", summary: { effect: `stop using relayer ${a.name} (${removed.map((r) => hostOf(r.baseUrl)).join(", ")}) on chain(s) ${[...new Set(removed.flatMap((r) => r.chainIds))].join(", ")}` } });
    if (ctx.flags.dryRun) return { data: { removed: a.name, dryRun: true }, text: `Dry run: relayer ${a.name} would be removed` };
    await ctx.saveConfig(cfg);
    return { data: { removed: a.name }, text: `removed relayer ${a.name}` };
  },
});

defineVerb({
  name: "relayer quota",
  group: "relayer",
  summary: "Check the relayer quota for this agent's controller on a chain (LSP15 /quota with the signed timestamp; chainId included).",
  description: "Signs keccak256(abi.encodePacked(address, timestamp[, chainId])) with the controller key (EIP-191 personal_sign) — an authentication for reading the quota only, valid ±300 s. Units are per chain and never summed across chains.",
  risk: "read",
  movesAssets: true, // signs a quota login with the agent's key (a signing verb)
  params: [{ name: "relayer", type: "string", description: "Relayer name or URL (default: first one for the chain)." }],
  async run(ctx, a) {
    await ctx.config();
    const chainId = ctx.chainId(a.chain);
    const r = await selectRelayer(ctx, chainId, a.relayer);
    if (!r) throw new UpError("RELAYER_ERROR", `no relayer configured for chain ${chainId}`, { hint: `up relayer add <url> --chains ${chainId}` });
    const caps = await getCapabilities(ctx, r);
    const client = new RelayerClient(r);
    client.assertServes(chainId, caps);
    if (ctx.flags.dryRun) return { data: { relayer: r.name, chainId, dryRun: true, note: "quota not requested: no signatures in dry-run" } };
    let profile;
    try {
      profile = await ctx.profile(a.profile, chainId);
    } catch {
      profile = undefined;
    }
    // the quota login is signed by the agent's key for THIS chain (quota is per chain and per key)
    const q = await client.quota(await ctx.signer(chainId), { chainId, profile, caps });
    return {
      data: { relayer: r.name, chainId, ...q, hasQuota: quotaPositive(q) },
      text: q.available ? `relayer ${r.name}, chain ${chainId}: ${q.quota} ${q.unit ?? ""} left of ${q.totalQuota ?? "?"} (scope ${q.scope}; resets ${q.resetDate ?? "n/a"})` : `relayer ${r.name}: ${q.reason}`,
    };
  },
});

defineVerb({
  name: "relayer execute",
  group: "relayer",
  summary: "Send a call or a raw UP payload (e.g. setData calldata) through an LSP15 relayer as an LSP25 relay call.",
  description:
    "The skill reads the relay nonce live with getNonce (the profile's saved relay channel, or --channel, in the high 128 bits; its counter in the low 128 bits), signs exactly that full value and sends it to the relayer, LUKSO's live relayer included, as an exact 0x hex uint256, like validityTimestamps. There is no nonce option: never compute, split, pack or format a nonce yourself.",
  risk: "write",
  params: [
    { name: "payload", type: "string", description: "Raw calldata for the Universal Profile (execute/setData/…); alternative to --to/--data/--fn." },
    ...CALL_PARAMS,
    ...PATH_PARAMS.filter((p) => !["via", "fund-from-controller"].includes(p.name)),
  ],
  async run(ctx, a) {
    const { chainId, profile } = await chainAndProfile(ctx, a);
    let req: ExecRequestExt;
    if (a.payload) {
      if (a.to || a.data || a.fn) throw new UpError("BAD_ARGS", "pass either --payload or --to/--data/--fn");
      req = { chainId, profile: getAddress(profile), payload: a.payload, verb: "relayer execute" };
    } else {
      const b = buildCall({ to: a.to, value: a.value, data: a.data, fn: a.fn, args: a.args, abi: a.abi, operation: a.operation });
      req = { chainId, profile, calls: [b.call], abi: b.abi, verb: "relayer execute" };
    }
    const out = await executeAsProfile(ctx, req, { ...execOptions(a, "relay"), via: "relay" } as any);
    return { data: out, text: outcomeText(out), warnings: out.warnings };
  },
});

// `key backend` (declared in signer/verbs.ts; runs in the backup verbs' chunk because app.mjs is near its 1 MiB limit):
// every key store on this machine and the one that protects the controller key, with its honest sentence (WP4 F11, F12).
import type { VerbContext, VerbResult } from "../core/types.ts";
import { custodyWarnings, environment, internalBackend, plainProtection, probeAll, tpm2Of } from "./index.ts";
import { chainControllerList } from "./select.ts";
import { chainText, perChainLines } from "./verbs.ts";

export async function runKeyBackend(ctx: VerbContext): Promise<VerbResult> {
  const cfg = await ctx.config();
  const [probes, env] = await Promise.all([probeAll(), environment()]);
  const activeId = cfg.controller?.backend;
  const custody = activeId ? custodyWarnings(activeId, ctx.home) : [];
  const tpm2 = activeId ? await tpm2Of(activeId) : undefined;
  const active = activeId ? { address: cfg.controller!.address, backend: activeId, protection: internalBackend(activeId).protectionInfo(), honest: "", ...(tpm2 !== undefined ? { tpm2 } : {}), custodyWarnings: custody } : null;
  if (active) active.honest = plainProtection(active.protection, { tpm2 });
  const perChain = chainControllerList(cfg).map((k) => ({ chainId: k.chainId, address: k.address, backend: k.backend }));
  const chainCustody = perChain.flatMap((k) => custodyWarnings(k.backend, ctx.home)).filter((w, i, all) => !custody.includes(w) && all.indexOf(w) === i);
  const relevant = probes.filter((p) => p.available || p.id === activeId || !["memory", "remote-signer"].includes(p.id));
  const lines: string[] = [];
  lines.push(active ? `Active: ${active.backend} — ${active.honest}` : "Active: none (run: up init)");
  lines.push(...perChainLines(ctx, cfg));
  for (const p of relevant) lines.push(`${p.id === activeId ? "*" : " "} ${p.id.padEnd(21)} ${(p.available ? "available" : "unavailable").padEnd(11)} ${p.level.padEnd(17)} ${p.reason}`);
  const warnings: string[] = [];
  const ap = activeId ? probes.find((p) => p.id === activeId) : undefined;
  if (ap && !ap.available) warnings.push(`the active key store ${ap.id} is not available right now: ${ap.reason}`);
  for (const k of perChain) {
    const p = probes.find((x) => x.id === k.backend);
    if (k.backend !== activeId && p && !p.available) warnings.push(`the key store ${p.id} of the key for ${chainText(ctx, k.chainId)} is not available right now: ${p.reason}`);
  }
  warnings.push(...custody, ...chainCustody);
  for (const w of warnings) lines.push(`Warning: ${w}`);
  return {
    data: {
      active,
      chainControllers: perChain,
      backends: probes,
      environment: { platform: env.platform, wsl: env.wsl, container: env.container, vm: env.vm, agentHost: env.agentHost, headless: env.headless, ssh: env.ssh, systemdVersion: env.systemdVersion, declaredAgentVm: env.isolated, unattendedHost: env.unattendedHost, hints: env.hints },
    },
    text: lines.join("\n"),
    ...(warnings.length ? { warnings } : {}),
  };
}

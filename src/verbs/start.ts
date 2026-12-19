// start: the one command an agent runs when the human wants to set up (or use) a Universal Profile.
//
// It does the technical first-run work silently (environment check, the agent's own signing key)
// and returns `data.say`: a short, plain-language message to tell the human, with no commands,
// file names or jargon. `data.next` carries the agent-only instructions for the following step.
// Nothing here touches a chain or spends anything; creating the agent's key is local and needs
// no approval (the private key never leaves the key store).
import { defineVerb, getVerb } from "../core/verbs.ts";
import { UpError } from "../core/errors.ts";
import type { VerbContext } from "../core/types.ts";
import { onboardingPaths } from "../knowledge/onboarding.ts";
import { RECOMMENDED_CHAINS } from "../chain/recommended.ts";
import { plainProtection } from "../signer/index.ts";
import { setEnvironmentForTests } from "../signer/env.ts";

const HOSTS = ["dots", "muse", "vm"] as const;

function chainName(ctx: VerbContext, id: number): string {
  try {
    return ctx.registry.chain(id).name;
  } catch {
    return `chain ${id}`;
  }
}

function listWords(items: string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** The opening message for a human without a profile yet: three plain choices, LUKSO recommended first. */
export function welcomeMessage(ctx: VerbContext): string {
  const [own, relayer, existing] = onboardingPaths(ctx);
  const others = listWords(RECOMMENDED_CHAINS.filter((id) => id !== 42).map((id) => chainName(ctx, id)));
  return [
    "I'm ready to set up my own Universal Profile: a smart account that I can act with, while you stay in control of what I'm allowed to do.",
    "",
    "How would you like to do it?",
    `1. ${own.title}: ${own.subtitle}`,
    `2. ${relayer.title}: ${relayer.subtitle}${relayer.url ? ` ${relayer.url}` : relayer.todo ? " (The website link is coming soon.)" : ""}`,
    `3. ${existing.title}: ${existing.subtitle}`,
    "",
    `If you're not sure, I recommend option 1, starting on LUKSO. I can also add ${others} at any time.`,
    "",
    // owner warning (2026-12-14): the default setup gives the AI its own profile, so say plainly what that means
    "Good to know: with options 1 and 2, I control this profile and everything in it. Only send what you are OK with me managing. If you want limits, choose option 3: you authorize me on your own profile with scoped permissions instead.",
  ].join("\n");
}

defineVerb({
  name: "start",
  group: "setup",
  summary: "First thing to run: checks this machine, creates the agent's own signing key if needed (local; no approval for the automatic key store), and returns `say`, a plain-language message for the human, plus the agent's next steps.",
  description:
    "Run it as soon as the skill is installed, when the human asks about a Universal Profile or the agent's account, or when you are unsure what state setup is in. " +
    "Idempotent: an existing key and configuration are kept. Inside a cloud agent VM (OpenAI dots, Meta Muse, other isolated VMs) pass --host dots|muse|vm so the key is kept in a protected file there (free when the host's configuration sets UP_AGENT_HOST; otherwise, and for any --backend but auto, a new key needs the human's KEYSTORE code). " +
    "Tell the human `data.say` in your own voice (it contains no commands or jargon) and follow `data.next` yourself; never read `data.next` or this command to the human.",
  risk: "local",
  changesState: true, // creates the agent's key and config on first run
  params: [
    { name: "host", type: "string", description: "Cloud agent VM type when running inside one.", enum: [...HOSTS] },
    { name: "backend", type: "string", description: "Key store for a new key (default auto: the strongest unattended store here).", default: "auto" },
  ],
  examples: ["up start", "up start --host dots"],
  async run(ctx, a) {
    // a VM host the human declared in the host's configuration (UP_AGENT_HOST) is free; one the agent declares here
    // picks the key store, so it needs the human's KEYSTORE code when a new key is made (init)
    const hostBefore = process.env.UP_AGENT_HOST;
    const declaredHost = a.host && hostBefore?.trim().toLowerCase() !== String(a.host) ? String(a.host) : undefined;
    if (a.host) process.env.UP_AGENT_HOST = String(a.host);
    // a host the agent declared lasts only if it made the key: refused or not used, this process forgets it again
    const forgetHost = () => {
      if (!declaredHost) return;
      if (hostBefore === undefined) delete process.env.UP_AGENT_HOST;
      else process.env.UP_AGENT_HOST = hostBefore;
      setEnvironmentForTests(undefined);
    };

    // 1) Environment, quietly. Only blocking problems reach the human, in plain words.
    const doctor: any = await getVerb("doctor")!.run(ctx, { offline: true });
    const failed = (doctor.data.checks as { name: string; ok: boolean; detail: string; remedy?: string }[]).filter((c) => !c.ok && c.name !== "controller");
    // The agent's key is permanent: when it is missing from its store, say so plainly and never replace it.
    const missing = failed.filter((c) => c.name.startsWith("controller-key"));
    if (missing.length) {
      return {
        data: {
          stage: "key-missing",
          ready: false,
          problems: missing,
          say: "My signing key is missing from this computer's key store. That key is permanent, so I won't replace it. Do you have a backup of it? If it is truly lost, you (or another owner of the profile) can add a new additional key for me on each network.",
          next: [
            "Never create a replacement for the missing key and never remove it from the config.",
            "If the human has a backup, help them restore it (data.problems[].remedy), then run `up start` again.",
            "If it is truly lost: create an additional key with `up key new-candidate`, ask a co-owner/admin wallet to add it as a controller on each network, then `up key activate <address>`.",
          ],
        },
        text: `the agent's key is missing: ${missing.map((c) => c.detail).join("; ")}`,
      };
    }
    if (failed.length) {
      return {
        data: {
          stage: "environment",
          ready: false,
          problems: failed,
          say: "Before I can set up my account I need to fix something on this computer first. I'll take care of it and come back to you.",
          next: [
            "Fix each problem in data.problems using its remedy (agent-side; ask the human only if a fix needs their permission, e.g. installing software).",
            "Then run `up start` again.",
          ],
        },
        text: `environment not ready: ${failed.map((c) => `${c.name} (${c.remedy ?? c.detail})`).join("; ")}`,
      };
    }

    // 2) The agent's own key: created once, locally. No approval needed; nothing is spent.
    let key: any;
    try {
      key = await getVerb("init")!.run(ctx, { backend: a.backend ?? "auto", ...(declaredHost ? { declaredHost } : {}) });
      if (!key.data?.created) forgetHost();
    } catch (e) {
      forgetHost();
      if (e instanceof UpError && e.code === "SIGNER_BACKEND_UNAVAILABLE") {
        return {
          data: {
            stage: "key-store",
            ready: false,
            say: "To act on my own I need a signing key on this computer. The usual protected key store isn't available here. Is it okay if I keep my key in a private, protected file on this computer instead? Only public addresses are ever shown. If yes, I'll show you a short code to confirm it.",
            next: [
              "If the human agrees: run `up start --backend protected-file` (inside a cloud agent VM: `up start --host vm`). It answers with a KEYSTORE code: show details.approval.say verbatim and re-run with --approval \"<the code from their reply>\".",
              "If they decline: explain that setup cannot continue on this machine and stop.",
            ],
            reason: e.message,
          },
          text: `no protected key store available: ${e.message}`,
        };
      }
      throw e;
    }
    const keyData = key.data as { address: string; created?: boolean; custodyWarnings?: string[] };

    // 3) What next: no profile yet → the onboarding choice; a profile already set → offer to help.
    const cfg = await ctx.config();
    if (cfg.defaultProfile) {
      const chains = (cfg.chains ?? []).map((id) => chainName(ctx, id));
      return {
        data: {
          stage: "ready",
          ready: true,
          keyCreated: !!keyData.created,
          controller: keyData.address,
          profile: cfg.defaultProfile,
          chains: cfg.chains ?? [],
          say: `My Universal Profile is set up${chains.length ? ` on ${listWords(chains)}` : ""}. What would you like me to do?`,
          next: ["For a full picture per network, run `up profile status` and summarise it in plain words.", "Act on requests per SKILL.md (\"Acting on a chain\")."],
        },
        text: `ready: profile ${cfg.defaultProfile}, controller ${keyData.address}`,
      };
    }
    const custody = keyData.custodyWarnings ?? [];
    return {
      data: {
        stage: "choose-path",
        ready: true,
        keyCreated: !!keyData.created,
        controller: keyData.address,
        // the first message after a new key names its store in its honest sentence (WP4 F5, F12)
        say: keyData.created && key.data.protection ? `${welcomeMessage(ctx)}\n\nAbout my key: ${plainProtection(key.data.protection)}` : welcomeMessage(ctx),
        next: [
          "Before offering a new profile, make sure `up profile identity` found nothing saved (run it first in every chat): if it lists a profile, use that one and never create another.",
          "Show `say` and wait for the human's choice. Ask one question at a time; never mention commands, scripts, files or key stores.",
          "Choice 1 → references/onboarding.md J1 (suggest LUKSO first). Choice 2 → J2-relayer. Choice 3 → J2.",
          "If your environment or policy does not let you hold crypto or send transactions yourself, say so first: what the skill normally does, what you may not do here, and which choice still works (2 or 3). See SKILL.md \"If your environment restricts crypto transactions\".",
          ...(custody.length ? ["Custody notes for later (mention only when recommending the human as a second controller): " + custody.join(" | ")] : []),
        ],
      },
      text: `ready to onboard; controller ${keyData.address}${keyData.created ? " (new)" : ""}`,
    };
  },
});

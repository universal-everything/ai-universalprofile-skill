// Account verbs: account precompute / deploy / info / data get|set / manifest show|export /
// extensions add|remove / urd set, and profile join (J2 / any existing profile).
import { humanRequired } from "../core/context.ts";
import type { MediaFile } from "../core/types.ts";
import { randomBytes } from "node:crypto";
import { getAddress, isAddress, type Address, type Hex } from "viem";
import "../exec/index.ts";
import { defineVerb } from "../core/verbs.ts";
import { UpError } from "../core/errors.ts";
import { chooseOwnAccount } from "../core/policy.ts";
import { assertSafeOutputPath, writeNewFileExclusive } from "../core/home.ts";

import { toJson } from "../core/json.ts";
import type { UpConfig, VerbContext } from "../core/types.ts";
import { executeAuto } from "../exec/auto.ts";
import { outcomeText, type ExecRequestExt } from "../exec/common.ts";
import { PATH_PARAMS, chainAndProfile, controllerAddress, defaultControllerAddress, execOptions } from "../exec/verbs.ts";
import { DATA_KEYS, extensionKey, parseArrayLength } from "./constants.ts";
import { decodePermissions, encodePermissions, getPreset, toBytes32 } from "./permissions.ts";
import { candidateSalts, computeOnChain, deployFromManifest, factoryVersion, loadManifest, manifestFromPlan, planDeployment, planFactory, verifyManifest, DEFAULT_IMPL_VERSION, LSP23_V2_DEPLOY_GUIDE, type Lsp23Inputs } from "./lsp23.ts";
import { LSP } from "../chain/registry.ts";
import { readProfileRecord, updateProfileRecord } from "../core/profile-record.ts";
import { getData, getDataBatch, readControllerPermissions, readControllers, readProfileInfo, resolveKeyManager, type ControllerInfo } from "./profile.ts";
import { allowedKeyFor, classifyDataKey, decodeDataValue, encodeDataValue, resolveDataKey } from "./schemas.ts";
import { recommend, setDataPayload, buildAddController, LOCK_REASON, type RecommendationOptions } from "./controllers.ts";
import { latestAuthorizeRequest } from "./authorize-store.ts";
import { ADMIN_PERMISSIONS } from "./constants.ts";
import { hasCode } from "./read.ts";
import { chainLabel, onChain } from "./multichain.ts";
import { metadataHooks, metadataPresence } from "./metadata.ts";
import { chainControllerList } from "../signer/select.ts";

// ---------------------------------------------------------------------------
// shared helpers
// ---------------------------------------------------------------------------

export function addressArg(v: unknown, name: string): Address {
  if (typeof v !== "string" || !isAddress(v, { strict: false })) throw new UpError("BAD_ARGS", `--${name} must be an address`);
  return getAddress(v);
}

/** Permission value from --bits (hex/decimal), --permissions (names) or --preset. */
export function permissionValueFrom(a: Record<string, any>, required = true): { value?: bigint; preset?: string } {
  if (a.bits !== undefined) {
    try {
      return { value: BigInt(a.bits) };
    } catch {
      throw new UpError("BAD_ARGS", "--bits must be a hex or decimal permission value");
    }
  }
  if (a.permissions?.length) {
    try {
      return { value: BigInt(encodePermissions(a.permissions)) };
    } catch (e) {
      throw new UpError("BAD_ARGS", (e as Error).message);
    }
  }
  if (a.preset) {
    try {
      return { value: getPreset(a.preset).permissions, preset: a.preset };
    } catch (e) {
      throw new UpError("BAD_ARGS", (e as Error).message);
    }
  }
  if (required) throw new UpError("BAD_ARGS", "pass --preset, --permissions <names> or --bits <hex>", { hint: "see: up permissions presets" });
  return {};
}

function lsp23InputsFrom(a: Record<string, any>, controller: Address, salt: Hex): Lsp23Inputs {
  const p = permissionValueFrom({ ...a, preset: a.preset ?? (a.permissions || a.bits !== undefined ? undefined : "agent-owner") });
  if (a.lsp3 !== undefined && !/^0x([0-9a-fA-F]{2})*$/.test(a.lsp3)) throw new UpError("BAD_ARGS", "--lsp3 must be the encoded VerifiableURI hex value");
  // --admin: the human's own wallet as a full co-controller from the first block. The agent's key still
  // sends (and pays for) the deployment; the human signs nothing. Part of the address derivation.
  const admin = a.admin ? addressArg(a.admin, "admin") : undefined;
  if (admin && admin === controller) throw new UpError("BAD_ARGS", "--admin is already the initial controller");
  const extraControllers = admin ? [{ address: admin, permissions: toBytes32(getPreset("human-admin").permissions) }] : undefined;
  return { salt, controller, permissions: toBytes32(p.value!), preset: p.preset, lsp3: a.lsp3, implementationVersion: a["implementation-version"] ?? DEFAULT_IMPL_VERSION, ...(extraControllers ? { extraControllers } : {}) };
}

const LSP23_PARAMS = [
  { name: "controller", type: "string" as const, description: "Initial controller (default: this agent's controller address). Part of the address derivation." },
  { name: "preset", type: "string" as const, description: "Permission preset for the initial controller (default agent-owner = ALL_PERMISSIONS).", enum: ["agent-owner", "agent-operator", "agent-reader", "human-admin"] },
  { name: "permissions", type: "string[]" as const, description: "Explicit permission names instead of a preset." },
  { name: "bits", type: "string" as const, description: "Explicit bytes32 permission value instead of a preset." },
  { name: "admin", type: "string" as const, description: "The human's own wallet address as a full co-controller (human-admin) from the start. The agent still deploys and pays; the human signs nothing. Part of the address derivation: pass it to precompute and deploy alike." },
  { name: "lsp3", type: "string" as const, description: "Optional encoded LSP3Profile VerifiableURI value set at deployment (changes the address)." },
  { name: "implementation-version", type: "string" as const, description: "UP/KM/URD implementation version.", default: DEFAULT_IMPL_VERSION },
];

// ---------------------------------------------------------------------------
// account precompute / deploy / manifest
// ---------------------------------------------------------------------------

defineVerb({
  name: "account precompute",
  group: "account",
  summary: "Compute candidate Universal Profile addresses (LSP23, same address on every chain for identical inputs) — nothing is sent.",
  description:
    "Candidates differ only by salt: salt_i = keccak256(abi.encodePacked(seed, i)). Keep the seed to reproduce the list. Tell the human `data.say` (plain words, numbered choices 1..n) together with the one labelled picture in `media` (every identicon with its number and short address). The human's choice n is candidate n-1: up account deploy --seed <seed> --candidate <n-1> --chain <id>.",
  risk: "read",
  params: [
    { name: "count", type: "integer", description: "Number of candidates (1..100).", default: 5 },
    { name: "seed", type: "string", description: "32-byte hex seed (default: random, printed for reproduction)." },
    { name: "salt", type: "string", description: "Compute a single address for this exact 32-byte salt." },
    ...LSP23_PARAMS,
  ],
  async run(ctx, a) {
    const cfg = await ctx.config();
    // The initial controller is part of the address; the default key keeps it chain-independent.
    const controller = a.controller ? addressArg(a.controller, "controller") : await defaultControllerAddress(ctx);
    const seed = (a.seed ?? ("0x" + randomBytes(32).toString("hex"))) as Hex;
    const salts = a.salt ? [a.salt as Hex] : candidateSalts(seed, a.count);
    const candidates = salts.map((salt, index) => {
      const plan = planDeployment(lsp23InputsFrom(a, controller, salt));
      return { index, salt, profile: plan.profile, keyManager: plan.keyManager };
    });
    const firstInputs = lsp23InputsFrom(a, controller, salts[0]);
    const first = planDeployment(firstInputs);
    const warnings: string[] = [];
    if ((BigInt(firstInputs.permissions) & ADMIN_PERMISSIONS) === 0n) warnings.push("the initial controller would have no CHANGEOWNER/ADDCONTROLLER/EDITPERMISSIONS: nobody could ever change permissions or ownership of this profile");
    let onChain: unknown;
    const chainArg = a.chain ?? (cfg.defaultChain ? String(cfg.defaultChain) : undefined);
    if (chainArg) {
      try {
        const chainId = ctx.chainId(chainArg);
        if (!(await hasCode(ctx, chainId, first.factory))) {
          throw new Error(`the LSP23 factory V2 that new profiles are created with is not deployed on chain ${chainId} yet, so the profile cannot be created there until someone deploys it (${LSP23_V2_DEPLOY_GUIDE})`);
        }
        const r = await computeOnChain(ctx, chainId, first);
        onChain = { chainId, ...r, matches: r.profile === first.profile && r.keyManager === first.keyManager };
        if (!(onChain as any).matches) warnings.push(`the LSP23 factory on chain ${chainId} computes a different address — do not deploy there`);
      } catch (e) {
        warnings.push(`not cross-checked with the on-chain factory: ${(e as Error).message}`);
      }
    }
    const d = decodePermissions(firstInputs.permissions);
    // The human picks by number: choice n is candidate n-1. One labelled picture shows every
    // identicon (blockies, the algorithm LUKSO apps use) with its number and short address.
    const shown = candidates.slice(0, 10);
    const { shortAddress } = await import("../display/sheet.ts");
    const choices = shown.map((c) => ({ choice: c.index + 1, candidate: c.index, address: c.profile, short: shortAddress(c.profile) }));
    const media: MediaFile[] = [];
    try {
      const { blockieText } = await import("../display/blockies.ts");
      const { candidateSheetPng } = await import("../display/sheet.ts");
      const { writeMedia } = await import("../display/media.ts");
      media.push(await writeMedia(ctx.home, `address-choices-${shown[0].profile.slice(2, 10)}`, candidateSheetPng(choices.map((c) => ({ label: String(c.choice), address: c.address }))), `profile address choices: ${choices.map((c) => `${c.choice} = ${c.address}`).join(", ")}`));
      for (const c of shown) (c as any).identiconText = blockieText(c.profile);
    } catch (e) {
      warnings.push(`identicons not rendered: ${(e as Error).message}`);
    }
    const say = choices.length === 1
      ? `This will be my profile's address: ${choices[0].address}. It stays the same on every network.`
      : [
          `My profile needs an address. It's permanent and the same on every network. I've prepared ${choices.length} options:`,
          ...choices.map((c) => `${c.choice} · ${c.short.replaceAll("..", "…")}`),
          "",
          (media.length ? "The picture shows each address's pattern with its number. Apps show that pattern next to an address so it's easy to recognise at a glance. " : "") +
            "Which number do you like? It's only a matter of taste, everything else is identical. If you don't mind, I'll take number 1. You can still add a real profile picture later.",
        ].join("\n");
    return {
      media,
      data: {
        seed: a.salt ? undefined : seed,
        controller,
        preset: a.preset ?? (a.permissions || a.bits ? undefined : "agent-owner"),
        permissions: { hex: d.hex, names: d.names },
        implementations: first.implementations,
        factory: first.factory,
        factoryVersion: factoryVersion(first.factory),
        postDeploymentModule: first.postDeploymentModule,
        candidates,
        choices,
        say,
        onChainCrossCheck: onChain,
        reproduce: a.salt ? undefined : `up account precompute --seed ${seed} --count ${a.count} --controller ${controller}${a.preset ? ` --preset ${a.preset}` : ""}`,
        next: [
          "Tell the human `say` and attach the one picture in `media` in the same message (text first, then the picture). Never send separate unlabelled identicons, never send a picture without its explanation, never list full addresses (see references/onboarding-ux.md, step 3). After their choice, confirm it with the full address from `choices`.",
          `The human answers with a choice number n: deploy candidate n-1, i.e. up account deploy --seed ${seed} --candidate <n-1> --chain <id>   (or --salt <salt>)`,
        ],
      },
      text: [
        `${candidates.length} candidate profile address(es) for controller ${controller} (same on every chain with these inputs):`,
        ...candidates.map((c) => `  choice ${c.index + 1} = candidate [${c.index}] ${c.profile}   salt ${c.salt}`),
        a.salt ? "" : `seed (keep it to reproduce): ${seed}`,
        "Tell the human data.say with the attached picture.",
      ].filter(Boolean).join("\n"),
      warnings,
    };
  },
});

/** The manifest `account deploy` uses: a saved one (keeping its factory) or a new V2 one. Exported for tests. */
export async function manifestFor(ctx: VerbContext, a: Record<string, any>, chainId: number) {
  let salt: Hex | undefined = a.salt;
  let seed: Hex | undefined;
  let candidateIndex: number | undefined;
  if (!salt && a.seed) {
    if (a.candidate === undefined) throw new UpError("BAD_ARGS", "--seed needs --candidate <index>");
    seed = a.seed;
    candidateIndex = a.candidate;
    salt = candidateSalts(a.seed, 1, a.candidate)[0];
  }
  if (salt) {
    // same derivation as account precompute: the default key, whichever key pays gas on this chain
    const controller = a.controller ? addressArg(a.controller, "controller") : await defaultControllerAddress(ctx);
    const inputs = lsp23InputsFrom(a, controller, salt);
    const plan = planDeployment(inputs);
    const existing = await loadManifest(ctx.home, plan.profile);
    if (existing && verifyManifest(existing).ok) return existing;
    // A profile created before V2 with these inputs keeps its V1 factory: its address depends on it.
    // Replaying it by seed/salt must never turn it into a new profile at a V2 address.
    const v1 = await loadManifest(ctx.home, planDeployment({ ...inputs, factory: LSP.LSP23_FACTORY }).profile);
    if (v1 && verifyManifest(v1).ok && factoryVersion(planFactory(v1.plan)) === "v1") return v1;
    // new profiles: V2 (resolveImplementations' default)
    return manifestFromPlan(inputs, plan, { seed, candidateIndex });
  }
  const profile = await ctx.identity(a.profile);
  const here = await ctx.profile(a.profile, chainId);
  if (here !== profile) {
    throw new UpError("BAD_ARGS", `your profile ${profile} is linked to ${here} on chain ${chainId}: it already exists there at that address, so there is nothing to replay`, { hint: `check it with: up account info --chain ${chainId}; remove the link only if it is wrong: up profile link --unlink --chain ${chainId} --approval "<the code from their reply>"` });
  }
  const m = await loadManifest(ctx.home, profile);
  if (!m) throw new UpError("BAD_ARGS", `no deployment manifest for ${profile}`, { hint: "deploy a new profile with --salt or --seed/--candidate (see up account precompute), or copy the manifest file of that profile into profiles/; a profile this agent did not create must be deployed on a new chain by the human (same inputs, same address)" });
  return m;
}

defineVerb({
  name: "account deploy",
  group: "account",
  summary: "Deploy the agent's Universal Profile via LSP23 (UP + Key Manager + URD in one transaction), or replay a saved manifest on another chain (same address).",
  description:
    "J1: the agent's controller becomes the main controller with agent-owner permissions (ALL_PERMISSIONS). New profiles use the LSP23 factory V2 (on a chain without it, it stops with NOT_DEPLOYED details.reason factory-v2-missing, never falling back to V1; up chains verify shows whether a chain has it). Verifies that the deployed addresses equal the precomputed ones and runs smoke reads (owner = KM, KM.target() = UP, permissions, URD). The agent's key for that chain pays gas. Without --salt/--seed it replays the saved manifest of the profile on --chain through the factory it was created with (V1 for profiles created before V2): the same profile, the same address, one more chain. If the address already holds a contract there, it is accepted only when the factory's deployment event matches the manifest byte for byte and pendingOwner() is zero; otherwise NOT_SUPPORTED details.reason address-taken (tell the human details.say; never use that address there). Afterwards, recommend adding a human controller: up controller add <human> --preset human-admin.",
  risk: "write",
  params: [
    { name: "salt", type: "string", description: "32-byte salt of the chosen candidate." },
    { name: "seed", type: "string", description: "Seed from up account precompute (with --candidate)." },
    { name: "candidate", type: "integer", description: "Candidate index for --seed." },
    { name: "creation-tx", type: "string", description: "Only when the profile's address on --chain already holds a contract that could not be confirmed (details.reason adoption-unverified): the hash of the transaction that created it there, from a block explorer. Its receipt is read from the chain and checked like any other; it never makes a mismatch acceptable." },
    ...LSP23_PARAMS,
  ],
  async run(ctx, a) {
    await ctx.config();
    const chainId = ctx.chainId(a.chain);
    if (a["creation-tx"] !== undefined && !/^0x[0-9a-fA-F]{64}$/.test(a["creation-tx"])) throw new UpError("BAD_ARGS", "--creation-tx must be a 32-byte transaction hash");
    const m = await manifestFor(ctx, a, chainId);
    // nobody could ever add/edit controllers or change ownership of such a profile: only the human's code
    const locks = (BigInt(m.permissions) & ADMIN_PERMISSIONS) === 0n && !(m.extraControllers ?? []).some((c) => (BigInt(c.permissions) & ADMIN_PERMISSIONS) !== 0n);
    // gas is paid by the agent's key for this chain; the profile's first controller is the manifest's
    const signer = await ctx.signer(chainId);
    const out = await deployFromManifest(locks ? humanRequired(ctx, LOCK_REASON) : ctx, signer, m, chainId, "account deploy", { creationTx: a["creation-tx"] });
    const warnings: string[] = [];
    if (getAddress(m.controller) !== signer.address && !(m.extraControllers ?? []).some((c) => getAddress(c.address) === signer.address)) {
      warnings.push(`on chain ${chainId} the agent signs with ${signer.address}, but the profile's initial controller there is ${getAddress(m.controller)} (it is part of the address): the agent's key for this chain is not a controller until it is added (up controller add ${signer.address} --chain ${chainId}, signed by an admin controller), or switch this chain back to the initial key: up key activate ${getAddress(m.controller)} --chain ${chainId}`);
    }
    // a dry run writes nothing, whatever the status (a profile that already exists answers "already-deployed" in a dry run too)
    if (!ctx.flags.dryRun && out.status !== "dry-run") {
      const cfg: UpConfig = { ...(await ctx.config()) };
      if (!cfg.defaultProfile) {
        cfg.defaultProfile = m.profile;
        await ctx.saveConfig(cfg);
      }
      // The agent's own profile exists now: a first policy.json nobody changed is named Own account (same limits; S5).
      // Only after a deployment this very call sent and saw confirmed ("deployed": the transaction of the key in use
      // on this network, checked afterwards), of a profile whose first controller is that key, and which is the
      // profile this folder acts for. Never for a profile that was already there (anyone's, also in a dry run), one
      // deployed for another controller, or any other status: naming a level otherwise takes the human's LEVEL code.
      const ownFresh = out.status === "deployed" && typeof out.txHash === "string" && getAddress(m.controller) === signer.address && cfg.defaultProfile?.toLowerCase() === m.profile.toLowerCase();
      if (ownFresh) await chooseOwnAccount(ctx.home);
      if (getAddress(m.controller) === signer.address && !(m.extraControllers ?? []).length) warnings.push("the agent's key is the only admin controller: if it is lost, control is lost. Recommended now: up controller add <human address> --preset human-admin (shares no key, the address stays the same)");
    }
    // a new profile on the metadata chain (LUKSO mainnet) has no name or pictures yet: offer them (optional)
    const metadataNext = out.status === "deployed" && chainId === metadataHooks().defaultChainId && !m.lsp3 ? ["ask the human whether they want a profile name, description, profile picture and background image (all optional, can be done later): up profile metadata set --dry-run, show the preview, then on their go with --yes (inside the limits: no code)"] : [];
    // What the human hears next, and what the agent does: the agent's key always sends and pays
    // the deployment. Without this, agents filled the gap with wallet habits ("sign it in your wallet").
    const chainName = (() => { try { return ctx.registry.chain(chainId).name; } catch { return `chain ${chainId}`; } })();
    const g = out.gas;
    const noWallet = `Never ask the human to sign, connect a wallet, pick a wallet app or pay the deployment: your key ${signer.address} sends and pays it.`;
    let say: string | undefined;
    let next: string[] | undefined;
    if (out.status === "dry-run" && g && g.enough) {
      say = `Everything is ready to create my profile on ${chainName}. I send and pay this myself from my gas address (it uses at most ${g.maxCost} ${g.symbol} of the ${g.balance} ${g.symbol} there), so you don't need to sign anything. Shall I create it now?`;
      next = ["When they say go: run the same command without --dry-run, with --yes. Creating my own profile is inside my own limits: no code is needed, and their go is part of the conversation, not an approval. Only if it answers with details.approval (their limits do not cover it): show details.approval.say and wait for the code.", noWallet];
    } else if (out.status === "dry-run" && g) {
      say = `To create my profile on ${chainName} I need a little gas on my gas address first. You only send a small amount once; you don't sign or approve anything else.`;
      next = [`Run up funding suggest --chain ${chainId} and send its text together with the one QR of your gas address ${g.payer} (references/onboarding-ux.md, step 4). At least ${g.suggestedFunding ?? g.missing} ${g.symbol} is needed for the deployment itself.`, "When the gas has arrived, run this dry run again, then ask whether to create the profile.", noWallet];
    } else if (out.status === "deployed") {
      say = `Done! My profile now exists on ${chainName}:\n${m.profile}`;
      next = [
        "Send the profile address with its QR (up display address <profile> --chain <id>) and say where money for the profile goes: the profile address, never the gas address.",
        ...metadataNext,
        "Later, once, offer the human a backup of the account (a file plus a password they keep safe, restorable by you on a new machine; Universal Profile app and extension versions that do not read secrets.iterations need a --legacy copy): run up backup list; if data.ask is set, ask its question (references/onboarding.md, \"Backup\"). A new key or profile makes it ask again.",
      ];
    } else if (out.status === "already-deployed") {
      say = `My profile already exists on ${chainName}:\n${m.profile}`;
      next = metadataNext;
    }
    return {
      data: { ...out, manifestSaved: out.status !== "dry-run", sentBy: signer.address, ...(say ? { say } : {}), next: next?.length ? next : undefined },
      text: [
        `${out.status === "dry-run" ? "DRY RUN — " : ""}profile ${m.profile} (${out.status}) on chain ${chainId}`,
        `key manager ${m.keyManager}`,
        `sent and paid by the agent's key ${signer.address}; the human signs nothing`,
        g ? `gas: up to ${g.maxCost} ${g.symbol}; the agent's key holds ${g.balance} ${g.symbol}${g.enough ? "" : ` (not enough: needs about ${g.suggestedFunding ?? g.missing} ${g.symbol} more)`}` : "",
        out.txHash ? `tx ${out.txHash}` : "",
        out.verified ? `checks: ${Object.entries(out.verified).map(([k, v]) => `${k}=${v ? "ok" : "FAIL"}`).join(", ")}` : "",
        say ? `say: ${say}` : "",
        ...(next ?? []).map((n) => `next: ${n}`),
      ].filter(Boolean).join("\n"),
      warnings,
    };
  },
});

defineVerb({
  name: "account manifest show",
  group: "account",
  summary: "Show the deployment manifest of a profile (factory, implementations, salt, init data, controller, permissions, chains, tx hashes).",
  risk: "local",
  params: [],
  async run(ctx, a) {
    const profile = await ctx.identity(a.profile); // manifests belong to the profile's identity, not to one chain
    const m = await loadManifest(ctx.home, profile);
    if (!m) throw new UpError("BAD_ARGS", `no deployment manifest stored for ${profile}`, { hint: "only profiles deployed (or precomputed + deployed) by this skill have one" });
    const v = verifyManifest(m);
    const factory = { address: planFactory(m.plan), version: factoryVersion(planFactory(m.plan)) };
    return { data: { manifest: m, consistent: v.ok, factory }, text: `profile ${m.profile}, key manager ${m.keyManager}, controller ${m.controller} (${m.permissionNames.join(", ")}), LSP23 factory ${factory.version.toUpperCase()} ${factory.address} (kept on every chain), deployed on chain(s): ${m.chains.join(", ") || "none yet"}; manifest ${v.ok ? "consistent" : "INCONSISTENT"}` };
  },
});

defineVerb({
  name: "account manifest export",
  group: "account",
  summary: "Export the deployment manifest as portable JSON (to stdout or a file) so the same profile can be reproduced on other chains or machines.",
  description:
    "With --out the manifest is written to a NEW file (0600): an existing file, a symbolic link, a path inside the state folder, a key-like file name or a missing folder is refused, and nothing is ever overwritten. Writing the file needs --yes (or a human --approval) and is recorded in the audit log.",
  risk: "local",
  changesState: true, // --out writes a file
  params: [{ name: "out", type: "string", description: "New file to write (0600; must not exist; its folder must exist; not inside the state folder). Default: return the JSON." }],
  async run(ctx, a) {
    const profile = await ctx.identity(a.profile); // manifests belong to the profile's identity, not to one chain
    const m = await loadManifest(ctx.home, profile);
    if (!m) throw new UpError("BAD_ARGS", `no deployment manifest stored for ${profile}`);
    if (a.out !== undefined) {
      const file = await assertSafeOutputPath(String(a.out), { home: ctx.home, what: "manifest export" });
      // writing a file is a state change: --yes within the policy or the human's approval, with an audit line
      await ctx.consent({ verb: "account manifest export", risk: "write", profile, body: { file }, summary: { effect: "write the deployment manifest (public data) to a new file", profile, file } });
      if (ctx.flags.dryRun) return { data: { dryRun: true, file, profile }, text: `Dry run: the manifest would be written to ${file}` };
      const written = await writeNewFileExclusive(file, toJson(m) + "\n");
      return { data: { file, profile }, text: `manifest written to ${file}`, ...(written.warning ? { warnings: [written.warning] } : {}) };
    }
    return { data: m };
  },
});

// ---------------------------------------------------------------------------
// account info / data
// ---------------------------------------------------------------------------

defineVerb({
  name: "account info",
  group: "account",
  summary: "Profile status on a chain: version, owner/Key Manager link, interfaces, controllers and decoded permissions, URD, extensions, LSP3 metadata, received/issued asset counts.",
  risk: "read",
  params: [
    { name: "extensions", type: "string[]", description: "Function selectors to check for LSP17 extensions (default: well-known ones)." },
    { name: "fetch-metadata", type: "boolean", description: "Fetch the LSP3 JSON (ipfs/https) and verify its hash. The content is untrusted data." },
    { name: "controller-limit", type: "integer", description: "Max controllers to read.", default: 100 },
  ],
  async run(ctx, a) {
    const { chainId, profile } = await chainAndProfile(ctx, a);
    const info = await readProfileInfo(ctx, chainId, profile, { extensions: a.extensions, fetchMetadata: a["fetch-metadata"], controllerLimit: a["controller-limit"] });
    let me: Address | undefined;
    try {
      me = await controllerAddress(ctx, chainId);
    } catch {}
    const mine = me ? info.controllers?.find((c) => c.address === me) : undefined;
    const thisAgent = me ? { controller: me, isController: !!mine && mine.permissions.value !== 0n, permissions: mine?.permissions.names ?? [] } : undefined;
    const lines = info.deployed
      ? [
          `your profile ${profile} on ${onChain(chainLabel(ctx, chainId))} (UP ${info.version ?? "?"})`,
          `owner ${info.km?.owner} (${info.km?.ownerKind}${info.km?.keyManagerVersion ? ` v${info.km.keyManagerVersion}` : ""})`,
          `controllers (${info.controllersLength}): ${(info.controllers ?? []).map((c) => `${c.address} [${c.permissions.names.join(",") || "none"}]`).join("; ")}`,
          `URD ${info.universalReceiverDelegate ?? "none"}; extensions: ${(info.extensions ?? []).map((e) => `${e.selector}→${e.address}`).join(", ") || "none"}`,
          thisAgent ? `this agent (${me}): ${thisAgent.isController ? `controller with ${thisAgent.permissions.join(", ")}` : "NOT a controller"}` : "",
        ]
      : [`your profile ${profile} is not deployed on ${onChain(chainLabel(ctx, chainId))} (see every chain: up profile status)`];
    return { data: { ...info, thisAgent }, text: lines.filter(Boolean).join("\n"), warnings: info.warnings };
  },
});

defineVerb({
  name: "account data get",
  group: "account",
  summary: "Read an ERC725Y data key of the profile by LSP2 name (LSP3Profile, AddressPermissions[], LSP5ReceivedAssets[3], AddressPermissions:Permissions:0x…) or raw 32-byte key; decodes with the bundled schemas.",
  risk: "read",
  params: [
    { name: "key", type: "string", description: "Key name or 32-byte hex key.", positional: 0, required: true },
    { name: "parts", type: "string[]", description: "Dynamic key parts for names with <placeholders>." },
    { name: "limit", type: "integer", description: "Max elements when reading a whole LSP2 array (Name[]).", default: 50 },
  ],
  async run(ctx, a) {
    const { chainId, profile } = await chainAndProfile(ctx, a);
    let r;
    try {
      r = resolveDataKey(a.key, a.parts);
    } catch (e) {
      throw new UpError("BAD_ARGS", (e as Error).message);
    }
    const raw = await getData(ctx, chainId, profile, r.key);
    const out: Record<string, unknown> = { chainId, profile, key: r.key, name: r.name, raw, value: decodeDataValue(r, raw), routing: classifyDataKey(r.key) };
    if (r.isArrayLength) {
      const len = parseArrayLength(raw);
      const n = Number(len < BigInt(a.limit) ? len : BigInt(a.limit));
      const keys = Array.from({ length: n }, (_, i) => (r.key.slice(0, 34) + BigInt(i).toString(16).padStart(32, "0")) as Hex);
      out.length = len.toString();
      out.elements = await getDataBatch(ctx, chainId, profile, keys);
      out.truncated = BigInt(n) < len;
    }
    return { data: out, text: `${r.name ?? r.key} = ${typeof out.value === "string" ? out.value : JSON.stringify(out.value)}` };
  },
});

defineVerb({
  name: "account data set",
  group: "account",
  summary: "Write ERC725Y data on the profile (by LSP2 name or raw key); shows which LSP6 permission each key needs, simulates, then sends setData/setDataBatch.",
  description: "Permission routing (LSP6SetDataModule): AddressPermissions* keys → ADDCONTROLLER/EDITPERMISSIONS; LSP1UniversalReceiverDelegate* → ADD/CHANGE URD; LSP17Extension:* → ADD/CHANGEEXTENSIONS (SUPER_SETDATA does not bypass); any other key → SETDATA + AllowedERC725YDataKeys, or SUPER_SETDATA. Keys of the first three classes are admin actions.",
  risk: "write",
  params: [
    { name: "key", type: "string", description: "Key name or 32-byte hex key.", positional: 0 },
    { name: "value", type: "json", description: "Value: JSON for schema-encoded keys (e.g. an address, an array, a VerifiableURI object) or raw hex bytes. Use 0x to delete.", positional: 1 },
    { name: "parts", type: "string[]", description: "Dynamic key parts for names with <placeholders>." },
    { name: "pairs", type: "json", description: 'Several writes at once: [{"key":"…","value":…,"parts":[…]}].' },
    ...PATH_PARAMS,
  ],
  async run(ctx, a) {
    const { chainId, profile } = await chainAndProfile(ctx, a);
    const items: { key: string; value: unknown; parts?: string[] }[] = a.pairs ? (Array.isArray(a.pairs) ? a.pairs : []) : a.key !== undefined ? [{ key: a.key, value: a.value, parts: a.parts }] : [];
    if (!items.length) throw new UpError("BAD_ARGS", "pass <key> <value> or --pairs");
    const keys: Hex[] = [];
    const values: Hex[] = [];
    const routing = [];
    for (const it of items) {
      if (it.value === undefined) throw new UpError("BAD_ARGS", `missing value for ${it.key}`);
      let r;
      let v: Hex;
      try {
        r = resolveDataKey(String(it.key), it.parts);
        v = it.value === "0x" ? "0x" : encodeDataValue(r, it.value);
      } catch (e) {
        throw new UpError("BAD_ARGS", (e as Error).message);
      }
      keys.push(r.key);
      values.push(v);
      routing.push({ name: r.name, ...classifyDataKey(r.key) });
    }
    const req: ExecRequestExt = { chainId, profile, payload: setDataPayload(keys, values), verb: "account data set", summaryExtra: { dataWrites: routing.map((x, i) => ({ ...x, value: values[i] })) } };
    const out = await executeAuto(ctx, req, execOptions(a));
    return { data: out, text: outcomeText(out), warnings: out.warnings };
  },
});

// ---------------------------------------------------------------------------
// extensions / URD (admin)
// ---------------------------------------------------------------------------

async function sendPayload(ctx: VerbContext, a: Record<string, any>, verb: string, keys: Hex[], values: Hex[], summaryExtra: Record<string, unknown>) {
  const { chainId, profile } = await chainAndProfile(ctx, a);
  const out = await executeAuto(ctx, { chainId, profile, payload: setDataPayload(keys, values), verb, summaryExtra } as ExecRequestExt, execOptions(a));
  return { data: out, text: outcomeText(out), warnings: out.warnings };
}

defineVerb({
  name: "account extensions add",
  group: "account",
  summary: "Register an LSP17 extension contract for a function selector on the profile (admin: ADDEXTENSIONS/CHANGEEXTENSIONS).",
  risk: "admin",
  params: [
    { name: "selector", type: "string", description: "bytes4 function selector.", positional: 0, required: true },
    { name: "address", type: "string", description: "Extension contract.", positional: 1, required: true },
    { name: "forward-value", type: "boolean", description: "Append 0x01 so the profile forwards msg.value to the extension." },
    ...PATH_PARAMS,
  ],
  async run(ctx, a) {
    const ext = addressArg(a.address, "address");
    const { chainId } = await chainAndProfile(ctx, a);
    if (!(await hasCode(ctx, chainId, ext))) throw new UpError("BAD_ARGS", `${ext} has no code on chain ${chainId}`);
    let key: Hex;
    try {
      key = extensionKey(a.selector);
    } catch (e) {
      throw new UpError("BAD_ARGS", (e as Error).message);
    }
    const value = (ext.toLowerCase() + (a["forward-value"] ? "01" : "")) as Hex;
    return sendPayload(ctx, a, "account extensions add", [key], [value], { extension: { selector: a.selector, address: ext, forwardsValue: !!a["forward-value"], note: "the extension answers calls to this selector on the profile; it is called with CALL (not delegatecall) and cannot change the profile's storage" } });
  },
});

defineVerb({
  name: "account extensions remove",
  group: "account",
  summary: "Remove the LSP17 extension registered for a selector (admin: CHANGEEXTENSIONS).",
  risk: "admin",
  params: [{ name: "selector", type: "string", description: "bytes4 function selector.", positional: 0, required: true }, ...PATH_PARAMS],
  async run(ctx, a) {
    let key: Hex;
    try {
      key = extensionKey(a.selector);
    } catch (e) {
      throw new UpError("BAD_ARGS", (e as Error).message);
    }
    return sendPayload(ctx, a, "account extensions remove", [key], ["0x"], { extension: { selector: a.selector, removed: true } });
  },
});

defineVerb({
  name: "account urd set",
  group: "account",
  summary: "Set the profile's LSP1 Universal Receiver Delegate (admin: ADD/CHANGEUNIVERSALRECEIVERDELEGATE) and grant it SUPER_SETDATA + REENTRANCY as a controller.",
  risk: "admin",
  params: [
    { name: "address", type: "string", description: "URD contract (e.g. the canonical LSP1UniversalReceiverDelegateUP).", positional: 0, required: true },
    { name: "grant", type: "boolean", description: "Also add the URD as a controller with SUPER_SETDATA + REENTRANCY (needed to maintain LSP5/LSP10).", default: true },
    ...PATH_PARAMS,
  ],
  async run(ctx, a) {
    const urd = addressArg(a.address, "address");
    const { chainId, profile } = await chainAndProfile(ctx, a);
    if (!(await hasCode(ctx, chainId, urd))) throw new UpError("BAD_ARGS", `${urd} has no code on chain ${chainId}`);
    const keys: Hex[] = [DATA_KEYS.LSP1UniversalReceiverDelegate];
    const values: Hex[] = [urd.toLowerCase() as Hex];
    const warnings: string[] = [];
    if (a.grant) {
      const state = await readControllers(ctx, chainId, profile);
      const cur = state.controllers.find((c) => c.address === urd);
      if (!cur || cur.permissions.value === 0n) {
        const ws = buildAddController(state, urd, { permissions: getPreset("urd").permissions });
        keys.push(...ws.keys);
        values.push(...ws.values);
      }
    }
    const old = await getData(ctx, chainId, profile, DATA_KEYS.LSP1UniversalReceiverDelegate);
    if (old && old.length === 42 && getAddress(old) !== urd) warnings.push(`the previous URD ${getAddress(old)} keeps its controller permissions; remove them with: up controller remove ${getAddress(old)}`);
    const r = await sendPayload(ctx, a, "account urd set", keys, values, { universalReceiverDelegate: urd, grantedPermissions: a.grant ? "SUPER_SETDATA, REENTRANCY" : "none" });
    return { ...r, warnings: [...(r.warnings ?? []), ...warnings] };
  },
});

// ---------------------------------------------------------------------------
// profile join (J2 / any existing profile) + permissions recommend
// ---------------------------------------------------------------------------

export const RECOMMEND_PARAMS = [
  { name: "level", type: "string" as const, description: "Autonomy level preset (default ask-me: only what you tick, no token-wide CALL).", enum: ["look", "social", "ask-me", "budget", "own-account"] },
  { name: "preset", type: "string" as const, description: "A named preset instead of a level (agent-operator: worst case, it can move every token and NFT in the profile).", enum: ["agent-operator", "agent-reader", "agent-owner", "human-admin"] },
  { name: "allowed-calls", type: "json" as const, description: 'Explicit AllowedCalls entries (replace the preset default): [{"callTypes":["CALL","VALUE"],"address":"0x…","standard":"*","selector":"*"}].' },
  { name: "allow-targets", type: "json" as const, description: 'Extra targets appended to the preset default: [{"address":"0x…","callTypes":["CALL","VALUE"],"selector":"0x…"}].' },
  { name: "allowed-keys", type: "string[]" as const, description: "Data keys the agent may write (names like LSP3Profile or hex keys/prefixes)." },
  { name: "with-4337", type: "boolean" as const, description: "Include the ERC-4337 permission bit (only if the user explicitly wants the opt-in 4337 module)." },
];

export function recommendationOptions(a: Record<string, any>): RecommendationOptions {
  let allowedKeys: string[] | undefined;
  if (a["allowed-keys"]) {
    try {
      allowedKeys = (a["allowed-keys"] as string[]).map((k) => allowedKeyFor(k));
    } catch (e) {
      throw new UpError("BAD_ARGS", (e as Error).message);
    }
  }
  if (a["allowed-calls"] !== undefined && !Array.isArray(a["allowed-calls"])) throw new UpError("BAD_ARGS", "--allowed-calls must be a JSON array");
  if (a["allow-targets"] !== undefined && !Array.isArray(a["allow-targets"])) throw new UpError("BAD_ARGS", "--allow-targets must be a JSON array");
  if (a.preset !== undefined && a.level !== undefined) throw new UpError("BAD_ARGS", "pass --level or --preset, not both");
  return { ...(a.preset !== undefined ? { preset: a.preset } : { level: a.level ?? "ask-me" }), allowedCalls: a["allowed-calls"], allowTargets: a["allow-targets"], allowedDataKeys: allowedKeys, with4337: a["with-4337"] === true };
}

/** recommendationOptions with the level's on-chain preset (lazy chunk lib/autonomy.mjs). */
export async function levelOptions(a: Record<string, any>): Promise<RecommendationOptions> {
  const o = recommendationOptions(a);
  return o.level === undefined ? o : { ...o, levelPreset: (await import("../verbs/autonomy-run.ts")).levelPreset(o.level, o) };
}

interface ChainJoinStatus {
  chainId: number;
  /** The profile's address on this chain (differs from the joined address only when linked). */
  profile?: Address;
  /** The agent's key checked on this chain (its chain-specific key, else the default key). */
  controller?: Address;
  deployed: boolean;
  keyManager?: Address;
  ownerKind?: string;
  authorised: boolean;
  permissions?: string[];
  hasRecommended?: boolean;
  missing?: string[];
  otherControllers?: { address: Address; permissions: string[] }[];
  error?: string;
}

async function joinStatus(ctx: VerbContext, chainId: number, identity: Address, recommendedBits: bigint): Promise<ChainJoinStatus> {
  let me: Address | undefined;
  let profile = identity;
  try {
    me = await controllerAddress(ctx, chainId);
    profile = await ctx.profile(identity, chainId);
    const where = { chainId, ...(profile !== identity ? { profile } : {}), controller: me };
    if (!(await hasCode(ctx, chainId, profile))) return { ...where, deployed: false, authorised: false };
    const km = await resolveKeyManager(ctx, chainId, profile);
    const ctl = await readControllers(ctx, chainId, profile);
    const mine: ControllerInfo | undefined = ctl.controllers.find((c) => c.address === me) ?? (await readControllerPermissions(ctx, chainId, profile, me));
    const value = mine?.permissions.value ?? 0n;
    const missing = decodePermissions(recommendedBits & ~value).names;
    return {
      ...where,
      deployed: true,
      keyManager: km.keyManager,
      ownerKind: km.ownerKind,
      authorised: value !== 0n && !!km.keyManager,
      permissions: mine?.permissions.names ?? [],
      hasRecommended: missing.length === 0,
      missing,
      otherControllers: ctl.controllers.filter((c) => c.address !== me).map((c) => ({ address: c.address, permissions: c.permissions.names })),
    };
  } catch (e) {
    return { chainId, controller: me, deployed: false, authorised: false, error: (e as Error).message };
  }
}

defineVerb({
  name: "profile join",
  group: "account",
  summary: "Join ANY existing Universal Profile (relayer-created or the human's own): checks per chain whether this agent's controller is authorised, and prints the recommended permission set to hand to the human.",
  description:
    "Resolves the Key Manager on each chain, lists who controls the profile, checks this agent's controller permissions, and outputs the recommended permissions (agent-operator by default) as plain text + JSON for the relayer dashboard or the human's wallet. Making it the default profile (--set-default, on by default) or saving --alias needs the human's approval (--approval \"<the code from their reply>\"); without it the checks still run and the config is left unchanged (data.configChange says which). Re-run after the human granted permissions to verify on-chain.",
  risk: "read",
  changesState: true, // records the join; with the human's approval sets the default profile / alias
  params: [
    { name: "address", type: "string", description: "Universal Profile address.", positional: 0, required: true },
    { name: "chains", type: "string[]", description: "Chains to check (default: configured chains, else the default chain)." },
    { name: "alias", type: "string", description: "Optional alias for the profile." },
    { name: "set-default", type: "boolean", description: "Make it the default profile.", default: true },
    ...RECOMMEND_PARAMS,
  ],
  async run(ctx, a) {
    const cfg: UpConfig = { ...(await ctx.config()) };
    const profile = addressArg(a.address, "address");
    await readProfileRecord(ctx.home, profile); // a damaged record stops here, before the config changes (its update below would refuse it)
    const me = await defaultControllerAddress(ctx);
    const chainIds: number[] = a.chains?.length ? (a.chains as string[]).map((c) => ctx.registry.chain(c).chainId) : a.chain ? [ctx.chainId(a.chain)] : cfg.chains?.length ? cfg.chains : cfg.defaultChain ? [cfg.defaultChain] : [];
    if (!chainIds.length) throw new UpError("BAD_ARGS", "no chain selected", { hint: "pass --chains 42,8453 or set: up config set chains 42" });
    const opts = await levelOptions(a);
    const rec = recommend(me, profile, opts);
    // after an authorization link (permissions authorize-link) the human approved exactly that request:
    // compare with it on its network instead of the general recommendation (unless options were given)
    const explicit = a.preset !== undefined || a["allowed-calls"] !== undefined || a["allow-targets"] !== undefined || a["allowed-keys"] !== undefined || a["with-4337"] === true;
    const link = explicit ? undefined : await latestAuthorizeRequest(ctx.home, me, profile);
    const baseline = (c: number) => (link && link.chainId === c ? BigInt(link.permissions) : BigInt(rec.permissions.hex));
    // one account, many chains: each chain is checked on its own (in parallel; one failing RPC does not hide the others)
    const statuses = await Promise.all(chainIds.map((c) => joinStatus(ctx, c, profile, baseline(c))));
    // Making it the default profile or saving an alias decides which profile the agent acts for: the human's
    // approval (SKILL-12). The read/verify part above never needs it; without approval the config stays as it was.
    if (a.alias && isAddress(a.alias, { strict: false })) throw new UpError("BAD_ARGS", "alias must not look like an address");
    const setDefault = a["set-default"] === true && cfg.defaultProfile?.toLowerCase() !== profile.toLowerCase();
    const setAlias = !!a.alias && cfg.aliases?.[a.alias]?.toLowerCase() !== profile.toLowerCase();
    const configWarnings: string[] = [];
    let configChange: { status: "unchanged" | "saved" | "needs-approval" | "dry-run"; confirmation?: unknown; approval?: unknown; hint?: string } = { status: "unchanged" };
    if (setDefault || setAlias) {
      const summary = {
        effect: [setDefault ? `use ${profile} as the default profile${cfg.defaultProfile ? ` instead of ${cfg.defaultProfile}` : ""}` : "", setAlias ? `save the alias ${a.alias} for ${profile}${cfg.aliases?.[a.alias] ? ` (replaces ${cfg.aliases[a.alias]})` : ""}` : ""].filter(Boolean).join("; "),
        profile,
      };
      try {
        const d = await ctx.consent({ verb: "profile join", risk: "config", summary });
        configChange = { status: ctx.flags.dryRun ? "dry-run" : "saved", ...(d.approval ? { approval: d.approval } : {}) };
      } catch (e) {
        if (!(e instanceof UpError && e.code === "CONSENT_REQUIRED")) throw e;
        const det = e.details as { confirmation?: unknown; approval?: { say?: string; reply?: string } } | undefined;
        configChange = { status: "needs-approval", confirmation: det?.confirmation, ...(det?.approval ? { approval: det.approval } : {}), hint: e.hint };
        configWarnings.push(`not saved as ${[setDefault ? "the default profile" : "", setAlias ? `alias ${a.alias}` : ""].filter(Boolean).join(" or ")}: that needs the human's CONFIG code. Show them configChange.approval.say and re-run with --approval "<the code from their reply>"`);
      }
      if (configChange.status === "saved") {
        if (setDefault) cfg.defaultProfile = profile;
        if (setAlias) cfg.aliases = { ...(cfg.aliases ?? {}), [a.alias]: profile };
        await ctx.saveConfig(cfg);
      }
    }
    await updateProfileRecord(ctx.home, profile, (latest) => ({ joined: { at: latest.joined?.at ?? new Date().toISOString(), checkedAt: new Date().toISOString(), controller: me, chains: statuses.map((s) => ({ chainId: s.chainId, authorised: s.authorised, deployed: s.deployed, controller: s.controller })) } }));
    const pending = statuses.filter((s) => s.deployed && !s.authorised);
    // chains where the agent signs with its own chain-specific key need that key authorised, not the default one
    const otherKeys = [...new Set(pending.map((s) => s.controller).filter((c): c is Address => !!c && c !== me))];
    const label = (id: number) => onChain(chainLabel(ctx, id));
    // profile metadata lives on LUKSO mainnet: a profile without it gets the offer to add a name and pictures
    const md = await metadataPresence(ctx, profile);
    const metadata = { ...md, askHuman: md.deployed === true && md.hasMetadata === false };
    const lines = [
      `Your Universal Profile ${profile} — this agent's key: ${me}`,
      ...statuses.map((s) => `  ${label(s.chainId)}: ${!s.deployed ? `not deployed${s.error ? ` (${s.error})` : ""}` : s.authorised ? `AUTHORISED (${s.permissions!.join(", ")})${s.missing!.length ? `; ${link && link.chainId === s.chainId ? "not granted from your authorization link" : "missing recommended"}: ${s.missing!.join(", ")}` : ""}` : "NOT AUTHORISED yet"}${s.controller && s.controller !== me ? ` [key ${s.controller}]` : ""}${s.deployed && s.otherControllers?.length ? `; other controllers: ${s.otherControllers.length}` : ""}`),
      ...(link ? [`Compared on ${label(link.chainId)} with the authorization link you made on ${link.createdAt.slice(0, 10)} (${decodePermissions(link.permissions).names.join(", ")}); permissions check-grant compares the allowed calls and data keys too.`] : []),
      ...(pending.some((s) => !s.controller || s.controller === me) ? ["", `Hand this to the human (for ${pending.filter((s) => !s.controller || s.controller === me).map((s) => label(s.chainId)).join(", ")}):`, rec.text] : []),
      ...otherKeys.flatMap((k) => ["", `On ${pending.filter((s) => s.controller === k).map((s) => label(s.chainId)).join(", ")} the agent uses its key ${k}; hand this to the human for those chains:`, recommend(k, profile, opts).text]),
      ...(metadata.askHuman ? ["", `The profile has no profile metadata on ${md.chain} yet (no name, description or pictures). Ask the human whether they want to add a name, description, profile picture and background image (optional, can be done later): up profile metadata set --dry-run first.`] : []),
    ];
    const authorizeRequest = link ? { id: link.id, chainId: link.chainId, createdAt: link.createdAt, permissions: decodePermissions(link.permissions).names } : undefined;
    return { data: { profile, controller: me, chains: statuses, recommendation: rec, ...(authorizeRequest ? { authorizeRequest } : {}), defaultProfile: cfg.defaultProfile, configChange, metadata }, text: lines.join("\n"), ...(configWarnings.length ? { warnings: configWarnings } : {}) };
  },
});

defineVerb({
  name: "permissions recommend",
  group: "permissions",
  summary: "Recommended permission set for this agent's controller (by autonomy level, default ask-me) as plain text + JSON, without joining a profile.",
  risk: "local",
  params: [{ name: "controller", type: "string", description: "Controller address (default: this agent's)." }, ...RECOMMEND_PARAMS],
  async run(ctx, a) {
    await ctx.config();
    const chainId = a.chain ? ctx.chainId(a.chain) : undefined; // the key to authorise is the agent's key for that chain
    const me = a.controller ? addressArg(a.controller, "controller") : await controllerAddress(ctx, chainId);
    let profile: Address | undefined;
    try {
      profile = await ctx.profile(a.profile, chainId);
    } catch {}
    const rec = recommend(me, profile, await levelOptions(a));
    // keys are per chain: say which chains need a different address authorised
    const cfg = await ctx.config();
    const others = a.controller ? [] : chainControllerList(cfg).filter((k) => k.address !== me).map((k) => `on ${onChain(chainLabel(ctx, k.chainId))} it uses ${k.address}`);
    if (!a.controller && cfg.controller?.address && getAddress(cfg.controller.address) !== me) others.push(`on chains without their own key it uses its default key ${getAddress(cfg.controller.address)}`);
    const warnings = others.length ? [`this recommendation is for the agent's key ${me}; ${others.join("; ")} — run up permissions recommend --chain <id> for those chains`] : undefined;
    return { data: rec, text: rec.text, warnings };
  },
});

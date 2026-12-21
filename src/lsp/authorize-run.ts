// The code behind the authorization-link verbs (declared in verbs-authorize.ts; loaded when one of them runs).
import type { Address } from "viem";
import { UpError } from "../core/errors.ts";
import { releaseKeys } from "../core/json.ts";
import type { MediaFile, UpConfig, VerbContext, VerbResult } from "../core/types.ts";
import { readProfileRecord } from "../core/profile-record.ts";
import { controllerFor, localControllers } from "../signer/select.ts";
import { qrMatrix, qrPng } from "../display/qr.ts";
import { writeMedia } from "../display/media.ts";
import { blockiePng } from "../display/blockies.ts";
import { describeAllowedCall, isWildcardAddress, normaliseAllowedCall, type AllowedCall } from "./allowed.ts";
import { decodePermissions, explainPermissions, TOKEN_INTERFACE_IDS } from "./permissions.ts";
import { ADMIN_PERMISSIONS, CALLTYPE } from "./constants.ts";
import { readControllerPermissions, resolveKeyManager } from "./profile.ts";
import { hasCode } from "./read.ts";
import { authorizeRequestsFile, saveAuthorizeRequest, savedAuthorizeRequests } from "./authorize-store.ts";
import { AUTHORIZE_WEBSITE, authorizeDefaultChainId } from "./authorize-site.ts";
import {
  CAPABILITY_TEXT,
  LINK_LIMITS,
  LINK_REFUSED_PERMISSIONS,
  assertAuthorizeNetwork,
  authorizeBaseUrl,
  buildAuthorizeRequest,
  linkText,
  parseAuthorizeUrl,
  type AuthorizeRequest,
} from "./authorize-link.ts";

/** "own" when this agent created the profile (deployment manifest), "joined" when it was authorised on it. */
async function profileRole(ctx: VerbContext, profile: Address): Promise<"own" | "joined" | "unknown"> {
  const record = await readProfileRecord(ctx.home, profile);
  if (record.deployment) return "own";
  if (record.joined) return "joined";
  return "unknown";
}

function listWords(items: string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function humanAsks(req: AuthorizeRequest): string[] {
  const asks: string[] = req.capabilities.map((c) => CAPABILITY_TEXT[c].human);
  const fromCapabilities = new Set(req.capabilities.filter((c) => c !== "sign" && c !== "profile"));
  const customCalls = req.allowedCalls.entries.length > 0 && fromCapabilities.size === 0;
  if (customCalls) asks.push("call the specific contracts listed on the page");
  const customKeys = req.allowedDataKeys.keys.length > (req.capabilities.includes("profile") ? 1 : 0);
  if (customKeys) asks.push("change the profile data listed on the page");
  if (req.elevated.length) asks.push("have unrestricted access you would have to tick yourself on the page");
  return asks;
}

const NOT_GRANTED = [...LINK_REFUSED_PERMISSIONS];

/** permissions authorize-link */
/**
 * --level (plan WP2 "Levels", NEW-1): the on-chain preset of an autonomy level for the human's own profile. Look asks
 * for STATICCALL on token contracts only (no SIGN); Social for the follower registry and the profile picture data key;
 * Ask me only for what is ticked (--allow-targets, --allowed-keys, --for without tokens/nfts: no token-wide CALL).
 * Budget and Own account ask for nothing on the human's profile.
 */
/** The worst case of the levels that ask for something on the human's profile (plan WP2 "Levels"). */
const LEVEL_WORST_CASE: Record<string, string> = {
  look: "Nothing can be moved or signed.",
  social: "Unwanted follows or a changed profile picture.",
  "ask-me": "Whatever the ticked contracts allow, if the agent goes around the skill.",
};

export function levelLink(a: Record<string, any>): { capabilities?: string[]; allowTargets?: any[] } {
  const level = a.level as string | undefined;
  if (level === undefined) return { capabilities: a.for, allowTargets: a["allow-targets"] };
  const extra = (a.for?.length ?? 0) + (a["pay-to"]?.length ?? 0) + (a["allow-targets"]?.length ?? 0) + (a["allowed-keys"]?.length ?? 0) + (a.elevated?.length ?? 0);
  if (level === "budget" || level === "own-account") {
    throw new UpError("BAD_ARGS", `level ${level} needs no permission on the human's profile`, {
      hint: level === "budget" ? "Budget: the agent acts from its own profile; the human funds it, or gives it an LSP7 allowance from their wallet (authorizeOperator). Then: up policy preset budget" : "Own account: the agent's own profile (up profile create); nothing is asked on the human's profile",
    });
  }
  if ((level === "look" || level === "social") && extra) throw new UpError("BAD_ARGS", `level ${level} is a fixed preset: leave out --for, --pay-to, --allow-targets, --allowed-keys and --elevated (or use --level ask-me)`);
  if (level === "look") return { capabilities: [], allowTargets: [...TOKEN_INTERFACE_IDS.lsp7, ...TOKEN_INTERFACE_IDS.lsp8].map((standard) => ({ callTypes: ["STATICCALL"], address: "*", standard, selector: "*" })) };
  if (level === "social") return { capabilities: ["social", "profile"], allowTargets: [] };
  if (level !== "ask-me") throw new UpError("BAD_ARGS", `unknown level "${level}" (look, social, ask-me, budget, own-account)`);
  const caps: string[] = a.for ?? [];
  // the same normalising as buildAuthorizeRequest (trimmed, any case), and a wildcard address with CALL or VALUE
  // (any contract or any recipient) is token-wide too
  const wide = (Array.isArray(a["allow-targets"]) ? a["allow-targets"] : []).some((t: any) => {
    try {
      const c = normaliseAllowedCall(t);
      return isWildcardAddress(c.address) && (c.callTypes & (CALLTYPE.CALL | CALLTYPE.VALUE)) !== 0;
    } catch {
      return false; // buildAuthorizeRequest refuses it with its own message
    }
  });
  if (wide || caps.some((c) => /^(tokens|nfts)$/i.test(String(c).trim())) || (a.elevated ?? []).some((e: string) => /SUPER_(CALL|TRANSFERVALUE)/i.test(e))) {
    throw new UpError("BAD_ARGS", "level ask-me asks only for the contracts and data keys the human ticks: no token-wide CALL (--for tokens/nfts, a wildcard address with CALL or VALUE in --allow-targets) and no SUPER_CALL/SUPER_TRANSFERVALUE", { hint: "list the exact contracts with --allow-targets" });
  }
  return { capabilities: caps, allowTargets: a["allow-targets"] };
}

export async function runAuthorizeLink(ctx: VerbContext, a: Record<string, any>): Promise<VerbResult> {
  const cfg = await ctx.config();
  const chainId = a.chain !== undefined ? ctx.chainId(a.chain) : authorizeDefaultChainId();
  assertAuthorizeNetwork(chainId);
  const key = controllerFor(cfg, chainId);
  if (!key) {
    throw new UpError("NO_SIGNER", "this agent has no key yet, so there is no address for the human to authorise", {
      hint: "set up the agent's own key first with the normal setup (up start; inside a cloud agent VM: up start --host dots|muse|vm), then make the link. Never use the human's key or seed phrase.",
    });
  }
  const warnings: string[] = [];
  let profile: Address | undefined;
  if (a.profile !== undefined) {
    profile = await ctx.resolveAddress(a.profile);
    if ((await profileRole(ctx, profile)) === "own") {
      throw new UpError("BAD_ARGS", `${profile} is my own profile (I created it); the link is for the human's own profile`, { hint: "ask the human for their profile address, or leave --profile out: the page then uses the profile they connect" });
    }
  }
  let name: string | undefined = a["bot-name"];
  if (name === undefined && process.env.UP_AGENT_NAME?.trim()) {
    try {
      name = linkText(process.env.UP_AGENT_NAME, "UP_AGENT_NAME", LINK_LIMITS.maxNameLength);
    } catch {
      warnings.push("UP_AGENT_NAME is not a safe display name for the page; the link has no name (pass --bot-name)");
    }
  }
  if (a["allow-targets"] !== undefined && !Array.isArray(a["allow-targets"])) throw new UpError("BAD_ARGS", "--allow-targets must be a JSON array");
  const baseUrl = authorizeBaseUrl();
  if (baseUrl !== AUTHORIZE_WEBSITE) warnings.push(`the link points to a local copy of the website (${baseUrl}, from UP_AUTHORIZE_URL): for testing only; give the human links to ${AUTHORIZE_WEBSITE} only`);

  const lv = levelLink(a);
  const req = buildAuthorizeRequest({
    controller: key.address,
    chainId,
    capabilities: lv.capabilities,
    payTo: a["pay-to"],
    allowTargets: lv.allowTargets,
    allowedKeys: a["allowed-keys"],
    elevated: a.elevated,
    relay: a.relay,
    profile,
    name,
    purpose: a.purpose,
    baseUrl,
  });
  if (req.elevated.length) warnings.push(`the link asks for ${req.elevated.join(", ")}: the website shows them unticked with a warning; the human must tick each one deliberately`);

  const media: MediaFile[] = [];
  let qr: { version: number; size: number } | null = null;
  let saved: { id: string; path: string } | null = null;
  if (!ctx.flags.dryRun) {
    if (a.qr) {
      try {
        const m = qrMatrix(req.url, "L");
        media.push(await writeMedia(ctx.home, "authorize-link", qrPng(m, { scale: 4 }), `QR code that opens the authorization link for ${key.address} on ${req.networkName} (scan with a phone; it is not a wallet request)`));
        qr = { version: m.version, size: m.size };
      } catch {
        warnings.push("the link is too long for a QR code; send it as text only");
      }
    }
    // the identicon (blockies) of the agent's address: a second, visual check next to the characters
    try {
      media.push(await writeMedia(ctx.home, `identicon-${key.address.slice(2, 10)}`, blockiePng(key.address), `Identicon (blockies) for ${key.address}, the address the human authorizes`));
    } catch {
      /* the picture is a convenience; the characters are the check */
    }
    const entry = await saveAuthorizeRequest(ctx.home, req);
    saved = { id: entry.id, path: authorizeRequestsFile(ctx.home) };
  }

  // SKILL-19: compare the first 6 and last 6 characters (4 are cheap to imitate with a vanity address)
  const first6 = key.address.slice(0, 8); // "0x" + 6
  const last6 = key.address.slice(-6);
  const asks = humanAsks(req);
  // S7: the broad token and NFT rights are said as broad, with the narrower choice offered; the long link stands on
  // its own line at the end, after the QR code and the words
  const broad = asks.some((x) => /^send any of your (tokens|NFTs)/.test(x));
  const say = [
    `To let me act for your Universal Profile, please ${qr ? "scan the attached QR code with your phone, or tap the link at the end of this message" : "tap the link at the end of this message"}, and connect your profile.`,
    "It opens the official Universal Profile authorization page. Connect with the Universal Profile browser extension, or on your phone with the Universal Profile app.",
    `Check that my address on the page starts with ${first6} and ends with ${last6} (the first 6 and last 6 characters)${media.some((m) => m.path.includes("identicon-")) ? "; the attached picture is the identicon of my address" : ""}. I'm asking to ${listWords(asks)}.${broad ? " If that's more than you want, tell me which tokens or which people instead." : ""} I can't change owners, controllers or permissions, and you can untick anything before you approve.`,
    `Nothing happens until you approve it in your wallet. Tell me "done" when you have${req.profile ? "" : ", and send me your profile address (the page shows it at the end)"}.`,
    "The link:",
    req.url,
  ].join("\n");

  // the link is built from checked public data; released so the output's URL mask (allowedDataKeys) leaves it whole
  return {
    data: releaseKeys({
      status: "link-ready",
      granted: false,
      ...(a.level !== undefined && { level: a.level, worstCase: LEVEL_WORST_CASE[a.level] }),
      url: req.url,
      link: req.url,
      chainId: req.chainId,
      network: req.networkName,
      controller: { address: key.address, source: key.scope === "chain" ? `key for ${req.networkName}` : "default key" },
      profile: req.profile ?? null,
      name: req.name ?? null,
      purpose: req.purpose ?? null,
      capabilities: req.capabilities,
      permissions: { names: req.permissions.names, hex: req.permissions.hex, risk: decodePermissions(req.permissions.hex).risk, explanation: explainPermissions(req.permissions.hex) },
      elevated: req.elevated,
      restrictions: { allowedCalls: req.allowedCalls, allowedDataKeys: req.allowedDataKeys },
      notGranted: NOT_GRANTED,
      review: [
        "The page shows the full request before the human connects, and blocks the whole link if anything in it is invalid.",
        "The human can untick any permission; they cannot add one. SUPER_* and DEPLOY (if requested) start unticked.",
        "LSP6 has no amount or time limits: TRANSFERVALUE limits recipients only, and CALL on a token lets the agent move all of that token. Say so if the human asks for a limit.",
        "The website writes exactly the reviewed permissions, allowed calls and data keys for this key only, and reads them back.",
      ],
      connect: {
        extension: "On a computer with the Universal Profile browser extension: open the link, choose Connect Wallet, then Browser Extension (the page offers the extension store if it is missing).",
        mobileApp: "With the Universal Profile mobile app: on a phone, open the link and choose Mobile Application (it opens the app and comes back to the page); on a computer, choose Mobile Application and scan the QR code the page shows with the app.",
        qr: "The QR code in media only opens the link on a phone; it is not a wallet request.",
        otherWallets: "Other wallets are not offered: the profile is connected with the Universal Profile extension or app.",
      },
      qr,
      saved,
      say,
      next: [
        "Send `say` to the human with the QR code from `media` attached. Do not shorten or rewrite the link.",
        `When the human says it is done: up permissions check-grant${req.profile ? "" : " --profile <their profile address>"}`,
        "If it reports exact or narrower: up profile join <profile> --chains 42 --approval \"CONFIG <code from their reply>\" (making it the default profile needs the human's approval; add --set-default false instead when you already use your own profile by default), then up profile status --chain 42.",
        "Never deploy a new profile for this, never ask for a key, seed phrase or password, and do not act on the profile before check-grant confirms the permission on-chain.",
      ],
    }, "url", "link"),
    text: [
      `Authorization link for ${key.address} on ${req.networkName} (nothing is granted until the human approves it in their own wallet):`,
      req.url,
      `Requests: ${req.permissions.names.join(", ")}${req.elevated.length ? ` (elevated, unticked on the page: ${req.elevated.join(", ")})` : ""}`,
      ...(req.allowedCalls.described.length ? ["Allowed calls:", ...req.allowedCalls.described.map((d) => `  - ${d}`)] : []),
      ...(req.allowedDataKeys.keys.length ? [`Allowed data keys: ${req.allowedDataKeys.keys.join(", ")}`] : []),
      ...(a.level !== undefined ? [`Level ${a.level}. Worst case: ${LEVEL_WORST_CASE[a.level]}`] : []),
    ].join("\n"),
    media,
    warnings: warnings.length ? warnings : undefined,
  };
}

/** permissions check-grant */
export async function runCheckGrant(ctx: VerbContext, a: Record<string, any>): Promise<VerbResult> {
  const cfg: UpConfig = await ctx.config();
  const explicitProfile: Address | undefined = a.profile !== undefined ? await ctx.resolveAddress(a.profile) : undefined;
  let req: AuthorizeRequest;
  let source: "request" | "saved";
  if (a.request !== undefined) {
    req = parseAuthorizeUrl(a.request);
    source = "request";
  } else {
    const mine = localControllers(cfg).map((k) => k.address);
    const all = (await savedAuthorizeRequests(ctx.home)).reverse();
    const pick = all.find((r) => (!explicitProfile || !r.profile || r.profile.toLowerCase() === explicitProfile.toLowerCase()) && mine.some((m) => m.toLowerCase() === r.controller.toLowerCase()));
    if (!pick) {
      throw new UpError("BAD_ARGS", "no authorization link was made in this place yet", { hint: "make one with up permissions authorize-link, or pass the link the human used with --request \"<link>\"" });
    }
    req = parseAuthorizeUrl(pick.url);
    source = "saved";
  }
  const profile = explicitProfile ?? req.profile;
  if (!profile) throw new UpError("BAD_ARGS", "which profile did the human authorise you on? pass --profile <their profile address> (the page shows it after the approval)");
  if (req.profile && req.profile.toLowerCase() !== profile.toLowerCase()) {
    throw new UpError("BAD_ARGS", `the link was made for profile ${req.profile}, not ${profile}`, { hint: "check the address with the human, or make a new link for this profile" });
  }
  const chainId = a.chain !== undefined ? ctx.chainId(a.chain) : req.chainId;
  const warnings: string[] = [];
  if (chainId !== req.chainId) warnings.push(`checking chain ${chainId}, but the link was for ${req.networkName} (chain ${req.chainId})`);
  if (!localControllers(cfg).some((k) => k.address.toLowerCase() === req.controller.toLowerCase())) warnings.push(`the link authorises ${req.controller}, which is not one of this agent's keys`);

  // req.url is the link re-assembled from its checked parts; released like authorize-link's
  const request = releaseKeys({ url: req.url, permissions: req.permissions.names, allowedCalls: req.allowedCalls.described, allowedDataKeys: req.allowedDataKeys.keys }, "url");
  const base = { chainId, profile, controller: req.controller, source, request };
  if (!(await hasCode(ctx, chainId, profile))) {
    return {
      data: { ...base, status: "not-deployed", authorised: false, say: "There's no Universal Profile at that address on this network. Could you check the address on the authorization page?" },
      text: `no contract at ${profile} on chain ${chainId}`,
      warnings: warnings.length ? warnings : undefined,
    };
  }
  const km = await resolveKeyManager(ctx, chainId, profile);
  const info = await readControllerPermissions(ctx, chainId, profile, req.controller);
  const granted = km.keyManager ? info.permissions.value : 0n;
  if (!km.keyManager) warnings.push(`${profile} is not owned by an LSP6 Key Manager (owner ${km.owner}, ${km.ownerKind}), so controller permissions do not apply`);
  if (info.problems?.length) warnings.push(...info.problems.map((p) => `stored ${p}`));

  const requested = BigInt(req.permissions.hex);
  const missing = decodePermissions(requested & ~granted).names;
  const extra = decodePermissions(granted & ~requested);
  const keyOf = (c: AllowedCall) => `${c.callTypes}:${c.address.toLowerCase()}:${c.standard.toLowerCase()}:${c.selector.toLowerCase()}`;
  const reqCalls = new Map(req.allowedCalls.entries.map((c) => [keyOf(c), c]));
  const gotCalls = new Map(info.allowedCalls.map((c) => [keyOf(c), c]));
  const missingCalls = [...reqCalls].filter(([k]) => !gotCalls.has(k)).map(([, c]) => describeAllowedCall(c));
  const extraCalls = [...gotCalls].filter(([k]) => !reqCalls.has(k)).map(([, c]) => describeAllowedCall(c));
  const reqKeys = req.allowedDataKeys.keys.map((k) => k.toLowerCase());
  const gotKeys = info.allowedDataKeys.map((k) => k.toLowerCase());
  const missingKeys = reqKeys.filter((k) => !gotKeys.includes(k));
  const extraKeys = gotKeys.filter((k) => !reqKeys.includes(k));

  let status: "not-authorised" | "broader" | "narrower" | "exact";
  if (granted === 0n) status = "not-authorised";
  else if (extra.names.length || extra.unknownBits.length || extraCalls.length || extraKeys.length || info.problems?.length) status = "broader";
  else if (missing.length || missingCalls.length || missingKeys.length) status = "narrower";
  else status = "exact";
  if ((granted & ~requested & ADMIN_PERMISSIONS) !== 0n) warnings.push(`the profile gives this key control over owners, controllers or permissions (${extra.names.filter((n) => ["CHANGEOWNER", "ADDCONTROLLER", "EDITPERMISSIONS"].includes(n)).join(", ")}), which the link never asked for: tell the human and recommend removing it`);
  if (extra.names.some((n) => n.startsWith("SUPER_"))) warnings.push(`the profile gives this key unrestricted ${extra.names.filter((n) => n.startsWith("SUPER_")).join(", ")}, which the link did not ask for`);

  const ownDefault = cfg.defaultProfile && cfg.defaultProfile.toLowerCase() !== profile.toLowerCase() && (await profileRole(ctx, cfg.defaultProfile as Address)) === "own";
  // making it the default profile is the human's decision (SKILL-12): their own words that named this profile are the approval
  const becomesDefault = !ownDefault && cfg.defaultProfile?.toLowerCase() !== profile.toLowerCase();
  const join = `up profile join ${profile} --chains ${chainId}${ownDefault ? " --set-default false" : ""}${becomesDefault ? ` --approval "CONFIG <code from their reply>"` : ""}`;
  const say = {
    exact: `Done: your profile now lets me do exactly what you approved. I can't change owners, controllers or permissions.`,
    narrower: `Done: your profile lets me do part of what I asked${missing.length ? ` (not: ${missing.join(", ")})` : ""}. That's fine; I'll only do what you allowed.`,
    broader: `Your profile gives me more than I asked for${extra.names.length ? `: ${extra.names.join(", ")}` : ""}. I recommend removing that extra access in your Universal Profile app or extension; I'll only use what I asked for.`,
    "not-authorised": "I can't see the permission on your profile yet. If you approved it just now, wait a few seconds and tell me again; otherwise please open the link once more.",
  }[status];

  return {
    data: {
      ...base,
      status,
      authorised: granted !== 0n,
      withinRequest: status === "exact" || status === "narrower",
      keyManager: km.keyManager ?? null,
      granted: { permissions: info.permissions.names, hex: info.permissions.hex, allowedCalls: info.allowedCallsDescribed, allowedDataKeys: info.allowedDataKeys },
      differences: { missingPermissions: missing, extraPermissions: extra.names, unknownBits: extra.unknownBits, missingAllowedCalls: missingCalls, extraAllowedCalls: extraCalls, missingDataKeys: missingKeys, extraDataKeys: extraKeys },
      say,
      next:
        status === "not-authorised"
          ? ["Wait for the human, then run this check again. Do not act on the profile and do not make a new link unless the human asks for different permissions."]
          : [`${join}`, `up profile status --chain ${chainId}`, "This profile belongs to the human: never deploy a new one for it, and keep it apart from your own profile.", "The level Own account is meant for a profile of your own. For the human's profile offer Ask me (or Budget when they give you money to spend): up policy preset ask-me, with their LEVEL code. up autonomy show says which level is set."],
    },
    text: `${status}: ${req.controller} on ${profile} (chain ${chainId}) has ${info.permissions.names.join(", ") || "no permissions"}${missing.length ? `; not granted: ${missing.join(", ")}` : ""}${extra.names.length ? `; more than requested: ${extra.names.join(", ")}` : ""}`,
    warnings: warnings.length ? warnings : undefined,
  };
}

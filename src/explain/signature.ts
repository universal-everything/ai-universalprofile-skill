// What a signature lets someone else do: who, how much, until when. Pure.
//
// A signature is not a transaction: nothing moves when it is made, but whoever holds it can use it later, and it
// cannot be taken back once it is handed over. Covered: sign-in messages (EIP-4361), plain messages, and typed data
// (EIP-712): ERC-3009 TransferWithAuthorization / ReceiveWithAuthorization (what x402 uses), EIP-2612 Permit,
// DAI-style permits, Permit2 (single, batch, transfer and witness forms) and any other structure, which is
// reported as unreadable rather than guessed. The rules follow the mobile app's message-signing plan: one advisory
// for arbitrary messages, the signed domain and chain for sign-ins, a structured reading of typed data.
import { duration, joinAnd, safeHost, safeLabel, shortAddress, tokenAmount, tokenName, untrusted, utcTime, who, UNLIMITED } from "./format.ts";
import { SEVERITY_EMOJI, type Danger, type Explanation, type Lookup, type Severity, type SignatureRequest } from "./types.ts";

export interface Siwe {
  domain: string;
  address: string;
  statement?: string;
  uri?: string;
  chainId?: number;
  nonce?: string;
  issuedAt?: string;
  expirationTime?: string;
  notBefore?: string;
  resources: string[];
}

/** Parses an EIP-4361 message. undefined: not a sign-in message (the header line or the address is missing). */
export function parseSiwe(message: string): Siwe | undefined {
  const lines = message.split(/\r?\n/);
  const head = /^(?:[a-z][a-z0-9+.-]*:\/\/)?([^\s/]+) wants you to sign in with your Ethereum account:$/.exec(lines[0] ?? "");
  if (!head || !/^0x[0-9a-fA-F]{40}$/.test(lines[1] ?? "")) return undefined;
  const field = (name: string) => lines.find((l) => l.startsWith(`${name}: `))?.slice(name.length + 2).trim();
  const firstField = lines.findIndex((l, i) => i > 1 && /^(URI|Version|Chain ID|Nonce|Issued At): /.test(l));
  const statement = lines.slice(2, firstField === -1 ? undefined : firstField).join("\n").trim();
  const r = lines.indexOf("Resources:");
  const chain = field("Chain ID");
  return {
    domain: head[1], address: lines[1], ...(statement ? { statement } : {}), uri: field("URI"), ...(chain && /^\d+$/.test(chain) ? { chainId: Number(chain) } : {}), nonce: field("Nonce"),
    issuedAt: field("Issued At"), expirationTime: field("Expiration Time"), notBefore: field("Not Before"),
    resources: r === -1 ? [] : lines.slice(r + 1).filter((l) => l.startsWith("- ")).map((l) => l.slice(2).trim()),
  };
}

const NOW = () => Math.floor(Date.now() / 1000);
/** An RFC 3339 time as EIP-4361 requires it ("2026-12-20T10:00:00Z"), in seconds; undefined for anything else. */
function isoSeconds(v: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.test(v)) return undefined;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : Math.floor(t / 1000);
}
const big = (v: unknown): bigint | undefined => {
  try {
    return typeof v === "bigint" ? v : typeof v === "number" ? BigInt(Math.trunc(v)) : typeof v === "string" && /^(0x[0-9a-fA-F]+|\d+)$/.test(v) ? BigInt(v) : undefined;
  } catch {
    return undefined;
  }
};
const addr = (v: unknown): string | undefined => (typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) ? v : undefined);

/** "until 2026-12-19 14:05 UTC (in 5 minutes)", "with no end date", "which has already run out". */
function until(deadline: bigint | undefined, now: number): { text: string; open: boolean; expired: boolean } {
  if (deadline === undefined || deadline === 0n || deadline >= 2n ** 48n - 1n) return { text: "with no end date", open: true, expired: false };
  const d = Number(deadline);
  if (d <= now) return { text: "which has already run out", open: false, expired: true };
  const left = d - now;
  return { text: `until ${utcTime(d)} (${duration(left)} from now)`, open: left > 366 * 86_400, expired: false };
}

interface Grant {
  token?: string;
  amount?: bigint;
  spender?: string;
  /** Where the tokens go, when the signature fixes it (a transfer authorisation). */
  recipient?: string;
  owner?: string;
  deadline?: bigint;
  validAfter?: bigint;
  /** A plain name for the structure ("a transfer authorisation", "a permit"). */
  what: string;
  /** Anyone holding the signature can submit it (not only the spender). */
  bearer?: boolean;
  unlimitedFlag?: boolean;
  /** Signed fields that are not part of the standard structure (a Permit2 witness, anything added): named, never ignored. */
  extra?: string[];
}

type TypeTable = Record<string, readonly { name: string; type: string }[]> | undefined;

/** The standard fields of each structure the skill reads. Anything else in the message (or declared for it) is extra. */
const STANDARD: Record<string, { fields: string[]; inner?: [string, string[]] }> = {
  TransferWithAuthorization: { fields: ["from", "to", "value", "validAfter", "validBefore", "nonce"] },
  ReceiveWithAuthorization: { fields: ["from", "to", "value", "validAfter", "validBefore", "nonce"] },
  Permit: { fields: ["owner", "spender", "value", "nonce", "deadline"] },
  "Permit(DAI)": { fields: ["holder", "spender", "nonce", "expiry", "allowed"] },
  PermitSingle: { fields: ["details", "spender", "sigDeadline"], inner: ["details", ["token", "amount", "expiration", "nonce"]] },
  PermitBatch: { fields: ["details", "spender", "sigDeadline"], inner: ["details", ["token", "amount", "expiration", "nonce"]] },
  PermitTransferFrom: { fields: ["permitted", "spender", "nonce", "deadline"], inner: ["permitted", ["token", "amount"]] },
  PermitWitnessTransferFrom: { fields: ["permitted", "spender", "nonce", "deadline"], inner: ["permitted", ["token", "amount"]] },
  PermitBatchTransferFrom: { fields: ["permitted", "spender", "nonce", "deadline"], inner: ["permitted", ["token", "amount"]] },
  PermitBatchWitnessTransferFrom: { fields: ["permitted", "spender", "nonce", "deadline"], inner: ["permitted", ["token", "amount"]] },
};

/**
 * Reads the typed-data structures the skill knows, by their structure and not only by their name: the fields the
 * reading needs must be there, and every signed field outside the standard structure (in the message, or declared for
 * it in `types`) is returned as `extra`: a Permit2 witness, or anything a request adds to a well-known name.
 * undefined: not one of the known structures.
 */
export function readGrants(primaryType: string, message: Record<string, unknown>, domain: Record<string, unknown>, types?: TypeTable): Grant[] | undefined {
  const m = message;
  const verifying = addr(domain.verifyingContract);
  const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
  const kind = primaryType === "Permit" && ("allowed" in m || "holder" in m) ? "Permit(DAI)" : primaryType;
  const std = STANDARD[kind];
  if (!std) return undefined;
  // what is signed besides the standard fields: top-level fields, fields of the inner structure, declared fields
  const declared = Array.isArray(types?.[primaryType]) ? types![primaryType].map((f) => String(f?.name)) : [];
  const extra = new Set([...Object.keys(m), ...declared].filter((k) => !std.fields.includes(k)));
  if (std.inner) {
    const [field, allowed] = std.inner;
    for (const part of Array.isArray(m[field]) ? (m[field] as unknown[]) : [m[field]]) for (const k of Object.keys(obj(part) ?? {})) if (!allowed.includes(k)) extra.add(`${field}.${k}`);
  }
  const more = extra.size ? { extra: [...extra] } : {};
  switch (kind) {
    case "TransferWithAuthorization":
    case "ReceiveWithAuthorization":
      return [{ what: "a transfer authorisation", token: verifying, amount: big(m.value), owner: addr(m.from), recipient: addr(m.to), validAfter: big(m.validAfter), deadline: big(m.validBefore), bearer: primaryType === "TransferWithAuthorization", ...more }];
    case "Permit(DAI)":
      // DAI { holder, spender, nonce, expiry, allowed }: all or nothing
      return [{ what: "a permit", token: verifying, owner: addr(m.holder), spender: addr(m.spender), deadline: big(m.expiry), ...(m.allowed === true || m.allowed === "true" ? { amount: UNLIMITED, unlimitedFlag: true } : m.allowed === false || m.allowed === "false" ? { amount: 0n } : {}), ...more }];
    case "Permit":
      // EIP-2612 { owner, spender, value, nonce, deadline }
      return [{ what: "a permit", token: verifying, owner: addr(m.owner), spender: addr(m.spender), amount: big(m.value), deadline: big(m.deadline), ...more }];
    case "PermitSingle": {
      const d = obj(m.details);
      return d ? [{ what: "a Permit2 allowance", token: addr(d.token), amount: big(d.amount), spender: addr(m.spender), deadline: big(d.expiration), ...more }] : undefined;
    }
    case "PermitBatch": {
      const list = Array.isArray(m.details) ? m.details.map(obj) : [];
      return list.length && list.every(Boolean) ? list.map((d) => ({ what: "a Permit2 allowance", token: addr(d!.token), amount: big(d!.amount), spender: addr(m.spender), deadline: big(d!.expiration), ...more })) : undefined;
    }
    case "PermitTransferFrom":
    case "PermitWitnessTransferFrom": {
      const p = obj(m.permitted);
      return p ? [{ what: "a Permit2 transfer", token: addr(p.token), amount: big(p.amount), spender: addr(m.spender), deadline: big(m.deadline), ...more }] : undefined;
    }
    case "PermitBatchTransferFrom":
    case "PermitBatchWitnessTransferFrom": {
      const list = Array.isArray(m.permitted) ? m.permitted.map(obj) : [];
      return list.length && list.every(Boolean) ? list.map((p) => ({ what: "a Permit2 transfer", token: addr(p!.token), amount: big(p!.amount), spender: addr(m.spender), deadline: big(m.deadline), ...more })) : undefined;
    }
    default:
      return undefined;
  }
}

export interface SignatureInput {
  request: SignatureRequest;
  lookup: Lookup;
  /** The address whose signature this is taken as (the profile through ERC-1271, or the agent's key). */
  signerLabel?: string;
  /** Seconds since 1970, for deadlines (tests fix it). */
  now?: number;
  /** x402: what the payment is for (the site), shown in the sentence. */
  payFor?: string;
  done?: boolean;
}

const REVERSIBLE_NOTE = "A signature can't be taken back once it is handed over. It works until it is used or runs out.";

/** The explanation of a signature request: what it lets someone else do, who, how much, until when. */
export function explainSignature(input: SignatureInput): Explanation {
  const L = input.lookup;
  const now = input.now ?? NOW();
  const done = input.done === true;
  const as = input.signerLabel ?? "my profile";
  const dangers: Danger[] = [];
  const effects: string[] = [];
  let severity: Severity = "notable";
  let headline: string;
  let core: string;
  let reason = "a signature lets someone else act later";
  const r = input.request;

  if (r.type === "message") {
    const siwe = r.raw ? undefined : parseSiwe(r.message);
    if (siwe) {
      // every field of the message is the website's text: the name must be a plain host name, the end date a real
      // date, and its own words are cleaned, cut and quoted
      const site = safeHost(siwe.domain) ?? "a website";
      headline = `Sign in to ${site}`;
      const expires = siwe.expirationTime === undefined ? undefined : isoSeconds(siwe.expirationTime);
      const end = siwe.expirationTime === undefined ? "with no end date in the message" : expires === undefined ? "until a date I can't read" : `until ${utcTime(expires)}`;
      core = `${done ? "signed" : "sign"} in to ${site} as ${as}`;
      effects.push(`${site} will treat me as logged in as ${shortAddress(siwe.address)}, ${end}.`, "It moves nothing by itself: no coins, no tokens, no permissions.");
      if (siwe.statement) effects.push(`The site's own words: "${untrusted(siwe.statement, 200)}"`);
      if (siwe.resources.length) effects.push(`It names ${siwe.resources.length} linked ${siwe.resources.length === 1 ? "resource" : "resources"}.`);
      let uriHost: string | undefined;
      try {
        uriHost = siwe.uri ? new URL(siwe.uri).host : undefined;
      } catch {}
      if (uriHost && uriHost.toLowerCase() !== siwe.domain.toLowerCase()) dangers.push({ id: "X-SIWE1", tone: "caution", text: `The message says it is for ${site}, but its address points to ${safeHost(uriHost) ?? "another site"}. Sign-in messages where these differ are a common trick.` });
      if (!safeHost(siwe.domain)) dangers.push({ id: "X-SIWE6", tone: "caution", text: "The website's name in the message has characters I can't show safely. A name like that can imitate another site's." });
      if (siwe.expirationTime !== undefined && expires === undefined) dangers.push({ id: "X-SIWE5", tone: "caution", text: "The end date in the message is not a valid date, so I can't tell you how long the sign-in lasts." });
      if (siwe.chainId !== undefined && siwe.chainId !== L.chainId) dangers.push({ id: "X-SIWE2", tone: "caution", text: `The message is for another network than the one I'm using (${L.chainName}).` });
      if (expires !== undefined && expires <= now) dangers.push({ id: "X-SIWE3", tone: "info", text: "The message has already run out, so the site should refuse it." });
      if (!siwe.nonce) dangers.push({ id: "X-SIWE4", tone: "caution", text: "The message has no one-time number, so a copy of it could be used again." });
      if (dangers.some((d) => d.tone === "caution")) severity = "caution";
      reason = "it signs in to a website as the profile";
    } else {
      // mobile "Message signing plan": one advisory for arbitrary messages; readable text is not proof of intent
      severity = "caution";
      const hash = /^0x[0-9a-fA-F]{64}$/.test(r.message.trim());
      const hexOnly = r.raw || /^0x[0-9a-fA-F]*$/.test(r.message.trim());
      headline = "Sign a message";
      core = `${done ? "signed" : "sign"} a ${hexOnly ? "piece of data I can't read" : "message"} as ${as}`;
      if (!hexOnly) effects.push(`The message: "${untrusted(r.message, 240)}"`);
      dangers.push({ id: "X-MSG1", tone: "caution", text: "Signing an arbitrary message can be dangerous. Only do it if you understand the message and trust who asked for it. Readable text is no proof of what it will be used for." });
      if (hash || hexOnly) {
        severity = "danger";
        dangers.unshift({ id: "X-MSG2", tone: "danger", text: "This is unreadable data, not text. It could stand for anything: an order, a permission, a payment. I can't tell you what it allows." });
      }
      reason = "I can't tell what the signature will be used for";
    }
  } else {
    const domainName = safeLabel(typeof r.domain.name === "string" ? r.domain.name : undefined, 40);
    const chain = big(r.domain.chainId);
    const grants = readGrants(r.primaryType, r.message, r.domain, r.types);
    if (grants && grants.every((g) => g.token && g.amount !== undefined)) {
      const g0 = grants[0];
      severity = "caution";
      const lines = grants.map((g) => {
        const unlimited = g.unlimitedFlag || g.amount! >= UNLIMITED || g.amount! >= 2n ** 160n - 1n;
        const end = until(g.deadline, now);
        const amount = unlimited ? `an unlimited amount of ${tokenName(g.token!, L)}` : tokenAmount(g.token!, g.amount!, L);
        const start = g.validAfter !== undefined && Number(g.validAfter) > now ? `, from ${utcTime(g.validAfter)}` : "";
        // a spender the signature does not name (missing or not an address) is "someone": it is never left blank
        const taker = g.spender ?? g.recipient;
        const by = taker ? who(taker, L) : "someone I can't identify";
        if (unlimited && g.amount! > 0n) dangers.push({ id: "X3", tone: "danger", text: `${taker ? who(taker, L) : "Someone I can't identify"} could take everything: all ${tokenName(g.token!, L)} of ${as}, now and later, whenever it wants.` });
        if (end.open && g.amount! > 0n) dangers.push({ id: "X-SIG2", tone: unlimited ? "danger" : "caution", text: `It has no real end date, so it can be used at any time in the future.` });
        if (end.expired) dangers.push({ id: "X-SIG3", tone: "info", text: "Its end date has already passed, so it should not work any more." });
        if (g.recipient) return { amount, text: `move ${amount} from ${as} to ${who(g.recipient, L)}${start}, ${end.text}`, g };
        return { amount, text: `let ${by} take ${g.amount === 0n ? "nothing any more (this removes an earlier right)" : unlimited ? amount : `up to ${amount}`} from ${as}, ${end.text}`, g };
      });
      const named = g0.spender ?? g0.recipient;
      if (grants.some((g) => !(g.spender ?? g.recipient))) dangers.push({ id: "X-SIG7", tone: "caution", text: "The signature does not say who may take the tokens (the spender is missing or unreadable), so someone can take them and I can't tell you who." });
      // signed fields outside the standard structure are part of what is signed: named, with what they can mean
      const extra = [...new Set(grants.flatMap((g) => g.extra ?? []))];
      const extraNames = extra.slice(0, 6).map((k) => safeLabel(k, 24) ?? "a part I can't name").join(", ") + (extra.length > 6 ? ` and ${extra.length - 6} more` : "");
      if (extra.length) dangers.push({ id: "X-SIG8", tone: "caution", text: `It also signs: ${extraNames}. ${/witness/i.test(r.primaryType) || extra.some((k) => /witness/i.test(k)) ? "That part can hold the terms of an order or a swap, and I can't read them." : "That is not part of the standard form of this signature, and I can't tell you what it is for."}` });
      const payFor = safeHost(input.payFor) ?? safeLabel(input.payFor, 60);
      headline = input.payFor ? `Pay ${lines[0].amount} to ${payFor ?? (named ? who(named, L) : "a seller")}` : g0.recipient ? `Authorise a transfer of ${lines[0].amount}` : `Let ${g0.spender ? who(g0.spender, L) : "someone"} spend ${lines[0].amount}`;
      core = input.payFor && g0.recipient
        ? `${done ? "paid" : "pay"} ${lines[0].amount} to ${who(g0.recipient, L)} for ${payFor ?? "this content"}`
        : `${done ? "signed" : "sign"} ${g0.what} that lets someone ${joinAnd(lines.slice(0, 2).map((l) => l.text))}${lines.length > 2 ? `, and ${lines.length - 2} more` : ""}`;
      for (const l of lines) effects.push(`Whoever holds this signature can ${l.text}.`);
      effects.push(g0.bearer ? "Anyone who gets hold of the signature can submit it, but the money can only go to that recipient." : named ? `Only ${who(named, L)} can use it.` : "It does not say who can use it.");
      if (extra.length) effects.push(`It also signs: ${extraNames}.`);
      effects.push("Nothing moves when I sign; it moves when the signature is used.");
      if (grants.some((g) => g.owner && L.profile && g.owner.toLowerCase() !== L.profile.toLowerCase() && (!L.signer || g.owner.toLowerCase() !== L.signer.toLowerCase()))) dangers.push({ id: "X-SIG4", tone: "caution", text: "The signature names another account than mine as the payer, so it may not work, or it is meant for something else than it says." });
      if (chain !== undefined && Number(chain) !== L.chainId) dangers.push({ id: "X-SIG5", tone: "caution", text: `It is for another network than the one I'm using (${L.chainName}).` });
      if (dangers.some((d) => d.tone === "danger")) severity = "danger";
      reason = "it lets someone else move tokens later";
      // A payment the skill's own x402 verb builds is a payment, not an open-ended right: one fixed amount to one
      // fixed recipient, usable for at most an hour, from my own account on this network. That is as routine as a
      // send ("send 1 LYX to Marie"), so inside the limits it just runs. Anything else about it keeps the caution.
      const short = g0.deadline !== undefined && Number(g0.deadline) > now && Number(g0.deadline) - now <= 3600;
      if (input.payFor && grants.length === 1 && g0.recipient && short && !dangers.length) severity = "routine";
    } else {
      // any other structure: say that it cannot be read, and show its top-level fields without interpreting them
      severity = "danger";
      const fields = Object.keys(r.message).slice(0, 8).map((k) => safeLabel(k, 24)).filter(Boolean);
      // the app's name is the app's own word, like the type's name: both stand in quotes
      headline = `Sign "${safeLabel(r.primaryType, 40) ?? "typed data"}"${domainName ? ` for "${domainName}"` : ""}`;
      core = `${done ? "signed" : "sign"} structured data ("${safeLabel(r.primaryType, 40) ?? "unknown"}"${domainName ? ` for "${domainName}"` : ""}) as ${as}`;
      effects.push(`It is addressed to ${domainName ? `"${domainName}"` : "an app that does not name itself"}${addr(r.domain.verifyingContract) ? ` (contract ${who(addr(r.domain.verifyingContract)!, L)})` : ""}${chain !== undefined ? ` on network ${chain === BigInt(L.chainId) ? L.chainName : chain}` : ""}.`);
      if (fields.length) effects.push(`Its parts are named: ${fields.join(", ")}.`);
      dangers.push({ id: "X-SIG1", tone: "danger", text: "I can't tell what this signature allows. Signed data like this can authorise orders, swaps or moving assets, without any transaction that you would see first." });
      if (grants) dangers.push({ id: "X-SIG6", tone: "caution", text: "It looks like a spending permission, but parts of it are missing or malformed." });
      reason = "I can't tell what this signature allows";
    }
  }

  const tone = { danger: 0, caution: 1, info: 2 } as const;
  const ordered = [...dangers].sort((a, b) => tone[a.tone] - tone[b.tone]);
  const top = ordered.find((d) => d.tone !== "info");
  const routine = severity === "routine";
  const sayShort = done ? (routine ? `Done ✅ I ${core}.` : `Done: I ${core}.`) : routine ? `I'll ${core}. Off it goes!` : `${SEVERITY_EMOJI[severity]} I'd ${core}.${top && severity !== "notable" ? ` ${top.text}` : ""}`.trim();
  const long = [sayShort, "", done ? "What it means:" : "What it lets someone do:", ...effects.map((e) => `- ${e}`)];
  if (ordered.length && !done) long.push("", "What could go wrong:", ...ordered.map((d) => `- ${d.text}`));
  if (!done) long.push("", `Can it be undone? No. ${REVERSIBLE_NOTE}`);
  return {
    severity, emoji: SEVERITY_EMOJI[severity], headline, what: core, effects, dangers: ordered, reversible: "no", reversibleNote: REVERSIBLE_NOTE, sayShort, sayLong: long.join("\n"),
    confirmFirst: !done && !routine, ...(done || routine ? {} : { confirmReason: reason }), simulation: { method: "none", exact: true, caveats: [] }, stateChanges: [], done,
  };
}

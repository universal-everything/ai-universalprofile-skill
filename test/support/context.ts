// Test helpers: a VerbContext bound to a temp UP_HOME and an in-memory signer
// built from a known private key (independent of the production signer backends).
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { hashMessage, keccak256, concat, serializeSignature, type Address, type Hex, type LocalAccount } from "viem";
import { sign } from "viem/accounts";
import { createContext } from "../../src/core/context.ts";
import type { ApprovalOffer, ConsentRequest, Flags, Signer, VerbContext } from "../../src/core/types.ts";
import { UpError } from "../../src/core/errors.ts";

export function testSigner(privateKey: Hex = generatePrivateKey()): Signer {
  const account = privateKeyToAccount(privateKey);
  return {
    address: account.address,
    protection: { backend: "test", level: "ephemeral", unattended: true, encryptedAtRest: false, notes: ["test key"] },
    signMessage: (m) => account.signMessage({ message: m as any }),
    async signIntendedValidator(validator: Address, data: Hex) {
      const digest = keccak256(concat(["0x19", "0x00", validator, data]));
      return serializeSignature(await sign({ hash: digest, privateKey }));
    },
    signTypedData: (td) => account.signTypedData(td as any),
    signTransaction: (tx) => account.signTransaction(tx as any),
    toAccount: () => account as LocalAccount,
  };
}

/**
 * A context for tests. `approval` (any value) means "the human approves whatever this run asks for": every
 * consent that answers CONSENT_REQUIRED / POLICY_DENIED with a one-time code is retried with exactly the reply
 * the human would type (details.approval.reply), through the real code path (issue → verify → consume).
 * A value that already looks like a code is passed through unchanged (tests of the code path itself).
 */
export function testContext(home: string, signer?: Signer, flags: Partial<Flags> & { approval?: string; args?: Record<string, unknown> } = {}): VerbContext {
  process.env.UP_HOME = home;
  const { approval, args, ...rest } = flags;
  const base = { json: true, dryRun: false, yes: true, ...rest };
  const looksLikeCode = approval !== undefined && /^\s*([A-Z]+\s+)?[2-9A-HJKMNP-TV-Z]{3}-?[2-9A-HJKMNP-TV-Z]{3}\s*$/i.test(approval);
  const ctx = createContext({ home, flags: base, ...(looksLikeCode ? { approval } : {}), ...(args ? { args } : {}) });
  if (signer) (ctx as any).signer = async () => signer;
  if (approval !== undefined && !looksLikeCode) {
    const ask = ctx.consent.bind(ctx);
    ctx.consent = async (req: ConsentRequest) => {
      try {
        return await ask(req);
      } catch (e) {
        const offer = e instanceof UpError ? (e.details as { approval?: ApprovalOffer } | undefined)?.approval : undefined;
        if (!offer) throw e;
        generated = passwordInSay(offer.say) ?? generated;
        const human = createContext({ home, flags: base, approval: offer.reply });
        if (signer) (human as any).signer = async () => signer;
        return human.consent(req);
      }
    };
  }
  return ctx;
}

let generated: string | undefined;

/** The backup password an EXPORT confirmation generated and showed in `say` (2.0.0, D5), or undefined. */
export function passwordInSay(say: string | undefined): string | undefined {
  return /The backup password will be (\S+) \(write it down/.exec(say ?? "")?.[1];
}

/**
 * The password the last EXPORT confirmation of an auto-approving test context showed the human (the result never
 * carries it); taken once, so a later export without a generated password returns undefined.
 */
export function takeGeneratedPassword(): string | undefined {
  const p = generated;
  generated = undefined;
  return p;
}

/** Runs `fn` expecting a refusal with a one-time code; returns the reply the human would type. */
export async function codeFrom(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const offer = ((e as UpError).details as { approval?: ApprovalOffer } | undefined)?.approval;
    if (offer) return offer.reply;
    throw e;
  }
  throw new Error("expected a refusal carrying details.approval");
}

export { hashMessage };

/** createContext for tests whose flags carry `approval`: the human approves what the run asks for (see testContext). */
export function createTestContext(opts: { home?: string; flags: Partial<Flags> & { approval?: string }; log?: (m: string) => void }): VerbContext {
  const home = opts.home ?? process.env.UP_HOME!;
  const saved = process.env.UP_HOME;
  const ctx = testContext(home, undefined, { json: true, dryRun: false, yes: false, ...opts.flags });
  if (saved !== undefined) process.env.UP_HOME = saved;
  return ctx;
}

/** ctx.consent for a home and flags (as the 1.x requireConsent(home, flags, req) tests used it); free-text `approval` = the human types the issued code. */
export function decideFor(home: string, flags: Partial<Flags> & { approval?: string }, req: ConsentRequest) {
  return testContext(home, undefined, { json: true, dryRun: false, yes: false, ...flags }).consent(req);
}

/**
 * The real two-invocation flow, as the CLI/MCP runs it: a --dry-run preview in one context (its arguments bound like
 * the CLI's), then — a minute later — the real call in a fresh context with only the reply the human typed.
 * Proves the preview's digest matches the real call and that one code finishes the whole verb.
 */
export async function previewThenApprove(home: string, signer: Signer | undefined, name: string, raw: Record<string, unknown>, flags: Partial<Flags> = {}, opts: { between?: () => unknown; realSigner?: Signer } = {}) {
  const { getVerb, coerceArgs } = await import("../../src/core/verbs.ts");
  const { setApprovalClock } = await import("../../src/core/approval.ts");
  const v = getVerb(name)!;
  const args = coerceArgs(v, raw);
  const pre = testContext(home, signer, { ...flags, dryRun: true, yes: false, args });
  const preview = await v.run(pre, args);
  const offer = pre.issuedApprovals!()[0];
  if (!offer) throw new Error(`${name}: the preview issued no code`);
  // the guard tests change something between the preview and the real call (file, default profile, signer, chain set)
  await opts.between?.();
  setApprovalClock(() => Date.now() + 61_000);
  try {
    const real = testContext(home, opts.realSigner ?? signer, { ...flags, dryRun: false, yes: false, approval: offer.reply, args });
    return { preview, offer, result: await v.run(real, args) };
  } finally {
    setApprovalClock();
  }
}

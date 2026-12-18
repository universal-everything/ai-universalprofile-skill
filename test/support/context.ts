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
export function testContext(home: string, signer?: Signer, flags: Partial<Flags> & { approval?: string } = {}): VerbContext {
  process.env.UP_HOME = home;
  const { approval, ...rest } = flags;
  const base = { json: true, dryRun: false, yes: true, ...rest };
  const looksLikeCode = approval !== undefined && /^\s*([A-Z]+\s+)?[2-9A-HJKMNP-TV-Z]{3}-?[2-9A-HJKMNP-TV-Z]{3}\s*$/i.test(approval);
  const ctx = createContext({ home, flags: base, ...(looksLikeCode ? { approval } : {}) });
  if (signer) (ctx as any).signer = async () => signer;
  if (approval !== undefined && !looksLikeCode) {
    const ask = ctx.consent.bind(ctx);
    ctx.consent = async (req: ConsentRequest) => {
      try {
        return await ask(req);
      } catch (e) {
        const offer = e instanceof UpError ? (e.details as { approval?: ApprovalOffer } | undefined)?.approval : undefined;
        if (!offer) throw e;
        const human = createContext({ home, flags: base, approval: offer.reply });
        if (signer) (human as any).signer = async () => signer;
        return human.consent(req);
      }
    };
  }
  return ctx;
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

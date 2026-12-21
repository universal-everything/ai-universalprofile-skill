// The "userop" ExecTransport (path d, opt-in): executes a profile action as an
// ERC-4337 v0.6 UserOperation through the profile's Extension4337. Never chosen
// automatically — only with an explicit `--via userop` / `exec userop`.
// Refuses with a precise hint when the profile is not 4337-enabled on the chain.
// Submission: the chain's configured bundler (config.bundlers[chainId]) or, if
// none, self-bundling (the controller EOA calls EntryPoint.handleOps; not gasless).
//
// Signing discipline: Extension4337 UserOperations never expire, so a signed op is a
// bearer instrument. The op is prepared and estimated with a dummy signature, the
// consent block is shown, and only then is the real userOpHash signed — exactly
// once, never in --dry-run; dry-run output never contains a signature.
import { encodeFunctionData, type Address, type Hex } from "viem";
import type { Signer, VerbContext, Decision } from "../core/types.ts";
import { UpError } from "../core/errors.ts";
import { DEFAULT_USEROP_FEE_CEILING } from "../core/policy.ts";
import { hintForRevert } from "../chain/tx.ts";
import { releaseUnsent } from "../exec/common.ts";
import { registerTransport, type ExecOptions, type ExecOutcome, type ExecRequest, type ExecTransport } from "../exec/transport.ts";
import { ENTRYPOINT_V06, entryPoint06Abi } from "./constants.ts";
import { BundlerClient, redactUrl, validateBundlerUrl } from "./bundler.ts";
import { hintForMissing, status4337 } from "./extension.ts";
import { aaUpError } from "./aa-errors.ts";
import { decodeProfilePayload, describeCalls, type DecodedProfilePayload } from "./payload.ts";
import {
  buildCallData,
  preflight,
  preflightError,
  prepareUserOperation,
  selfBundle,
  signPreparedUserOp,
  submitToBundler,
  userOpJson,
  validatePrepared,
  type GasOverrides,
  type UserOpResult,
} from "./userop.ts";

export interface UserOpExecOptions extends ExecOptions {
  userop?: {
    /** bundler URL override; null/"none" forces self-bundling */
    bundlerUrl?: string | null;
    /** ignore a configured bundler and self-bundle */
    selfBundle?: boolean;
    paymasterAndData?: Hex;
    gas?: GasOverrides;
    nonceKey?: bigint;
    /** skip the client-side permission preflight (tests of on-chain failure decoding only) */
    skipPreflight?: boolean;
    /** the fee ceiling: the largest prefund (wei) the op may require (default DEFAULT_USEROP_FEE_CEILING) */
    maxPrefund?: bigint;
  };
}

/**
 * The fee ceiling of a user operation without --max-prefund (core/policy.ts): 0.01 native units. The op's
 * requiredPrefund must not exceed the ceiling; the ceiling, not the moving gas price, is bound in the approval
 * digest, so a preview's code still passes when gas moves, and a bundler cannot inflate the fee. A higher ceiling
 * needs the human's code (policy-eval.ts).
 */
export { DEFAULT_USEROP_FEE_CEILING };

/** A ceiling to suggest: twice the prefund, rounded up to one significant digit (e.g. 2,469,134 → 3,000,000). */
export function suggestCeiling(prefund: bigint): bigint {
  const x = prefund * 2n;
  let p = 1n;
  while (p * 10n <= x) p *= 10n;
  return ((x + p - 1n) / p) * p;
}

/**
 * Bundler for a chain: explicit override > config.bundlers[chainId] > none (self-bundling). An override that is
 * not the configured bundler needs the same consent as `bundler set` (the human's approval; dry runs excepted):
 * a bundler sees the operation and can delay or drop it.
 */
export async function resolveBundler(ctx: VerbContext, chainId: number, override?: string | null, forceSelf = false): Promise<{ client?: BundlerClient; override?: { url: string; summary: Record<string, unknown> } }> {
  if (forceSelf || override === null || override === "none") return {};
  const configured = (await ctx.config()).bundlers?.[String(chainId)];
  if (override === undefined) return configured ? { client: new BundlerClient(validateBundlerUrl(configured)) } : {};
  const url = validateBundlerUrl(override);
  // another bundler than the configured one is a CONFIG decision; it is folded into the user operation's own
  // consent (one code for the whole call, kind CONFIG, the bundler in the digest)
  const differs = !configured || validateBundlerUrl(configured) !== url;
  return {
    client: new BundlerClient(url),
    ...(differs ? { override: { url, summary: {
      effect: `send this user operation on chain ${chainId} through ${new URL(url).host} (this call only)`, bundler: redactUrl(url),
      ...(configured ? { configured: redactUrl(configured) } : {}),
      note: "a bundler sees every user operation it carries and can delay or drop it; only use one the human trusts",
    } } } : {}),
  };
}

/** What the profile will actually do: explicit calls, or the decoded raw payload. */
export function describeRequest(req: ExecRequest): DecodedProfilePayload {
  return req.payload ? decodeProfilePayload(req.payload, req.profile) : describeCalls(req.calls ?? []);
}

function decodedView(d: DecodedProfilePayload) {
  return {
    kind: d.kind,
    selector: d.selector,
    totalValue: d.totalValue.toString(),
    targets: d.targets,
    calls: d.calls.map((c, i) => ({ operation: c.operation, to: c.to, value: c.value.toString(), selector: d.innerSelectors[i], data: c.data })),
    dataKeys: d.dataKeys,
    risk: d.risk,
    reasons: d.reasons,
  };
}

/**
 * Consent with the real economic content of the op: total native value, real target(s) and inner selector(s).
 * Payloads that change control (permissions, extensions, URD, ownership) or cannot be classified are "admin".
 */
export async function consentForUserOp(ctx: VerbContext, req: ExecRequest, d: DecodedProfilePayload, summary: Record<string, unknown>, verb = "exec userop", bundlerOverride?: { url: string; summary: Record<string, unknown> }, feeCeiling: bigint = DEFAULT_USEROP_FEE_CEILING): Promise<Decision> {
  // every call is checked against the policy inside requireConsent (SKILL-09), for this transport too
  const single = d.calls.length === 1 ? { target: d.calls[0].to, selector: d.innerSelectors[0] } : d.calls.length === 0 ? { target: req.profile, selector: d.selector } : {};
  // the fee ceiling (not the moving requiredPrefund) is bound and named in say
  return ctx.consent({
    verb, risk: d.risk, chainId: req.chainId, value: d.totalValue, ...single, profile: req.profile, feeCeiling,
    ...(typeof summary.signer === "string" ? { signer: summary.signer as Address } : {}),
    calls: d.calls.map((c) => ({ to: c.to, value: c.value, data: c.data, operation: c.operation })),
    ...(d.calls.length ? {} : { body: { payload: buildCallData(req).toLowerCase() } }),
    ...(bundlerOverride ? { kind: "CONFIG" as const, body: { bundler: bundlerOverride.url, ...(d.calls.length ? {} : { payload: buildCallData(req).toLowerCase() }) } } : {}),
    summary: { ...summary, decoded: decodedView(d), ...(bundlerOverride ? { bundlerOverride: bundlerOverride.summary } : {}) },
  });
}

export const userOpTransport: ExecTransport = {
  path: "userop",
  async execute(ctx: VerbContext, signer: Signer, req: ExecRequest, options: ExecOptions): Promise<ExecOutcome> {
    const opts = (options as UserOpExecOptions).userop ?? {};
    const chainId = req.chainId;
    const entryPoint: Address = ENTRYPOINT_V06;
    const decoded = describeRequest(req);
    const s = await status4337(ctx, chainId, req.profile, signer.address, entryPoint);
    if (!s.enabled) {
      throw new UpError("NOT_SUPPORTED", `ERC-4337 is not enabled for profile ${s.profile} on chain ${chainId} (missing: ${s.missing.join(", ")})`, {
        hint: hintForMissing(s),
        details: { missing: s.missing, entryPoint: s.entryPoint, extension: s.extension, signer: s.signer },
      });
    }
    const callData = buildCallData(req);
    if (!opts.skipPreflight) {
      const pf = await preflight(ctx, chainId, { entryPoint, profile: s.profile, keyManager: s.keyManager, signer: signer.address, callData });
      const err = preflightError(pf, { entryPoint, signer: signer.address, chainId });
      if (err) throw err;
    }
    const { client: bundler, override: bundlerOverride } = await resolveBundler(ctx, chainId, opts.bundlerUrl, opts.selfBundle);
    if (bundler) await bundler.verify(chainId, entryPoint);
    const mode = bundler ? "bundler" : "self-bundle";
    const gasPayer = bundler
      ? `bundler ${bundler.label} fronts gas; charged to the profile's EntryPoint deposit${opts.paymasterAndData ? " / paymaster" : ""}`
      : `controller EOA ${signer.address} fronts gas (self-bundled, NOT gasless); refunded from the profile's EntryPoint deposit`;

    // Unsigned preparation (dummy signature for every estimation/simulation, including the bundler's).
    const prep = await prepareUserOperation(ctx, {
      chainId,
      profile: s.profile,
      callData,
      signer: signer.address,
      entryPoint,
      bundler,
      paymasterAndData: opts.paymasterAndData,
      nonceKey: opts.nonceKey,
      gas: opts.gas,
    });
    const warnings = [...prep.warnings, ...decoded.reasons];
    const summary: Record<string, unknown> = {
      path: "userop (ERC-4337, EntryPoint v0.6, Extension4337)",
      profile: s.profile,
      signer: signer.address,
      keyManager: s.keyManager,
      entryPoint,
      extension: s.extension.linked,
      mode,
      gasPayer,
      description: req.description,
      deposit: prep.deposit.toString(),
      requiredPrefund: prep.requiredPrefund.toString(),
      userOpHash: prep.userOpHash,
      userOperation: { ...userOpJson(prep.op), signature: "0x" },
      signed: false,
      gasSource: prep.gasSource,
    };
    // the fee ceiling holds before any consent (no code is spent on an op that cannot pass), also in a preview
    const feeCeiling = opts.maxPrefund ?? DEFAULT_USEROP_FEE_CEILING;
    summary.feeCeiling = feeCeiling.toString();
    if (prep.requiredPrefund > feeCeiling) {
      const suggested = suggestCeiling(prep.requiredPrefund);
      throw new UpError("POLICY_DENIED", `requiredPrefund ${prep.requiredPrefund} wei is above the fee ceiling ${feeCeiling} wei; nothing was signed`, {
        hint: suggested > DEFAULT_USEROP_FEE_CEILING
          ? `a higher fee needs the human's approval code: preview with exec userop --max-prefund ${suggested} --dry-run, show details.approval.say, and re-run with the same --max-prefund and --approval "<the code from their reply>"`
          : `re-run with exec userop --max-prefund ${suggested} (inside the default ceiling)`,
        details: { requiredPrefund: prep.requiredPrefund.toString(), feeCeiling: feeCeiling.toString(), suggestedMaxPrefund: suggested.toString() },
      });
    }
    const underfunded = prep.op.paymasterAndData === "0x" && prep.deposit < prep.requiredPrefund;
    if (underfunded && !ctx.flags.dryRun) {
      throw aaUpError("AA21 didn't pay prefund", "pre-submission check", { deposit: prep.deposit, requiredPrefund: prep.requiredPrefund }, `top up the profile's EntryPoint deposit by at least ${prep.requiredPrefund - prep.deposit} wei: up account 4337 deposit --chain ${chainId} --amount ${prep.requiredPrefund - prep.deposit}`);
    }

    const decision = await consentForUserOp(ctx, req, decoded, summary, (req as { verb?: string }).verb ?? "exec userop", bundlerOverride, feeCeiling);

    const base = { path: "userop" as const, chainId, profile: s.profile, keyManager: s.keyManager, gasPayer, userOpHash: prep.userOpHash, confirmation: summary, warnings };
    // Dry-run: never sign. The output carries the unsigned op only (it cannot pass validation).
    if (ctx.flags.dryRun) return { ...base, status: "dry-run" };

    // Consent passed: sign exactly once, re-validate with the real signature, submit.
    // nothing reaches the bundler or the chain before the submission: a failure up to there gives the day's counts back
    const signed = await signPreparedUserOp(ctx, signer, prep).catch((e) => releaseUnsent(decision, e, () => false));
    await validatePrepared(ctx, signed).catch((e) => releaseUnsent(decision, e, () => false));
    const entryCalldata = bundler ? undefined : encodeFunctionData({ abi: entryPoint06Abi, functionName: "handleOps", args: [[signed.op], signer.address] });
    const result: UserOpResult = bundler ? await submitToBundler(ctx, bundler, signed) : await selfBundle(ctx, signer, signed);
    const outcome: ExecOutcome = {
      ...base,
      status: result.success ? "success" : "reverted",
      txHash: result.txHash,
      blockNumber: result.blockNumber,
      gasUsed: result.actualGasUsed?.toString(),
      explorerUrl: result.explorerUrl,
      entryCalldata,
      confirmation: { ...summary, signed: true, actualGasCost: result.actualGasCost?.toString(), mode: result.mode },
    };
    if (!result.success) {
      throw new UpError("TX_FAILED", `UserOperation ${prep.userOpHash} was included${result.txHash ? ` in ${result.txHash}` : ""} but its execution reverted: ${result.revert?.message ?? "unknown reason"} (the profile still paid ${result.actualGasCost ?? "?"} wei gas from its deposit)`, {
        hint: hintForRevert(result.revert ?? { message: "" }),
        details: { outcome, revert: result.revert },
      });
    }
    return outcome;
  },
};

registerTransport(userOpTransport);

// Shared type contracts. Every module in src/ depends only on these and on the
// helpers in src/core and src/chain. Changing a type here is an API change for
// every verb module — keep it stable.
import type { Address, Hex, PublicClient, TransactionSerializable, TypedDataDefinition, LocalAccount } from "viem";
import type { Explanation } from "../explain/types.ts";

export type { Address, Hex };

/** Trust label attached to every externally sourced fact (ABI, RPC, address, metadata). */
export type TrustLabel =
  | "bundled" // shipped with the skill, pinned + provenance
  | "onchain" // verified against chain state (code hash, eth_call)
  | "exact" // source-verified exact match (Sourcify exact / Blockscout fully verified)
  | "partial" // source-verified partial match / explorer ABI
  | "proxy" // resolved through a proxy implementation
  | "remote-unpinned" // fetched from a remote list, not pinned
  | "remote-discovered" // discovered + health-checked at runtime
  | "user" // provided by the user/agent explicitly
  | "guessed"; // selector database guess — never enough to sign value-moving calls

// ---------------------------------------------------------------------------
// Verbs (CLI commands == MCP tools)
// ---------------------------------------------------------------------------

export type ParamType = "string" | "number" | "integer" | "boolean" | "string[]" | "json";

export interface ParamDef {
  name: string; // kebab-case CLI flag name, e.g. "allowed-calls"; MCP property name is the same
  type: ParamType;
  description: string;
  required?: boolean;
  default?: unknown;
  enum?: readonly string[];
  /** Positional index for the CLI (0-based). MCP always uses named properties. */
  positional?: number;
}

/**
 * Risk class of a verb. It drives the consent model (see src/core/policy.ts):
 * - local: no chain writes, no secrets leave the machine (doctor, encode, qr …)
 * - read: chain/HTTP reads only
 * - write: sends a transaction/relay call/userop on behalf of the profile
 * - admin: changes who controls the profile or what controllers may do
 *          (permissions, controllers, ownership, extensions, 4337 enable, deployments of infra)
 * - secret: touches key material lifecycle (init, additional keys, key switch, backup)
 * - config: changes whom the skill trusts or what it acts on by default (relayers, RPC and
 *           bundler endpoints, IPFS endpoints, the default profile, aliases). Always needs the
 *           human's approval: neither --yes nor policy.allowAdmin covers it.
 */
export type RiskClass = "local" | "read" | "write" | "admin" | "secret" | "config";

export interface VerbDef {
  /** Space separated CLI path, e.g. "exec send", "account precompute". MCP tool name = "up_" + words joined by "_". */
  name: string;
  group: string;
  summary: string;
  description?: string;
  risk: RiskClass;
  /**
   * The verb changes something outside caches and generated images: the chain, the key store,
   * config.json, policy.json, profile records or a file it writes. Default: true for every risk
   * class except local and read (see verbEffects in src/core/verbs.ts). Drives the MCP hints.
   */
  changesState?: boolean;
  /**
   * The verb sends (a transaction, relay call or user operation) or signs with the agent's key
   * (messages, typed data), so it can move assets or grant rights. Default: true for risk write.
   */
  movesAssets?: boolean;
  params: ParamDef[];
  examples?: string[];
  run(ctx: VerbContext, args: Record<string, any>): Promise<VerbResult>;
}

export interface MediaFile {
  path: string; // absolute path of a generated file (PNG/SVG) the host can attach
  mimeType: string;
  description: string;
}

export interface VerbResult {
  /** Machine-readable payload (always JSON-serialisable; bigint is serialised as decimal string). */
  data: unknown;
  /** Optional human summary printed in TTY mode and returned as MCP text content. */
  text?: string;
  media?: MediaFile[];
  warnings?: string[];
}

// ---------------------------------------------------------------------------
// Chains / registry
// ---------------------------------------------------------------------------

export type ExplorerFamily = "blockscout" | "etherscan" | "routescan" | "other";

export interface Explorer {
  url: string;
  family: ExplorerFamily;
  /** API base for ABI discovery, e.g. https://explorer.execution.mainnet.lukso.network/api (blockscout) */
  apiBase?: string;
}

export interface RpcEndpoint {
  url: string;
  source: "user" | "lsp-repo" | "chainlist" | "chainid.network" | "discovered";
  tracking?: "none" | "limited" | "yes" | "unspecified";
  trust: TrustLabel;
}

export interface ChainInfo {
  chainId: number;
  name: string;
  slug: string;
  nativeSymbol: string;
  testnet: boolean;
  rpcs: RpcEndpoint[];
  explorers: Explorer[];
  bridges?: string[];
  /** LSP base contract deployment status from the lsp-smart-contracts registry. */
  lsp: {
    deployed: boolean;
    /** e.g. { "UniversalProfileInit": ["0.14.0","0.12.1"], ... } as listed upstream */
    versions: Record<string, string[]>;
    notes?: string[];
  };
  /** LSP15 relayers known for this chain (data, not a promise). */
  relayers?: { name: string; baseUrl: string; profile: "lsp15" | "lukso-live" }[];
  sourcify?: boolean;
  /** Seconds after which a head block is considered stale for health checks. */
  staleAfterSec?: number;
  /** Recommended confirmations before reporting success. */
  confirmations?: number;
}

// ---------------------------------------------------------------------------
// Signer (implemented by src/signer/*)
// ---------------------------------------------------------------------------

export type ProtectionLevel =
  | "os-keychain" // macOS login keychain / Windows DPAPI / Linux systemd-creds (encrypted at rest, OS-bound)
  | "os-keyring" // Linux Secret Service (desktop session)
  | "vm-protected-file" // 0600 file inside an isolated agent VM (dots/Muse) — owner-approved
  | "protected-file" // 0600 file on a normal machine (explicit opt-in)
  | "remote-signer" // key lives in a remote policy signer
  | "ephemeral"; // in-memory test key (tests only)

export interface ProtectionInfo {
  backend: string;
  level: ProtectionLevel;
  unattended: boolean;
  encryptedAtRest: boolean;
  notes: string[];
}

export interface Signer {
  readonly address: Address;
  readonly protection: ProtectionInfo;
  /** EIP-191 personal_sign over raw bytes or a utf8 string. */
  signMessage(message: { raw: Hex } | string): Promise<Hex>;
  /** EIP-191 version 0x00 ("intended validator") — LSP25 relay signatures. */
  signIntendedValidator(validator: Address, data: Hex): Promise<Hex>;
  signTypedData(td: TypedDataDefinition): Promise<Hex>;
  signTransaction(tx: TransactionSerializable): Promise<Hex>;
  /** viem LocalAccount view of this signer (for wallet clients). Never exposes the private key. */
  toAccount(): LocalAccount;
}

export interface BackendProbe {
  id: string;
  available: boolean;
  unattended: boolean;
  level: ProtectionLevel;
  reason: string;
}

export interface SignerBackend {
  readonly id: string;
  readonly label: string;
  probe(): Promise<BackendProbe>;
  /**
   * Generate a new secp256k1 key inside the backend; returns the public address only.
   * `beforeStore` runs with the new (public) address after the key is generated and before it
   * is stored; if it throws, nothing is stored (used to record the key in the recovery inventory first).
   */
  create(beforeStore?: (address: Address) => Promise<void>): Promise<Address>;
  /** Import an existing private key (tests only). */
  importKey?(privateKey: Hex, beforeStore?: (address: Address) => Promise<void>): Promise<Address>;
  load(address: Address): Promise<Signer>;
  remove(address: Address): Promise<void>;
  has(address: Address): Promise<boolean>;
}

// ---------------------------------------------------------------------------
// Context handed to every verb
// ---------------------------------------------------------------------------

export interface Registry {
  chains(): ChainInfo[];
  chain(idOrName: string | number): ChainInfo; // throws UpError CHAIN_UNKNOWN
  contracts(): Record<string, unknown>;
  protocols(): Record<string, unknown>;
  canonical(name: string, version?: string): Address | undefined;
}

export interface RpcManager {
  publicClient(chainId: number): PublicClient;
  request<T = unknown>(chainId: number, method: string, params?: unknown[]): Promise<T>;
  /**
   * One request to the endpoint `request` uses, without failover and without demoting it: for optional methods a
   * node may not offer (eth_simulateV1). Throws the node's own error.
   */
  ask?<T = unknown>(chainId: number, method: string, params?: unknown[], timeoutMs?: number, read?: (res: Response) => Promise<unknown>): Promise<T>;
  /** The URL of the endpoint `request` uses right now (undefined before the first request of this process). */
  inUse?(chainId: number): Promise<string | undefined>;
  ranked(chainId: number): RpcEndpoint[];
  verify(chainId: number): Promise<RpcHealth[]>;
}

export interface RpcHealth {
  url: string;
  ok: boolean;
  chainIdMatches?: boolean;
  blockNumber?: string;
  blockAgeSec?: number;
  latencyMs?: number;
  error?: string;
  checkedAt: string;
}

/**
 * Approval kinds (2.0.0). `action`: a write or admin above the limits (plain code). The others are the
 * sensitive kinds; their code is only accepted with the kind word in front ("LIMIT K7M-4QX"). A code of
 * one kind never satisfies another. The mapping per verb is src/core/approval-kinds.ts.
 */
export type ApprovalKind = "action" | "LIMIT" | "LEVEL" | "CONFIG" | "KEYSTORE" | "EXPORT";
/** A verb's kind in the verb table: `none` = the verb never asks for consent (listed by hand). */
export type VerbApprovalKind = ApprovalKind | "none";

/** One inner call of an action, after decoding (2.0.0 WP2 adds nested execute/executeBatch). */
export interface ConsentCall {
  to: Address;
  value: bigint;
  data: Hex;
  /** ERC725X operation (0 CALL …); absent for a plain transaction from the controller. */
  operation?: number;
}

/**
 * What a code was issued for: shown to the human through the agent (`details.approval` of
 * CONSENT_REQUIRED / POLICY_DENIED, `data.approval` of a --dry-run preview).
 */
export interface ApprovalOffer {
  /** The one-time code as shown, e.g. "K7M-4QX". Never stored or logged by the skill. */
  code: string;
  kind: ApprovalKind;
  /** Exactly what the human replies and the agent passes as --approval: the code, with the kind word for sensitive kinds. */
  reply: string;
  /** ISO time after which the code no longer works. */
  expiresAt: string;
  /** A ready sentence for the agent to show the human verbatim. For EXPORT with a generated password it carries the password (the one released field). */
  say: string;
  /** EXPORT only (session C fills it): the safe-channel rules. */
  handling?: unknown;
}

/** How an action was allowed (`ctx.consent`). The audit line records via, kind and digest; never a code or free text. */
export interface Decision {
  /** policy: inside the limits with --yes. code: the human's one-time code. host: the human accepted the host's own box (kind action only, opt-in). preview: --dry-run (nothing is sent). */
  via: "policy" | "code" | "host" | "preview";
  kind: ApprovalKind;
  /** SHA-256 (hex) of the canonical action (verb, kind, chain, profile, signer, body). Empty for local/read verbs. */
  digest: string;
  /** preview only: the code issued for the previewed action, when it would need one. */
  approval?: ApprovalOffer;
  /** What the action does and what could go wrong (session D1): the output layer shows it as `data.explain`. */
  explain?: Explanation;
  /** via code, EXPORT with passwordSource "generated" only: the password generated when the code was issued (registered with the output guard). */
  generatedPassword?: string;
  /**
   * policy, code or host: gives back what the decision counted toward the day's limits (policy-eval.ts recordAction),
   * for a send that failed before broadcast. Idempotent. Never gives back a consumed code. Session B wires the callers.
   */
  release?: () => Promise<void>;
}

export interface ConsentRequest {
  verb: string;
  risk: RiskClass;
  /** The approval kind; default: the verb table (approval-kinds.ts), then the risk class (config → CONFIG, secret → KEYSTORE, else action). */
  kind?: ApprovalKind;
  chainId?: number;
  summary: Record<string, unknown>; // the confirmation block (actor, target, value, decoded call, gas payer, path)
  value?: bigint;
  target?: Address;
  selector?: Hex;
  /**
   * Every call of the action with full calldata. The policy and token-guard checks run for each of them
   * (all transports), and they are part of the digest, so a code never covers another recipient, amount or call list.
   */
  calls?: ConsentCall[];
  /** The acting profile and the signing key, part of the digest. */
  profile?: Address;
  signer?: Address;
  /**
   * The digest body when it is not the calls: e.g. the normalised arguments of a config, key or policy verb, the
   * quote fields of x402 pay. Must not hold nonces, gas prices, absolute timestamps or any password value.
   */
  body?: unknown;
  /**
   * Relay calls: the validity duration in whole seconds, or "unlimited" (validUntil 0, whatever validFrom says). Part of
   * the digest as a bigint (approval.ts relayWindow); a negative duration is refused.
   */
  relayValidity?: bigint | number | "unlimited";
  /** User operations: the largest prefund the profile may pay, in wei (part of the digest and of `say`). */
  feeCeiling?: bigint;
  /** EXPORT (session C fills it): the safe-channel rules, copied to the offer (`approval.handling`) and to `details.handling` of the refusal. */
  handling?: unknown;
  /** EXPORT: where the backup password comes from (part of the digest). "generated": the code's issue generates one (session C wires it). */
  passwordSource?: "generated" | "supplied";
  /**
   * The verb's normalised arguments (without approval, yes, dry-run, json, quote or any password value), set by the
   * context from the CLI/MCP call: part of the digest, so a code for one set of arguments never passes another.
   */
  verbArgs?: Record<string, unknown>;
  /** A plain sentence of what the action does, for `say` ("send 12 LYX to 0xAbC…123 on LUKSO"). */
  describe?: string;
  /** Set when the action exceeds a limit the human set for this verb (e.g. the x402 budget): --yes is refused with
   *  this reason (POLICY_DENIED) and only a code lets this one action through; the limit never changes. */
  outside?: string;
  /** Set when only the human can allow the action whatever the policy says (an untrusted ABI, locking the profile,
   *  renouncing, typed data, call value from the agent's gas money): CONSENT_REQUIRED; the code's `say` names it. */
  needsHuman?: string;
  /** Replaces the preview in the audit log, e.g. for x402 pay. */
  auditSummary?: Record<string, unknown>;
  /**
   * The verb's own explanation of the action (a signature request, a payment): shown as `explain` and used for the
   * approval sentence. Without it the decision explains write and admin actions itself (explain/run.ts). Display
   * only: it is never part of the digest.
   */
  explain?: Explanation;
  /**
   * For a request that carries both `calls` and a profile payload (`body.payload`): the payload runs after the calls
   * (default: before them). Read only by the preview (explain/simulate.ts), so both parts are simulated in the order
   * they will run. Never part of the digest.
   */
  payloadAfterCalls?: boolean;
}

export interface Flags {
  json: boolean;
  dryRun: boolean;
  yes: boolean;
  chain?: string;
  profile?: string;
}

export interface VerbContext {
  readonly home: string;
  readonly flags: Flags;
  readonly registry: Registry;
  readonly rpc: RpcManager;
  config(): Promise<UpConfig>;
  /**
   * Saves the fields the caller changed relative to the config it read, merged into the latest
   * config.json under the shared config lock (never writes back a stale copy; keys stay listed).
   */
  saveConfig(cfg: UpConfig): Promise<void>;
  /**
   * Fresh read-modify-write under the shared config lock: `fn` gets the latest config.json and
   * returns (or mutates) the next one. Keys listed before stay listed (keys are permanent).
   */
  updateConfig(fn: (latest: UpConfig) => UpConfig | void | Promise<UpConfig | void>): Promise<UpConfig>;
  /** Drops the cached config and reads config.json again (used after taking the write lock). */
  refreshConfig?(): Promise<UpConfig>;
  /**
   * Loads the controller signer for `chainId`: the chain's own key (config.chainControllers)
   * or the default key (config.controller). Without `chainId` the verb's chain (--chain or the
   * default chain) is used; with no chain at all, the default key. Throws NO_SIGNER if none.
   */
  signer(chainId?: number): Promise<Signer>;
  /**
   * The one decision for an action (src/core/approval.ts): returns how it was allowed, or throws
   * CONSENT_REQUIRED / POLICY_DENIED (with `details.approval`, a one-time code) or APPROVAL_CODE_REQUIRED /
   * APPROVAL_CODE_INVALID. A --dry-run returns `via: "preview"` and, when the action would need approval, the code.
   */
  consent(req: ConsentRequest): Promise<Decision>;
  /** Codes issued by --dry-run previews during this run (the output layer shows them as data.approval). */
  issuedApprovals?(): ApprovalOffer[];
  /** The explained decisions and the receipts of this run (the output layer shows them as data.explain). */
  explained?(): { decisions: { explain: Explanation; verb: string; digest: string; chainId?: number; via: string }[]; receipts: { chainId: number; receipt: any }[] };
  /** Notes the receipt of something this run sent, so the result can say what happened (decoded like a simulation). */
  noteReceipt?(chainId: number, receipt: unknown): void;
  /** Resolve chain from args/flags/config default. */
  chainId(arg?: string | number): number;
  /**
   * The profile this verb acts as/for on `chainId` (default: the verb's chain): its identity
   * (`identity()`), mapped to the chain-specific address when one is linked for that chain
   * (`up profile link`). Use for the acting profile only — counterparties use resolveAddress().
   */
  profile(arg?: string, chainId?: number): Promise<Address>;
  /** The profile identity from args/flags/alias/config default, without any per-chain mapping. */
  identity(arg?: string): Promise<Address>;
  /** Any address or alias (recipients, operators, targets) — never mapped per chain. */
  resolveAddress(arg: string): Promise<Address>;
  log(message: string): void;
}

export interface UpConfig {
  version: 1;
  /** Active (default) controller key (public address) and its backend id. Used on every chain without its own key. */
  controller?: { address: Address; backend: string; createdAt: string };
  /**
   * Optional chain-specific controller keys: chainId → key. The profile is one account on
   * many chains; a chain listed here signs with its own key (set with up key activate
   * <address> --chain <id>). Absent = the default key everywhere.
   */
  chainControllers?: Record<string, { address: Address; backend: string; createdAt: string }>;
  /**
   * Keys the agent signed with before and no longer uses by default (public data only). Keys are
   * permanent: they stay in their key store and stay listed here, never deleted. chainId is set
   * for a key that was used on one chain only. Older configs listed these under a legacy field
   * name; they load into this one (see upgradeConfig in src/core/context.ts).
   */
  previousControllers?: { address: Address; backend: string; switchedAt: string; chainId?: number }[];
  defaultChain?: number;
  defaultProfile?: Address;
  aliases?: Record<string, Address>;
  chains?: number[]; // chains the user selected
  rpcOverrides?: Record<string, string[]>; // chainId -> urls (user first)
  relayers?: { name: string; baseUrl: string; chainIds: number[]; profile: "lsp15" | "lukso-live" }[];
  bundlers?: Record<string, string>; // chainId -> bundler RPC url
  explorerKeys?: Record<string, string>; // e.g. { etherscan: "<key>" } — optional, user-provided
  /** IPFS upload settings for profile metadata (public values; credentials live in ipfsKeys). */
  ipfs?: { provider?: "universalprofile" | "pinata" | "kubo"; gateway?: string; kuboUrl?: string };
  /** IPFS upload credentials — optional, user-provided, never printed (redacted like explorerKeys). Env vars take precedence. */
  ipfsKeys?: { universalprofile?: string; pinata?: string; kuboAuth?: string };
}

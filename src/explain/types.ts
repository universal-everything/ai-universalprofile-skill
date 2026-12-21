// "Explain before you act" (2.0.0 session D1): the shapes shared by the simulation, the consequence explainer and
// the plain sentences. Types only: importing this file adds nothing to a bundle.
import type { Address, Hex } from "viem";

/**
 * How much attention an action needs, lowest first. The mobile app's colours map onto it:
 * blue (L0) → notable, orange (L1) and amber removals → caution, red (L2, L3, lock-out, ownership) → danger.
 * `routine` is everything the app shows with a plain grey tag (a send, a follow, a profile edit).
 */
export type Severity = "routine" | "notable" | "caution" | "danger";
export const SEVERITY_ORDER: Record<Severity, number> = { routine: 0, notable: 1, caution: 2, danger: 3 };
export const SEVERITY_EMOJI: Record<Severity, string> = { routine: "", notable: "ℹ️", caution: "⚠️", danger: "🛑" };

/** One thing that could go wrong, with the id of the rule or warning of the mobile risk model it comes from. */
export interface Danger {
  /** Stable id: a mobile warning id (W1, W2a, W20 …) or a skill id (X…) for cases the app has no window for. */
  id: string;
  tone: "danger" | "caution" | "info";
  text: string;
}

export interface TokenFacts {
  symbol?: string;
  name?: string;
  decimals?: number;
  standard?: "LSP7" | "LSP8" | "ERC20" | "ERC721" | "ERC1155";
}

/** Everything the pure functions know about names and units; filled by run.ts, never guessed. */
export interface Lookup {
  chainId: number;
  chainName: string;
  nativeSymbol: string;
  /** The acting profile and the agent's key, when the action has them. */
  profile?: Address;
  signer?: Address;
  /** lowercase address → a name the skill may show (an alias, "my profile", a known contract). */
  names: Record<string, string>;
  /** lowercase token address → what the token says about itself (untrusted display data). */
  tokens: Record<string, TokenFacts>;
}

export type StateChange =
  | { kind: "native"; from: Address; to: Address; amount: string; text: string }
  | { kind: "token"; token: Address; standard: string; from: Address; to: Address; amount?: string; tokenId?: string; text: string }
  | { kind: "approval"; token: Address; standard: string; owner: Address; spender: Address; amount?: string; tokenId?: string; unlimited: boolean; revoked: boolean; all?: boolean; text: string }
  | { kind: "data"; contract: Address; key: Hex; value?: Hex; keyName?: string; label: string; class: string; text: string }
  | { kind: "ownership"; contract: Address; step: "transfer-started" | "transferred" | "renounce-started" | "renounced"; from?: Address; to?: Address; text: string }
  | { kind: "deploy"; address: Address; by?: Address; text: string }
  | { kind: "social"; action: "follow" | "unfollow"; who: Address; target: Address; text: string }
  /** Recognised plumbing (Executed, PermissionsVerified, UniversalReceiver …): listed, never in the short sentence. */
  | { kind: "plumbing"; address: Address; event: string; text: string }
  /** An event the skill cannot read. Never hidden. */
  | { kind: "unknown"; address: Address; topic0?: Hex; text: string }
  /** The acting profile's own net change of one asset over the whole action. */
  | { kind: "balance"; account: Address; asset: "native" | Address; delta: string; text: string };

export interface RawLog {
  address: string;
  topics: readonly string[];
  data: string;
}

export interface SimulationReport {
  /** eth_simulateV1: real state changes. eth_call: only "it will not fail". none: nothing could be checked. */
  method: "eth_simulateV1" | "eth_call" | "receipt" | "none";
  /** false when another call than the one that will be sent was simulated (relay, user operation). */
  exact: boolean;
  /** What was simulated instead, in plain words (set when exact is false). */
  note?: string;
  /** The simulated call would fail: why, decoded. Text from the contract is cleaned, cut and quoted ("the contract says: …"). */
  reverted?: string;
  /** The node's answer was larger than the skill reads (too many events): what was read, in plain words. */
  incomplete?: string;
  /** Latest block the simulation ran against. */
  block?: string;
  caveats: string[];
}

export interface Explanation {
  severity: Severity;
  /** "" for routine. */
  emoji: string;
  /** A title: what the action is, in a few words. */
  headline: string;
  /** The action as a phrase that completes "I'd like to …" / "<name> wants to …" (no network name, no full stop). */
  what: string;
  /** What it does, one plain line each (from the decoded action and, when there is one, the simulation). */
  effects: string[];
  /** What could go wrong, most serious first. */
  dangers: Danger[];
  /** Can it be taken back afterwards? */
  reversible: "yes" | "partly" | "no" | "unknown";
  reversibleNote: string;
  /** One or two sentences for the human: no wei, no hex selectors, no field names. */
  sayShort: string;
  /** The full explanation: the short sentence, the effects, the dangers, whether it can be undone, the caveats. */
  sayLong: string;
  /**
   * The behaviour rule (SKILL.md "Explain before you act"): when the human asked for this specific action and this is
   * true, show sayLong and wait for their go before running it. It is a conversational go, not an approval: inside the
   * limits no code is needed. Under an autonomous mandate inside the limits the agent does not come back.
   */
  confirmFirst: boolean;
  confirmReason?: string;
  simulation: SimulationReport;
  stateChanges: StateChange[];
  /** false: a preview (before). true: what happened (after a real send, from the receipt). */
  done: boolean;
  /** How many of its calls the skill could not read in detail (an unknown function, or one it can only name). */
  unread?: number;
  /**
   * true when everything the action does is ordinary: it sends coins, tokens or NFTs, or makes contract calls the
   * skill can read or name. Never set when any part gives someone a right over the profile's assets, changes who
   * controls or owns the profile or which code runs for it, is a function the skill cannot read, or when the request
   * is a signature or a settings change. The host's own box takes ordinary actions only (core/approval.ts boxMayAsk).
   */
  ordinary?: true;
}

/** A signature request, as the signing verbs describe it to the explainer. */
export type SignatureRequest =
  | { type: "message"; message: string; raw?: boolean }
  | { type: "typed-data"; domain: Record<string, unknown>; primaryType: string; message: Record<string, unknown>; types?: Record<string, readonly { name: string; type: string }[]> };

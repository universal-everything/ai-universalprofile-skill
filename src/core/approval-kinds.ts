// The approval kind of every verb that changes state (2.0.0, plan WP1 "Kinds"). Nothing is settled by
// default: test/unit/core/security-102.test.ts fails for a state-changing verb that is not listed here.
// Sessions adding verbs add their row here (policy preset → LEVEL, key rebind → KEYSTORE).
//
// A request can name a stricter kind for one case (ConsentRequest.kind): `policy set` is LIMIT (until the
// loosening rule lands, every policy set is LIMIT: fail closed), `exec userop --bundler` with another
// bundler is CONFIG, `profile join` asks CONFIG for its config change only.
import type { VerbApprovalKind } from "./types.ts";

export const VERB_APPROVAL_KINDS: Readonly<Record<string, VerbApprovalKind>> = {
  // action: a write or admin above the limits
  "account 4337 deploy-entrypoint": "action",
  "account 4337 deploy-extension": "action",
  "account 4337 deposit": "action",
  "account 4337 disable": "action",
  "account 4337 enable": "action",
  "account 4337 withdraw": "action",
  "account data set": "action",
  "account deploy": "action",
  "account extensions add": "action",
  "account extensions remove": "action",
  "account manifest export": "action",
  "account urd set": "action",
  "allowed-calls set": "action",
  "allowed-keys set": "action",
  "contract call": "action",
  "controller add": "action",
  "controller edit": "action",
  "controller remove": "action",
  "exec batch": "action",
  "exec relay": "action",
  "exec send": "action",
  "exec userop": "action",
  follow: "action",
  "follow batch": "action",
  "nonce channel create": "action",
  "ownership accept": "action",
  "ownership renounce": "action",
  "ownership transfer": "action",
  "profile metadata set": "action",
  "relayer execute": "action",
  "sign message": "action",
  "sign typed-data": "action",
  "token approve": "action",
  "token transfer": "action",
  unfollow: "action",
  "x402 pay": "action",
  // LIMIT: policy set (loosening; until session B's loosening rule every policy set, fail closed)
  "policy set": "LIMIT",
  // LEVEL: policy preset (session B)
  "policy preset": "LEVEL",
  // CONFIG: whom the skill trusts or acts for
  "bundler set": "CONFIG",
  "chains rpc set": "CONFIG",
  "config set": "CONFIG",
  "relayer add": "CONFIG",
  "relayer remove": "CONFIG",
  "profile link": "CONFIG",
  "profile join": "CONFIG",
  // KEYSTORE: key store choices and key lifecycle
  "backup import": "KEYSTORE",
  "key activate": "KEYSTORE",
  "key new-candidate": "KEYSTORE",
  "key rebind": "KEYSTORE",
  // TODO(session C, WP4 F5): `init --backend <not auto>` and `start --backend/--host` need a KEYSTORE code;
  // `auto` stays free. Until then both create the first key without consent, as in 1.x.
  init: "KEYSTORE",
  start: "KEYSTORE",
  // EXPORT: every file that carries keys
  "backup export": "EXPORT",
  "key backup": "EXPORT",
  // none: state-changing by the MCP hints, but no consent by design (caches, an index, a link file, a quota login)
  "backup list": "none",
  "chains add": "none",
  "chains refresh": "none",
  "chains rpc find": "none",
  "permissions authorize-link": "none",
  "relayer quota": "none",
};

/** Verbs whose kind is used only in some cases; every other listed verb asks for consent on every run that changes something. */
export const CONDITIONAL_APPROVAL: Readonly<Record<string, string>> = {
  init: "only a non-auto key store (session C)",
  start: "only a non-auto key store or --host (session C)",
  "profile join": "only when it saves a default profile or an alias",
  "account manifest export": "only with --out (writes a file)",
  "backup export": "only for key-carrying modes",
  "account 4337 deploy-extension": "only when the extension is not deployed yet",
  "config set": "only for default-profile, alias, ipfs-provider, ipfs-gateway and kubo-url (setup.ts HUMAN_CONFIG_KEYS); not for a default-profile that this state folder deployed itself (explain/run.ts ownDeployedProfile)",
};

# Permissions: what each controller may do

A Universal Profile is owned by its LSP6 Key Manager. Every address that may act for the profile is a **controller**, and its powers are stored in the profile's own ERC725Y data **on each chain where the profile is deployed**: the same profile can have different controllers and permissions on different chains. Granting, changing or removing permissions is an **admin action**: explain it in plain words first (`--dry-run` gives you the explanation and the sentence to show). It then answers with a one-time code for the human (re-run with `--approval "<code from their reply>"`), unless their limits let you change control on your own (`allowAdmin`, off by default: `references/security.md`). Read the current state with `up permissions list` (all controllers) and `up permissions show <address>` (one controller, decoded).

## Permission bits (LSP6)

A controller's permissions are one 32-byte value; each bit grants one power. Bits 0–22 come from `@lukso/lsp6-contracts`; bit 23 is defined only inside the `Extension4337` contract.

| Bit | Name | Plain words | Risk |
| --- | --- | --- | --- |
| 0 | `CHANGEOWNER` | Can transfer ownership of the profile, i.e. replace the Key Manager and everything it enforces. | **Total control** |
| 1 | `ADDCONTROLLER` | Can add new controllers and set their initial permissions (including powerful ones). | **Near-total control** |
| 2 | `EDITPERMISSIONS` | Can change the permissions of existing controllers, including its own and removing others. | **Near-total control** |
| 3 | `ADDEXTENSIONS` | Can add new functions to the profile by registering LSP17 extension contracts. | High |
| 4 | `CHANGEEXTENSIONS` | Can replace or remove registered extensions. | High |
| 5 | `ADDUNIVERSALRECEIVERDELEGATE` | Can set a Universal Receiver Delegate (code that reacts to incoming tokens and value). | High |
| 6 | `CHANGEUNIVERSALRECEIVERDELEGATE` | Can replace or remove Universal Receiver Delegates. | High |
| 7 | `REENTRANCY` | Can re-enter the profile while another execution is running (needed by some batch and callback flows). | Medium |
| 8 | `SUPER_TRANSFERVALUE` | Can send the profile's native coin to **any** address. | High |
| 9 | `TRANSFERVALUE` | Can send native coin only to addresses listed in its AllowedCalls. | Medium |
| 10 | `SUPER_CALL` | Can call **any** contract and function as the profile (including token transfers and approvals). | High |
| 11 | `CALL` | Can call only the contracts/functions listed in its AllowedCalls. | Medium |
| 12 | `SUPER_STATICCALL` | Can make read-only calls to any contract as the profile. | Low |
| 13 | `STATICCALL` | Can make read-only calls to listed contracts. | Low |
| 14 | `SUPER_DELEGATECALL` | Would run foreign code inside the profile. The Key Manager blocks delegate calls anyway. | **Never grant** |
| 15 | `DELEGATECALL` | Same, restricted to a list. | **Never grant** |
| 16 | `DEPLOY` | Can deploy new contracts from the profile (CREATE/CREATE2). | Medium |
| 17 | `SUPER_SETDATA` | Can write any profile data key, except permission, delegate and extension keys (those need bits 1–6). | Medium |
| 18 | `SETDATA` | Can write only the data keys listed in its AllowedERC725YDataKeys. | Low–medium |
| 19 | `ENCRYPT` | Signal for apps that the controller may encrypt on behalf of the profile. Not enforced on-chain. | Low |
| 20 | `DECRYPT` | Signal for apps that the controller may decrypt on behalf of the profile. Not enforced on-chain. | Low |
| 21 | `SIGN` | Signatures by this controller count as the profile's signature (ERC-1271): logins, CoW orders, x402 payments, permits. | Medium–high (a signature can authorise off-chain spending) |
| 22 | `EXECUTE_RELAY_CALL` | Can use signed relay calls (LSP25), so a relayer pays gas. | Low on its own (the payload still needs its own permissions) |
| 23 | 4337 (`_4337_PERMISSION`, value `0x…00800000`) | Can sign ERC-4337 UserOperations for the profile. Only meaningful when ERC-4337 is enabled. | Medium |

`ALL_PERMISSIONS` = `0x00000000000000000000000000000000000000000000000000000000007f3f7f`: every bit above except `REENTRANCY`, both `DELEGATECALL` bits and bit 23.

`SUPER_*` bits skip the allow-lists entirely. Prefer the plain bits plus allow-lists whenever the human can say what the agent should touch.

## Allow-lists

The plain `CALL`, `TRANSFERVALUE`, `STATICCALL` and `SETDATA` bits do nothing without a matching allow-list entry: the Key Manager reverts with `NoCallsAllowed` / `NoERC725YDataKeysAllowed` when the list is empty and with `NotAllowedCall` / `NotAllowedERC725YDataKey` when nothing matches. `up allowed-calls show|set` and `up allowed-keys show|set` read and write them; `up permissions encode|decode` converts between JSON and the stored bytes.

### AllowedCalls

Each entry says: *this controller may make these kinds of calls, to this address, on contracts of this standard, to this function.*

| Field | Size | Meaning | Wildcard |
| --- | --- | --- | --- |
| call types | 4 bytes | bit flags: `0x00000001` send value, `0x00000002` call, `0x00000004` static call, `0x00000008` delegate call (never) | — |
| address | 20 bytes | the target contract or recipient | `0xffffffffffffffffffffffffffffffffffffffff` = any address |
| standard | 4 bytes | ERC-165 interface id the target must support (e.g. LSP7 `0xc52d6008`) | `0xffffffff` = any |
| function | 4 bytes | function selector (e.g. `0x760d9bba` for LSP7 `transfer`) | `0xffffffff` = any |

- An entry with address, standard and function all set to wildcards is rejected (`InvalidWhitelistedCall`); use `SUPER_CALL` deliberately instead.
- A non-wildcard standard makes the Key Manager check the target with ERC-165 first. That check fails for plain wallets (EOAs), so use the wildcard standard for entries that send value to people.
- Stored under data key `AddressPermissions:AllowedCalls:<controller>` = `0x4b80742de2bf393a64c70000` + 20-byte address, as a compact bytes array: each entry is `0x0020` followed by the 32 bytes above.

Examples in words (the verb builds the bytes):
- "May transfer one specific LSP7 token": call type CALL, address = token, standard = LSP7 `0xc52d6008`, function = `0x760d9bba`.
- "May send LYX to my wallet": call type VALUE, address = the wallet, standard and function = wildcards.
- "May follow and unfollow": call type CALL, address = the LSP26 registry, function = `follow` `0x4dbf27cc` (and a second entry for `unfollow` `0x015a4ead`).

### AllowedERC725YDataKeys

A list of data keys (32 bytes) or key prefixes (1–31 bytes) the controller may write with `SETDATA`. A prefix allows every key that starts with it, e.g. the 10-byte prefix of a mapping key allows all entries of that mapping. Stored under `AddressPermissions:AllowedERC725YDataKeys:<controller>` = `0x4b80742de2bf866c29110000` + address, as a compact bytes array (`2-byte length ‖ key`) per entry. To let the agent update its public profile, allow the `LSP3Profile` key `0x5ef83ad9559033e6e941db7d7c495acdce616347d28e90c7ce47cbfcfcad3bc5`.

## Where permissions live

| Data key | Value |
| --- | --- |
| `AddressPermissions:Permissions:<controller>` = `0x4b80742de2bf82acb3630000` + address | the 32-byte permission value |
| `AddressPermissions[]` length = `0xdf30dba06db6a30e65354d9a64c609861f089545ca58c6b4dbe31a5f338cb0e3` | number of controllers |
| `AddressPermissions[]` index = `0xdf30dba06db6a30e65354d9a64c60986` + 16-byte index | controller address at that index |

The Key Manager enforces the `Permissions:<controller>` key; the array is the list apps use to enumerate controllers. `controller add|edit|remove` keep both consistent in one `setDataBatch`.

## Presets

`up permissions presets` prints each preset with its exact 32-byte value and plain-words description. Always show the value before writing it.

| Preset | Bits | For | Notes |
| --- | --- | --- | --- |
| `agent-owner` | `ALL_PERMISSIONS` | the agent on a profile it deployed itself (J1) | Full control. Add a human controller early. |
| `agent-operator` | `CALL`, `STATICCALL`, `TRANSFERVALUE`, `SETDATA`, `SIGN`, `EXECUTE_RELAY_CALL` + AllowedCalls (every LSP7/LSP8 token) + AllowedERC725YDataKeys | only by name (`--preset agent-operator`); `up permissions recommend` proposes the levels below instead (2.0.0) | Worst case: it can move every token and NFT in the profile. Cannot change controllers, ownership or extensions. |
| `agent-reader` | `STATICCALL` (+ AllowedCalls) + `SIGN` | a read-only or quoting agent | Can still sign as the profile; drop `SIGN` if signatures are not needed. |
| `human-admin` | `ALL_PERMISSIONS` | the human's own wallet as co-controller | Recommended right after a J1 deployment as the recovery path. |
| `entrypoint-4337` | `CALL`, `TRANSFERVALUE`, `STATICCALL`, `SETDATA` (+ allow-lists mirroring the agent's scope) | the ERC-4337 EntryPoint, only when ERC-4337 is enabled | Never give the EntryPoint `CHANGEOWNER`, `ADDCONTROLLER`, `EDITPERMISSIONS` or extension bits. `SUPER_*` only on explicit request. |

### Authorization link capabilities

`up permissions authorize-link --for …` (or `--level look|social|ask-me`) turns what the agent will do into the smallest LSP6 grant and one link to https://authorize.universalprofile.cloud (LUKSO mainnet). There is no default: choose from what the human asked for. Only the bits the lists use are requested; any write power also gets `EXECUTE_RELAY_CALL` (gasless path) unless `--no-relay`.

| Capability | Permission bits | AllowedCalls / AllowedERC725YDataKeys | What it really allows |
| --- | --- | --- | --- |
| `social` | `CALL` | LSP26 registry `0xf01103E5a9909Fc0DBe8166dA7085e0285daDDcA`: `follow` `0x4dbf27cc`, `unfollow` `0x015a4ead`, `followBatch` `0xcf8711c8`, `unfollowBatch` `0x8dd1e47e` | following and unfollowing as the profile, nothing else |
| `profile` | `SETDATA` | data key `LSP3Profile` | rewriting the public profile (name, description, pictures, links, tags) |
| `tokens` | `CALL` | any address reporting LSP7 `0xc52d6008` / `0xb3c4928f` / `0xdaa746b7`, any function | moving and approving every LSP7 token the profile holds |
| `nfts` | `CALL` | any address reporting LSP8 `0x3a271706` / `0xecad9f75` / `0x30dc5278`, any function | moving and approving every LSP8 NFT the profile holds |
| `pay` + `--pay-to` | `TRANSFERVALUE` | VALUE to each listed address | sending any amount of LYX to those addresses only |
| `sign` | `SIGN` | — | signatures that count as the profile's (logins, off-chain orders, payment approvals) |
| `--allow-targets` | `CALL` / `STATICCALL` / `TRANSFERVALUE` as the entries use them | the given entries (no all-wildcard, no DELEGATECALL) | exactly those contracts and functions |
| `--allowed-keys` | `SETDATA` | the given keys or prefixes (never permission, controller-list, delegate or extension keys) | exactly those data keys |
| `--elevated` | `SUPER_CALL`, `SUPER_TRANSFERVALUE`, `SUPER_STATICCALL`, `SUPER_SETDATA`, `DEPLOY` | — | no limits for that kind of action; only on the human's explicit request (the page shows them unticked) |

Never through a link (the website refuses the whole link): `CHANGEOWNER`, `ADDCONTROLLER`, `EDITPERMISSIONS`, `ADDEXTENSIONS`, `CHANGEEXTENSIONS`, `ADDUNIVERSALRECEIVERDELEGATE`, `CHANGEUNIVERSALRECEIVERDELEGATE`, `REENTRANCY`, `DELEGATECALL`, `SUPER_DELEGATECALL`. The website writes exactly the reviewed state for this one key (the human can untick bits, never add), reads it back, and `up permissions check-grant` compares it with the link: `exact`, `narrower` (fine), `broader` (tell the human), `not-authorised`.

### Autonomy levels (2.0.0)

Five levels, each with local ceilings (`up policy preset <level>`, the human's `LEVEL` code) and an on-chain preset (`up permissions recommend --level <level>`, `up permissions authorize-link --level <level>`). `up autonomy show` says which level is set, what the agent does alone, what needs a code, the worst case, what is left today, and the agent key's own on-chain permissions, balances and allowances (it flags a level that does not match the key, for example Social with token-wide `CALL`).

| Level | Local ceilings (`policy.json`) | On-chain preset | Worst case |
| --- | --- | --- | --- |
| Look only (`look`) | `maxTxPerDay: 0`: every write needs a code | `STATICCALL` on token contracts only, no `SIGN` (or no controller) | Nothing can be moved or signed. |
| Social (`social`) | targets: the follower registry and the profile; functions: follow, unfollow, `setData`; no value, no token budgets | `CALL` limited to the follower registry, `SETDATA` limited to `LSP3Profile`, no `TRANSFERVALUE` | Unwanted follows or a changed profile picture. |
| Ask me (`ask-me`) | `maxTxPerDay: 0` | only the contracts and data keys the human ticks (`--allow-targets`, `--allowed-keys`); no token-wide `CALL` (the default of `permissions recommend` and `permissions authorize-link`) | Whatever the ticked contracts allow, if the agent goes around the skill. |
| Budget (`budget`) | the amounts the human names (`--native-per-day`, `--token <address>:<perDay>[:<perTx>]`), optional `--targets`, `--source-profile` | the agent's **own** profile; the human funds it or gives an LSP7 allowance from their wallet (`authorizeOperator`); no permission on the human's profile | The money in the agent's profile plus any unused allowance. |
| Own account (`own-account`) | value and token budgets `0` until the human names amounts; other writes free within `maxTxPerDay` 50 | the agent is sole controller (`agent-owner`) | Everything in this profile, and the profile itself. |

**Which level holds when.** A brand-new setup starts with the Own-account limits but **no level**: `init` writes them before the human has picked a path, so the file does not say "Own account" yet (`up autonomy show`: `levelChosen: false`). When the agent creates its own profile (`account deploy`), those untouched limits are named Own account; nothing is loosened. On the human's own profile, joining sets no level: the agent offers the levels once and the human picks one with a `LEVEL` code (the on-chain default of the link is Ask me; the local level follows their choice). A folder upgraded from 1.x keeps its 1.x limits as `custom`.

**The levels for the human, one line each** (say these, not the table; `onboarding-ux.md`, "Level"):

- **Look only:** I can look, but never change or send anything. Worst case: nothing.
- **Social:** I follow people and update the profile's name and pictures on my own. Worst case: an odd follow or picture.
- **Ask me:** I ask you for every action. Worst case: only what you ticked in the link.
- **Budget:** I have my own profile and can only spend what you put into it. Worst case: what's in it.
- **Own account:** the profile is mine and I act on my own with everything in it. Worst case: everything in it.

What LSP6 cannot enforce: spending amounts, time limits, counts. The skill's delegated policy (`up policy show`, version 2) adds client-side limits: allowed chains, targets and functions; native value per transaction and per UTC day per chain (`maxValuePerTx`, `maxValuePerDay`); token budgets per token per day (`tokenBudgets`: units, NFTs as items; approvals and operator grants count their full amount; an unlimited approval needs a code unless the budget is `"unlimited"`); the daily number of actions; sign-in domains (`signing.siweDomains`); the longest relay window (`maxRelayValiditySeconds`); and whether admin actions run with `--yes` (`allowAdmin`). **The limits apply to the whole transaction:** calls nested in `execute`/`executeBatch` are checked one by one, the values of all calls of one action are added up before they are compared with the amount for one send and with what is left of the day, and one action counts once toward the day's number. Approved actions count toward the day's totals; a code never raises a limit. Say so whenever a human asks for a "limit", in plain words: *"These limits are kept by the skill on this computer. What my profile holds and what its permissions allow are the hard limits."*

## Controller lifecycle

- **Add** (`up controller add <address>`, needs `ADDCONTROLLER`): appends to `AddressPermissions[]`, writes the permission value and optional allow-lists. Explain that this grants permissions to an address; no key is shared and the profile address does not change.
- **Edit** (`up controller edit <address>`, needs `EDITPERMISSIONS`): changes bits and/or allow-lists. Always show before/after.
- **Remove** (`up controller remove <address>`, needs `EDITPERMISSIONS`): clears the permission value and allow-lists and removes the address from the array.
  - **Last-controller rule:** the verb refuses to remove the last controller that holds `CHANGEOWNER`, `ADDCONTROLLER` or `EDITPERMISSIONS`; doing so locks the profile forever. Only override when the human, after you explained that the profile can never be administered again, asks for exactly that; the override always needs their code, and its sentence says that nobody could ever repair the profile's access again.
  - Removing the agent's own controller ends its ability to act; confirm that is intended.
- **Per chain.** Your profile's permissions live on each chain where it is deployed: a controller added on LUKSO is not a controller on Base, and the agent may sign on some chain with its own key (`up key address` lists them). Grant and verify on every chain where the agent should act (`up permissions show <address> --chain <id>`; `up profile status` shows all chains at once).
- **Ownership (LSP14)**: `up ownership transfer <newOwner>` starts a two-step transfer; the new owner must call `acceptOwnership` (`up ownership accept`, or for a new Key Manager through that Key Manager). `up ownership renounce` is a two-call, time-windowed process that leaves the profile **without any owner, unrecoverable**; never do it without an explicit, informed human request, and say that plainly.
- **The agent's key is permanent** (never replaced or deleted; `references/security.md`). Only if it is truly lost does a co-owner or admin add a new additional key on each network; the lost key stays listed.

## Diagnosing permission errors

| Revert | Meaning | Fix |
| --- | --- | --- |
| `NoPermissionsSet(address)` | the address is not a controller on this chain | authorise it on this chain (the error hint names the chain; a grant elsewhere does not count) |
| `NotAuthorised(address, "PERMISSION")` | the controller lacks that permission on this chain | ask the human to grant exactly that bit on this chain (`up controller edit <key> --add <PERMISSION> --chain <id>`), or use a different action |
| `NoCallsAllowed(address)` | `CALL`/`TRANSFERVALUE`/`STATICCALL` without any AllowedCalls | add AllowedCalls entries |
| `NotAllowedCall(address, target, selector)` | target or function not in AllowedCalls | add an entry or use another target |
| `NoERC725YDataKeysAllowed(address)` / `NotAllowedERC725YDataKey(address, key)` | `SETDATA` without (matching) allowed keys | add the key or prefix |
| `InvalidWhitelistedCall(address)` | an AllowedCalls entry with all wildcards | rewrite the entry |
| `DelegateCallDisallowedViaKeyManager()` | delegate calls are never possible through the Key Manager | do not use DELEGATECALL |
| `CallingKeyManagerNotAllowed()` | the payload targets the Key Manager itself | target the profile functions instead |

When an action fails for lack of permissions, propose the smallest change that would allow it (one bit, or one allow-list entry) in plain words (`up permissions encode` gives you the value), and let the human decide. A change of permissions answers with a code unless the limits allow such changes; never widen to a `SUPER_*` bit just to make an error go away.

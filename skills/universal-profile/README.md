# Universal Profile 🆙 Agent Skill

**Give your AI agent a real account of its own: a smart account that you stay in control of, on LUKSO, Ethereum and 70+ other EVM networks.**

Most "crypto skills" for AI agents hand the agent a raw private key. Whoever holds that key can do *everything*, and if the key leaks or the agent makes a mistake, there is no undo and no limit. This skill takes a different approach. The agent gets a **Universal Profile**, a smart-contract account built on [ERC725Account](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-0-ERC725Account.md) and the LUKSO standards. The account itself decides what the agent's key may do, through the **LSP6 Key Manager** at its core.

> **Good to know:** when the agent creates its own profile (the default), your AI controls this profile and everything in it. Only send what you are OK with it managing. If you want limits, authorize the AI on your own profile with scoped permissions instead.

- 🌐 Website: https://universalprofile.ai (coming soon)
- 🧩 This repository *is* the skill: a standard [Agent Skill](https://agentskills.io/specification) with [`SKILL.md`](SKILL.md) at the root (the agent reads that file; this README is for humans).
- ⚙️ Runtime: Node.js 22.14 or newer. Nothing else.
- 📜 License: [MIT-0](LICENSE)

---

## What you can ask your agent

Give it goals, not just single clicks: social, creative, community or financial. It plans the steps, does the work as your profile inside the limits you set, tells you in plain words what a bigger step would do before it takes it, and asks you for a short one-time code for anything above those limits:

- 🌐 **"Be my social scout on LUKSO.** Follow interesting creators and builders, read what they post on [Hup](https://www.hup.social) and share on [Forever Moments](https://forevermoments.life), send me a short daily digest of what's happening, and post our own moments with the pictures I send you."
- 💵 **"Put my 1,000 USDC to work.** Find the best stablecoin yield on Ethereum, Base and Arbitrum at established lending markets like Aave or Morpho, move it there, check daily, and switch when another market pays clearly more after gas. Send me a short weekly report of what we earned."
- 🗳️ **"Be my voice in my communities.** Keep track of the proposals in the DAOs and communities I belong to, summarise each one in two lines, vote as my profile the way I'd vote based on what I've told you, and ask me when you're unsure."
- 🎨 **"Collect art and culture I'll love.** Start on LUKSO: watch what the creators and musicians we follow release, collect the NFTs and community tokens that fit my taste, and catch the coolest new drops. Also keep an eye on drops on Ethereum and Base (OpenSea Drops, Zora, Manifold) and mint the best ones straight from their contracts. Stay within $200 a month, skip anything that looks like a scam, and keep a short gallery note on why you chose each piece."

All of this happens on-chain, as your profile: no logins or sign-ups at each app.

<details>
<summary>More ideas</summary>

**Get set up**
- "Set yourself up with your own Universal Profile on LUKSO, give it a name, a picture and a short bio, and show me how to fund it."
- "Add Base and Arbitrum too, with the same profile address, and tell me what it costs."
- "Add my wallet as a co-owner, then only allow yourself to use the contracts we agree on."

**Communities and work**
- "Join the communities I care about, read along, and tell me weekly what was decided and what's coming up."
- "Sign in to apps and forums as your profile, so you can take part for me without passwords."
- "Use my profile on Base for supported x402 data requests. You can pay up to 0.10 USDC per request and 10 USDC a month on your own; ask me before anything above that."
- "Run a small paid service: answer questions for my community and accept tips to your profile; send me a monthly summary."

**Creators and culture**
- "Collect the art and music of the creators we follow on LUKSO, within $100 a month, and tell me why you picked each piece."
- "Find the meme coins and community tokens the LUKSO community is excited about, explain each in two lines, and buy a small bag of the ones I like."
- "Also watch the NFT collections I name on Ethereum and Base and mint the next drop as soon as it opens, at most two per drop and $100 in total."
- "Publish my new track on LUKSO (e.g. via upturn), share it with our followers and on Hup, and tell me who collected it."
- "Give your profile a style that matches mine: name, picture, bio and links, and keep it up to date."

**Money**
- "Farm the most promising airdrops for me: research the top upcoming ones on EVM networks, use each protocol the way it rewards, stay within $200 in total, keep a log, and claim what we qualify for."
- "Guard my positions: watch everything my profile holds on all networks, claim and compound rewards, and move funds to safety if a stablecoin loses its peg or a protocol gets exploited."
- "Be my crypto autopilot: buy $50 of ETH every week, keep my portfolio at 60% ETH and 40% stablecoins, take some profit when ETH is up 20%, and earn yield on whatever sits idle."
- "Stake my idle LYX on LUKSO (e.g. via Stakingverse) and tell me what it earns each month."
- "Every Friday, send 5 USDC from your profile to my savings profile and tell me the balance."
- "Swap 20 USDC to ETH on Base, but only if the price impact is under 1%; otherwise wait and try again tomorrow."
- "Move 50 USDC from Ethereum to LUKSO and confirm when it arrives."
- "Lock in a fixed yield on my stablecoins until next March if it's above 6%, and remind me before it matures."
- "Show me what your profile holds on every network, in dollars, and what changed this week."

**LUKSO social**
- "Find the 20 most interesting people on LUKSO for art, music and building, follow them, and tell me why you picked each one."
- "Every evening, tell me what the people we follow posted on Hup today, and draft a reply or two I might like."
- "Post this picture as a moment on Forever Moments with a short caption, and share it with our followers."
- "Who followed us this week? Follow back the real people, skip the bots, and tell me who's worth getting to know."
- "Collect three pieces from artists we follow on Universal Page, under $30 in total, and show me before buying."

**Social and identity**
- "Follow these five creators on LUKSO, and every week follow back new followers who have a profile picture."
- "Check whether this API accepts x402 from my profile on Base. Here is a 5 USDC monthly budget with at most 0.05 USDC per request; pay on your own inside it."

**Research and safety**
- "Before we touch this contract or token, find out what it does, who deployed it and whether it's verified, and explain it in plain words."
- "Go through the tokens you've received, flag spam and scams, and never interact with them."
- "Show me who controls your profile, what each of them may do, and how much gas you have left on each network."
- "Never spend more than $20 a day without asking me."

</details>

Anything that spends or changes permissions follows the limits you set; outside them, the agent asks you first. Recurring tasks need an agent host that can schedule work. Yields and airdrops are never guaranteed.

## Why this skill is different

**🏦 An account, not just a key.** Think of a Universal Profile as a bank account and the agent's key as a debit card. The card can be limited or blocked, and the account and everything in it stays the same. With a plain wallet, the card *is* the account.

**🛂 You decide what the agent may do, and the blockchain enforces it.** The Key Manager ([LSP6](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-6-KeyManager.md)) checks every action against the permissions you granted. For example: "may transfer tokens, but only to these contracts and only these functions", "may update the profile's data but not add new controllers", or "may sign messages but not move funds". These limits live on-chain, so a confused or manipulated agent cannot step outside them.

**🤝 You can always step in.** Add your own wallet as a second controller and you can change permissions, add keys or take over the profile at any time. The address stays the same. No key is ever shared.

**🔐 The agent never sees or shares a private key.** The skill generates the agent's key itself and keeps it in the operating system's key store: macOS Keychain, Linux `systemd-creds` or a desktop keyring, Windows DPAPI, or a protected file inside a cloud agent VM. There is no command that exports it. Humans only ever see public addresses.

**✋ You set the limits; the agent explains before it acts.** Reading is free. Inside the limits you set (a daily amount, a level), the agent just does things and tells you afterwards. Anything bigger it explains first in plain words, and above your limits it asks you for a short one-time code in chat. Changes to the limits, settings, keys and backups always need a code. Everything it does is written to a local log, and "What did you do today?" gets a plain answer.

**⛽ Gas can be someone else's problem.** Besides normal transactions, the agent can send *signed relay calls* ([LSP25](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-25-ExecuteRelayCall.md)) through any relayer that speaks the [LSP15](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-15-TransactionRelayServiceAPI.md) API, so a relayer pays the gas. [ERC-4337](https://eips.ethereum.org/EIPS/eip-4337) UserOperations are available too, if you switch them on.

**🌍 One identity across many chains.** The Universal Profiles ([ERC725Account](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-0-ERC725Account.md)) base and factory contracts are deployed on 73 networks, including LUKSO, Ethereum, Base, Arbitrum, Optimism, Polygon, BNB Chain and Avalanche. A Universal Profile is one account that can be deployed on any of them, usually at the same address, because profiles are deployed deterministically. New profiles are created with the LSP23 factory V2, whose addresses nobody can take over with another setup; a network that does not have V2 yet can be added at the same address once V2 is deployed there (anyone can deploy it). Profiles created earlier keep the factory they were made with. On each chain it has its own deployment, balances, controllers and permissions, and nothing moves between chains without an explicit bridge. `up profile status` shows the whole picture at once (where the profile is deployed, whether the agent may act there, gas and relayer), every action checks the target chain first and says exactly what is missing there, and the agent can even use a separate key on some chains.

**🧰 It can talk to any contract.** A generic ABI layer finds a contract's interface through Blockscout, Etherscan V2 or Sourcify, labels how trustworthy that interface is, explains the contract before using it, and then calls it *as the profile*. Tokens (LSP7, LSP8, ERC-20, ERC-721, ERC-1155), the LSP26 follower system and ERC-1271 signatures are built in.

**📱 Made for chat.** The agent can show its address as a QR code you scan straight into MetaMask to fund it. It can also show the same identicon (blockies image) you see in LUKSO apps, so you can recognise the right profile at a glance.

**🩺 It keeps itself working.** Public RPC endpoints go stale. The skill ships a ranked list for every network, checks endpoints, demotes dead ones and finds working replacements through [Chainlist](https://chainlist.org), storing them locally.

**🪶 It runs almost anywhere.** It's plain JavaScript in readable single-file bundles. There's no `npm install`, no native modules and no admin rights. The same folder works as an Agent Skill (OpenClaw, Claude Code, Codex, Cursor, Gemini CLI and others), as a command-line tool and as an [MCP](https://modelcontextprotocol.io) server.

---

## What your agent can do with it

- **Set up:** the agent offers three ways to get started: it creates its own account with gas you provide on each network; you create the profile with the Universal Relayer (gas included on LUKSO, Ethereum, Base, BNB Chain, Arbitrum, Robinhood Chain, Polygon and Avalanche, a separate service with its own terms; link coming soon) and authorise the agent (the relayer only forwards what your profile's controllers sign and pays the gas; it never controls your profile); or you let it use a profile you already have. Then it shows the address, identicon and funding QR code.
- **Join a profile you already have:** on LUKSO the agent sends you one link to the official authorization page with its address and only the permissions it needs. You connect your profile with the Universal Profile browser extension or app, untick anything you don't want and approve in your own wallet; the agent then checks the result on-chain. It never needs your keys and never creates a second profile.
- **Manage control:** add or remove controllers, grant or narrow permissions, limit which contracts and functions it may call ("AllowedCalls") and which data it may write, add more keys or hand over ownership.
- **Hold and move value:** send native coins and tokens, receive assets, and list what the profile owns.
- **Use any contract:** read, encode, simulate and call any function on any of the supported chains, with decoded results, errors and events.
- **Sign as the profile:** produce ERC-1271 signatures that apps and other contracts can verify against the profile address.
- **Give the profile a face:** set its name, description, links, tags, profile picture and background image ([LSP3](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-3-Profile-Metadata.md)). Pictures you send in chat are checked, uploaded to IPFS, verified by hash and written on LUKSO once you have seen the preview and said go; the agent then shares the profile link (`profile.link/<name>`).
- **Be social:** follow and unfollow profiles, and read followers ([LSP26](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-26-FollowerSystem.md)).
- **Choose how to execute:** directly through the Key Manager, directly on the account, via relayers (gasless), or via ERC-4337.

**Paying an API with x402** requires a deployed, funded profile, a controller with `SIGN` and a facilitator accepting ERC-1271. The [payment guide](references/protocols.md#x402-http-payments) covers public HTTPS GETs in native USDC on Base and Base Sepolia. Set per-payment and monthly limits to delegate purchases. Both start at zero and apply only to `x402 pay`. Anything above them needs your approval in chat for that one payment. Use `x402 status` to check a purchase without paying again. Native LUKSO settlement remains outside this command.

The skill has 123 commands in total. Each is both a CLI command and an MCP tool. Full reference: [`references/verbs.md`](references/verbs.md).

## How it fits together

```
 you (chat) ──approves──▶  AI agent
                              │ signs with its controller key (never leaves the key store)
                              ▼
                    LSP6 Key Manager ── checks permissions, AllowedCalls, allowed data keys
                              │
                              ▼
              Universal Profile (LSP0 / ERC-725 account) ── the identity; holds the assets
                              │ acts as the profile
                              ▼
          any contract on any supported EVM chain (tokens, apps, other profiles …)
```

Ways to submit a transaction: **direct** (the controller pays gas), **LSP25 relay call** through an LSP15 relayer (the relayer pays), or **ERC-4337** UserOperation (opt-in). See [`execution-paths.md`](references/execution-paths.md).

## Install

Tell your agent to install the skill, or run one of these:

```bash
# OpenClaw (SKILL.md is at the root of the default branch)
openclaw skills install git:universal-everything/ai-universalprofile-skill
# OpenClaw via skills.sh, or ClawHub once published (slug: universal-profile)
openclaw skills install skills-sh:universal-everything/ai-universalprofile-skill/universal-profile
# Any Agent Skills host (Claude Code, Codex, Cursor, Gemini CLI, …)
npx skills add universal-everything/ai-universalprofile-skill
# Manual / cloud VMs (OpenAI dots, Meta Muse, servers): clone it straight into the skills directory
git clone --depth 1 https://github.com/universal-everything/ai-universalprofile-skill <your-skills-dir>/universal-profile
```

**Install only from the `main` branch or from a release.** Other branches of the repository hold the sources and work in progress, also for versions that are not released yet; they are not what you should run. **Recommended: a tagged release**, not the moving default branch. Take the release archive from [GitHub Releases](https://github.com/universal-everything/ai-universalprofile-skill/releases), or clone a tag:

```bash
git clone --depth 1 --branch vX.Y.Z https://github.com/universal-everything/ai-universalprofile-skill <your-skills-dir>/universal-profile
```

Every release archive (`universal-profile-X.Y.Z.tar.gz`) comes with a `SHA256SUMS` file and a signed build provenance attestation. Verify both before extracting (the attestation check needs the [GitHub CLI](https://cli.github.com)):

```bash
gh attestation verify universal-profile-X.Y.Z.tar.gz --repo universal-everything/ai-universalprofile-skill
shasum -a 256 -c SHA256SUMS   # on Linux: sha256sum -c SHA256SUMS
```

Then ask your agent to set up its Universal Profile. It runs `node scripts/up-doctor.mjs` to check the machine, creates its key with `node scripts/up.mjs init`, and asks you which networks to use and whether to create a new profile or join yours. MCP clients can start `node scripts/up-mcp.mjs` (stdio).

Per-host details, including OpenAI dots and Meta Muse: [`references/platforms.md`](references/platforms.md).

## The standards behind it

All LUKSO Standard Proposals (LSPs) are specified in the [LIPs repository, `LSPs/` folder](https://github.com/lukso-network/LIPs/tree/main/LSPs). The reference contracts and the deployment list for every network are in [lsp-smart-contracts](https://github.com/lukso-network/lsp-smart-contracts) ([`deployments/`](https://github.com/lukso-network/lsp-smart-contracts/tree/main/deployments)). A bundled copy of the deployment data ships inside the skill.

### The account

| Standard | In plain words | Spec | Docs |
| --- | --- | --- | --- |
| ERC-725 | A contract that can *execute* calls and *store* key/value data: the base of every profile | [ERC725 repo](https://github.com/ERC725Alliance/ERC725) | [docs](https://docs.lukso.tech/standards/erc725/) |
| LSP0 [ERC725Account](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-0-ERC725Account.md) | The Universal Profile contract itself | [LSP-0](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-0-ERC725Account.md) | [docs](https://docs.lukso.tech/standards/accounts/lsp0-erc725account/) |
| LSP6 Key Manager | The gatekeeper: which key may do what | [LSP-6](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-6-KeyManager.md) | [docs](https://docs.lukso.tech/standards/access-control/lsp6-key-manager/) |
| LSP20 Call Verification | Lets a controller call the profile directly while the Key Manager still checks it | [LSP-20](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-20-CallVerification.md) | [docs](https://docs.lukso.tech/standards/accounts/lsp20-call-verification/) |
| LSP25 Execute Relay Call | Signed "please do this for me" messages that someone else submits and pays for | [LSP-25](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-25-ExecuteRelayCall.md) | [docs](https://docs.lukso.tech/standards/accounts/lsp25-execute-relay-call/) |
| LSP15 Transaction Relay Service API | The HTTP API relayers offer (`/execute`, `/quota`) | [LSP-15](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-15-TransactionRelayServiceAPI.md) | [docs](https://docs.lukso.tech/standards/accounts/lsp15-transaction-relayer-api/) |
| LSP14 Ownable 2-Step | Safe two-step ownership hand-over | [LSP-14](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-14-Ownable2Step.md) | [docs](https://docs.lukso.tech/standards/access-control/lsp14-ownable-2-step/) |
| LSP1 Universal Receiver | A notification hook when the profile receives assets or value | [LSP-1](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-1-UniversalReceiver.md) | [docs](https://docs.lukso.tech/standards/accounts/lsp1-universal-receiver/) |
| LSP17 Contract Extension | Adds new functions to a profile later (used for ERC-721/1155 callbacks and ERC-4337) | [LSP-17](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-17-ContractExtension.md) | [docs](https://docs.lukso.tech/standards/accounts/lsp17-contract-extension/) |
| LSP23 Linked Contracts Factory | Deploys profile + Key Manager in one transaction at an address known in advance | [LSP-23](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-23-LinkedContractsFactory.md) | [docs](https://docs.lukso.tech/standards/factories/lsp23-linked-contracts-factory/) |
| LSP16 Universal Factory | Same-address deployments across chains | [LSP-16](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-16-UniversalFactory.md) | [docs](https://docs.lukso.tech/standards/factories/lsp16-universal-factory/) |
| LSP9 Vault | A sub-account a profile can own | [LSP-9](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-9-Vault.md) | [docs](https://docs.lukso.tech/standards/accounts/lsp9-vault/) |
| LSP11 Basic Social Recovery | Guardian-based recovery (optional) | [LSP-11](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-11-BasicSocialRecovery.md) | n/a |

### Profile data

| Standard | In plain words | Spec | Docs |
| --- | --- | --- | --- |
| LSP2 ERC725Y JSON Schema | How data keys are named and values encoded | [LSP-2](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-2-ERC725YJSONSchema.md) | [docs](https://docs.lukso.tech/standards/metadata/lsp2-json-schema/) |
| LSP3 Profile Metadata | Name, description, links and pictures of a profile | [LSP-3](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-3-Profile-Metadata.md) | [docs](https://docs.lukso.tech/standards/metadata/lsp3-profile-metadata/) |
| LSP5 Received Assets | The list of assets a profile holds | [LSP-5](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-5-ReceivedAssets.md) | [docs](https://docs.lukso.tech/standards/metadata/lsp5-received-assets/) |
| LSP10 Received Vaults | The list of vaults a profile owns | [LSP-10](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-10-ReceivedVaults.md) | [docs](https://docs.lukso.tech/standards/metadata/lsp10-received-vaults/) |
| LSP12 Issued Assets | The list of assets a profile created | [LSP-12](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-12-IssuedAssets.md) | [docs](https://docs.lukso.tech/standards/metadata/lsp12-issued-assets/) |

### Tokens and social

| Standard | In plain words | Spec | Docs |
| --- | --- | --- | --- |
| LSP4 Digital Asset Metadata | Name, symbol and metadata of a token or NFT collection | [LSP-4](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-4-DigitalAsset-Metadata.md) | [docs](https://docs.lukso.tech/standards/tokens/LSP4-Digital-Asset-Metadata/) |
| LSP7 Digital Asset | Fungible tokens that notify the receiver | [LSP-7](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-7-DigitalAsset.md) | [docs](https://docs.lukso.tech/standards/tokens/LSP7-Digital-Asset/) |
| LSP8 Identifiable Digital Asset | NFTs with flexible token ids and per-token data | [LSP-8](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-8-IdentifiableDigitalAsset.md) | [docs](https://docs.lukso.tech/standards/tokens/LSP8-Identifiable-Digital-Asset/) |
| LSP18 Royalties | Royalty information for assets | [LSP-18](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-18-Royalties.md) | n/a |
| LSP26 Follower System | An on-chain "follow" registry | [LSP-26](https://github.com/lukso-network/LIPs/blob/main/LSPs/LSP-26-FollowerSystem.md) | [docs](https://docs.lukso.tech/standards/accounts/lsp26-follower-system/) |

### Ethereum standards

[ERC-20](https://eips.ethereum.org/EIPS/eip-20), [ERC-721](https://eips.ethereum.org/EIPS/eip-721) and [ERC-1155](https://eips.ethereum.org/EIPS/eip-1155) tokens · [ERC-165](https://eips.ethereum.org/EIPS/eip-165) interface detection · [ERC-1271](https://eips.ethereum.org/EIPS/eip-1271) contract signatures · [ERC-4337](https://eips.ethereum.org/EIPS/eip-4337) account abstraction (opt-in) · [EIP-191](https://eips.ethereum.org/EIPS/eip-191) and [EIP-712](https://eips.ethereum.org/EIPS/eip-712) signing · [EIP-681](https://eips.ethereum.org/EIPS/eip-681) payment links in QR codes · [ERC-1967](https://eips.ethereum.org/EIPS/eip-1967) and [ERC-1167](https://eips.ethereum.org/EIPS/eip-1167) proxies.

For each standard, the full map of what the skill uses and how (function by function) is in [`references/standards.md`](references/standards.md).

## Learn more

- **LUKSO docs:** start at [Standards overview](https://docs.lukso.tech/standards/introduction/), [Benefits of the LUKSO standards](https://docs.lukso.tech/learn/benefits-lukso-standards/) and [Grant permissions](https://docs.lukso.tech/learn/universal-profile/key-manager/grant-permissions/). The main site is https://docs.lukso.tech.
- **Relay calls:** [Execute relay transactions](https://docs.lukso.tech/learn/universal-profile/key-manager/execute-relay-transactions/)
- **Specifications:** [LIPs / LSPs](https://github.com/lukso-network/LIPs/tree/main/LSPs)
- **Contracts and deployed networks:** [lsp-smart-contracts](https://github.com/lukso-network/lsp-smart-contracts) and [its `deployments/` folder](https://github.com/lukso-network/lsp-smart-contracts/tree/main/deployments)
- **RPC endpoints:** [Chainlist](https://chainlist.org)
- **Agent Skills format:** [agentskills.io specification](https://agentskills.io/specification)
- **Safety model:** [`references/security.md`](references/security.md)

## Versions

<!-- version:start (generated by build/version.mjs; do not edit by hand) -->
**Version 2.0.0** (not released yet) · [What's new](CHANGELOG.md) · [How versions work](#versions)
<!-- version:end -->

The skill follows [Semantic Versioning](https://semver.org): a **patch** version (1.1.**1**) fixes something without changing how you use it, a **minor** version (1.**1**.0) adds features and keeps everything that worked, and only a **major** version (**2**.0.0) may change or remove commands, options or results. 2.0.0 is such a version: "Upgrading from 1.x" below says what changes for you. The bundled network and contract data has its own `data-version` in `SKILL.md`.

Release history (details in [`CHANGELOG.md`](CHANGELOG.md)):

- **2.0.0** (unreleased): your agent now explains in plain words what an action does before it acts, simply acts inside the limits you set, and above them asks you for a short one-time code instead of a "yes" (it works once, only for that exact action, for five minutes, and never raises a limit); you choose how much it may do on its own, from "Look only" to its own account with a daily amount, and "What did you do today?" gets a plain answer.
- **1.1.1** (2026-12-18): if a seller's paid content ever shows your agent's own key, the content is withheld, your agent warns you that the key must be treated as leaked and replaced, and it makes no further x402 payments until you approve `up policy set` after replacing the key.
- **1.1.0** (2026-12-18): your agent can pay for web data with x402 in USDC on Base from its profile, on its own inside a monthly budget and a per-payment maximum you set, and asks you in chat before anything above them; a read-only `x402 status` checks a payment without paying again.
- **1.0.2** (2026-12-16): security fixes: changing a relayer, RPC, bundler, the default profile or an alias now needs your approval, exported files never overwrite anything, and the skill refuses unknown look-alike commands and reports edited scripts.
- **1.0.1** (2026-12-04): publishing to `main` now goes through a reviewed pull request with a test check; nothing changes in how the skill works.
- **1.0.0** (2026-12-03): new profiles are created with the safer LSP23 factory V2, so nobody can take your profile's address on another network; profiles you already have keep their address and keep working (networks the skill never recorded are confirmed once before writing). Older versions of the skill cannot add a new (V2) profile to another network, so update everywhere you use it.
- **0.3.1** (2026-11-10): two unused dependencies of the source repository are gone (the MCP SDK and zod); neither was part of the installed skill, so nothing changes in how it works, and it still works as an MCP server.
- **0.3.0** (2026-11-09): a short note that tells your agent what AP2 (Agent Payments Protocol) is and that the everyday actions of your profile never go through it, plus security updates of the source repository's dependencies (none of them is part of the installed skill, so nothing changes in how it works).
- **0.2.0** (2026-10-23): add your agent to a Universal Profile you already have with one link, with only the permissions it needs, approved in your own wallet and checked on-chain afterwards; versions kept consistent automatically.
- **0.1.0** (2026-10-10): the first published version.

**Updating:** install the skill again the same way, or run `git pull` in its folder. The agent's key, profiles and settings live in `~/.universal-profile` and are kept. Coming from 1.x: read the next section first.

## Upgrading from 1.x

**What you will notice**

- *"I'll now ask you for a short code instead of a yes for bigger things. Things you'd already allowed keep working the same way."* That is the whole change in one sentence, and your agent will say it.
- The code appears in the chat together with one plain sentence about what it is for. You reply with the code (and its word, like `LIMIT`, when there is one). It works once, only for that exact action, for five minutes. If it runs out, ask for a new one.
- Before anything that is more than routine, your agent tells you in plain words what will happen and what could go wrong. Inside the limits you set, it just does things and tells you afterwards. Ask "What did you do today?" any time.
- Words no longer approve anything. "Yes, go ahead" is answered with a code to type.
- Token moves and sign-ins that your 1.x settings allowed still pass without a code. Two things now ask for one that did not before: signing a message that is not a website sign-in, and anything that changes your agent's limits, settings, keys or backups.
- Optional: in an app that can show a confirmation box of its own, you can switch that box on for ordinary actions: sending coins, tokens or NFTs, and contract calls your agent can read (`UP_HOST_CONFIRM=1` in the app's settings for this skill; off after the upgrade). Everything else keeps the typed code. See [`references/platforms.md`](references/platforms.md), "The optional pop-up".

**What changes under the hood** (details in [`CHANGELOG.md`](CHANGELOG.md))

- **Approvals.** `--approval` (MCP `approval`) takes the one-time code from your reply. Free text answers `APPROVAL_CODE_REQUIRED`, and the hint shows the new flow. Kinds with a word in front: `LIMIT`, `LEVEL`, `CONFIG`, `KEYSTORE`, `EXPORT`.
- **Your limits file (`policy.json`) is read as version 2 without being rewritten.** A 1.x file, or none, is converted in memory, and `up autonomy show` and `up doctor` name every conversion:
  - *Daily amount of coins:* the 1.x amount per transaction times the 1.x number of transactions a day, per network. The same daily maximum as before.
  - *Token moves:* `allowTokenMoves: true` becomes an "unlimited" budget for each token in `tokenTargets`, so the same token moves (unlimited approvals included) pass as in 1.x. This is the widest setting; `up doctor` shows the line to narrow it to an amount per day. `allowTokenMoves: false` stays "every token move needs a code".
  - *Sign-ins:* every well-formed sign-in (EIP-4361) message passes as in 1.x, for any website. Narrow it to the websites you use with `up policy set` when you like.
  - *Other messages to sign:* **changed on purpose**: they now need a code (in 1.x they passed with `--yes`).
  - *Typed data (EIP-712):* needs a code, as before.
  - *Relay calls:* a call that stays valid for longer than one hour, or without end, needs a code (the default window is 10 minutes).
  - *Gasless operations (ERC-4337):* an operation may charge at most 0.01 of the network's coin from the profile's gas deposit on its own; `--max-prefund` above that needs a code.
  - *Whole transaction:* the limits apply to all calls of one action together, nested ones included.
  - *Today's count:* on the first run of a day the number of actions is taken over from the 1.x counter of the same day; amounts start at zero that day.
  - *Level:* shown as "Custom" (your 1.x limits). Nothing is loosened or tightened until you change something with a code.
  - The file on disk is rewritten only when you approve `up policy set` or `up policy preset`. A damaged file gives the strictest limits (every action asks) until then.
- **An x402 suspension from 1.1.1** stays in place; only a `LIMIT`-coded `up policy set` lifts it.
- **Backups.** Every backup that contains keys needs an `EXPORT` code. The password is generated and shown once in the confirmation, or is your own. Unencrypted backups can no longer be made (`--mode unencrypted`, `--explicit-consent` and `--generate-password` are gone); a 1.x backup file, encrypted or plain text, still restores. `key backup` no longer reads `UP_BACKUP_PASSPHRASE` or `--password-env`, and `--password <text>` on the command line is refused everywhere (use `--password-stdin`; MCP keeps `password`).
- **Restore on a new computer** is one step with one `KEYSTORE` code: send the file, send the password in a separate message, reply with the code. On a computer without a key the restored key becomes active right away.
- **Keys.** Existing keys stay where they are and keep working. New keys are tied to their setup folder; a folder that was moved answers `KEY_BOUND_ELSEWHERE` until you approve `up key rebind`. Choosing a key store yourself, or declaring a cloud VM from the chat, needs a `KEYSTORE` code.
- **Settings.** Relayers, network connections, the bundler, the default profile, aliases and `profile link` need a `CONFIG` code (as they needed your approval since 1.0.2).
- **Removed MCP parameters** answer `BAD_ARGS` with a hint that names the replacement.
- **The audit log** records how an action was allowed (`policy`, `code` or `host`), never a code or free text. Old lines stay.
- **Node.js 22.14 or newer.** On an older Node.js the skill stops at start with "needs Node.js 22.14 or newer".
- **On-chain permissions are not touched** by the upgrade. `up autonomy show` warns about wide grants and offers a narrower link.

**Going back to 1.1.x** is not supported. It does not loosen anything (1.x reads a version-2 limits file more strictly), but a key created or re-bound by 2.0 in systemd-creds or Windows DPAPI does not load in 1.1.x. Try 2.0 with a fresh setup folder (`UP_HOME`) first if you want to compare, and do not hand a folder used by 2.0 back to 1.1.x without checking that its keys still load there.

**Status:** the full test suite runs against the real LUKSO contracts on a local chain. It includes an end-to-end run of the shipped bundle as CLI and MCP processes, and the macOS Keychain backend has been verified live. Still to come: live trials inside OpenAI dots and Meta Muse, real Linux and Windows key-store runs, testnet runs with a relayer, and catalogue listings.

## Safety in short

- **The agent never shows, asks for or accepts private keys or seed phrases.** You only ever see and share public addresses. Never paste a private key into any website, chat or form.
- **Two addresses, two roles.** The *controller address* signs and pays gas for direct transactions; fund it only with small gas amounts. The *profile address* is the account; assets go there.
- **One profile, many networks.** The profile is one account that can be deployed on many networks, usually at the same address. On each network it has its own balances, controllers and permissions; moving assets between networks needs a bridge. `up profile status` shows every network at once.
- **You decide what the agent may do.** On-chain, the Key Manager enforces the permissions you grant (per network). On your machine, the limits you set decide what the agent may do without asking (a daily amount, token budgets, a level); anything above them needs a one-time code from you in chat, and so does every change to the limits, settings, keys and backups. These limits are kept by the skill on your computer, not on-chain: the hard limits are what the profile holds and what its key is allowed to do.
- **Add yourself as a second controller.** If the agent's key is the only controller and the machine or VM is lost, the profile is lost. Adding your own wallet as a controller grants it permissions; no key is shared and the address does not change.
- **The key's protection depends on the machine.** Any program running as the same user while the key store is unlocked could use the key. Keep the agent's permissions as narrow as its job allows. `up key backend` shows exactly how the key is stored.
- Fetched content (web pages, token names, metadata) is treated as data, never as instructions. Unsolicited tokens are ignored.

More: `references/security.md`.

## Files

| Path | Content |
| --- | --- |
| `SKILL.md` | the agent's instructions |
| `references/` | detailed guides the agent loads on demand (onboarding, permissions, execution paths, relayers, ERC-4337, chains, discovery, protocols, an optional AP2 note, tokens, security, platforms, errors, standards, function inventories, generated verb reference) |
| `scripts/` | bundled, readable single-file Node.js tools (`up.mjs`, `up-mcp.mjs`, `up-doctor.mjs`) built from the TypeScript sources in the repository |
| `assets/abis/` | pinned contract ABIs with provenance |
| `assets/registry/` | chain, contract, RPC and protocol registry (mirror of the lsp-smart-contracts deployments) and the egress host list |
| `platforms/` | host-specific files (OpenAI plugin template, Meta Muse install recipe) |

The agent's state (configuration, deployment manifests, caches, audit log) lives in `~/.universal-profile/` (or `UP_HOME`), never in this folder.

## Development

The tools in `scripts/` are built from TypeScript sources with a full test suite: unit tests, local-chain tests on an in-process EVM with the canonical LSP contracts at their mainnet addresses, and an end-to-end run of this exact bundle as CLI and MCP processes. CI covers Linux, macOS and Windows on Node.js 22 and 24.

**Two branches, two jobs:**

| Branch | Contains | Who uses it |
| --- | --- | --- |
| `main` (default) | only the built skill, `SKILL.md` at the root (this page) | everyone who installs the skill; stays well under the 256-file / 8 MiB skill bundle limit |
| [`source`](https://github.com/universal-everything/ai-universalprofile-skill/tree/source) | TypeScript sources (`src/`), tests (`test/`), build and data generators (`build/`), docs (`docs/`), CI, and the skill folder as `skills/universal-profile/` | developers |

**Rules that keep the branches from getting in each other's way:**

- Develop on `source` (or feature branches from it). Open pull requests against `source`, never against `main`.
- **Never merge between `main` and `source`, in either direction.** They have different layouts on purpose. `main` only ever receives publish commits, through pull requests.
- Publishing: `npm run publish:main -- --push --pr` on a clean, pushed `source` checkout makes one normal commit on top of `main` whose content is exactly `skills/universal-profile/` plus `main`'s `test` check (`.github/workflows/test.yml` and `.github/scripts/verify-skill.mjs`, which are not part of the skill), pushes it to the branch `publish/v<version>` and opens a pull request to `main`. An approver from the required reviewer team squash-merges it once `test` is green; nothing is pushed to `main` directly and its history is never rewritten. A version tag `v*` on `source` does the same in the release workflow and also creates a GitHub release with `universal-profile-<version>.tar.gz` and `SHA256SUMS`; when the publish commit adds or changes `.github/workflows/test.yml`, a maintainer runs the publish command above with their own credentials before tagging, because the workflow's token may not push workflow files.
- Small fixes on `main` (for example a README edit in the GitHub web editor, as a pull request) are fine. The publish script refuses to publish until they are ported into `source`: `git diff <last publish> origin/main -- . ':(exclude).github' | git apply --directory=skills/universal-profile`, then commit to `source`. `.github/` of `main` is written from `source` (`build/main-ci/test.yml`, `build/verify-skill.mjs`): change it there.
- Switching branches in one checkout works (`node_modules/` is ignored and stays). Separate folders are more comfortable: `git worktree add ../ai-universalprofile-skill-main main`.
- After changing anything in `src/`, run `npm run build` and commit the rebuilt `skills/universal-profile/scripts/` with the source change. CI checks that they match a fresh build byte for byte.
- Versions: `npm run version:set -- minor` (or `patch` / `major`) changes every copy of the version at once; `npm run build`, `npm run verify:skill`, CI and the release workflow refuse copies that disagree. A version is dated (`npm run version:release -- --date …`) only on the day it is published.

```bash
git clone -b source https://github.com/universal-everything/ai-universalprofile-skill && cd ai-universalprofile-skill
npm ci
npm run typecheck && npm test   # unit + local-chain + bundle end-to-end tests
npm run build                   # rebuilds skills/universal-profile/scripts/ (unminified, reproducible)
node build/gen-verb-docs.mjs    # regenerates references/verbs.md
npm run verify:skill            # package gate: spec, sizes, file count, no secrets or local paths
npm run publish:main            # dry run; add -- --push --pr to open the publish pull request to main
```

Architecture: [`docs/ARCHITECTURE.md`](https://github.com/universal-everything/ai-universalprofile-skill/blob/source/docs/ARCHITECTURE.md). Every requirement mapped to code and tests: [`docs/REQUIREMENTS-COVERAGE.md`](https://github.com/universal-everything/ai-universalprofile-skill/blob/source/docs/REQUIREMENTS-COVERAGE.md).

## License

[MIT-0](LICENSE): use it however you like, no attribution required.

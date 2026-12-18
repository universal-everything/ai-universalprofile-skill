# Architecture

The repository has two branches: `main` is exactly the shipped skill (`SKILL.md` at the root, what every installer fetches), and `source` (this branch) contains:

1. **The shipped Agent Skill** in [`skills/universal-profile/`](../skills/universal-profile) — `SKILL.md`, `references/`, `assets/` (ABIs, registry, bytecode) and the pre-built, unminified tools in `scripts/`. This folder is what users and catalogues install; `build/publish-main.mjs` publishes it as the tree of `main` (one commit per publish, no history rewrite), together with `main`'s `test` check (`.github/workflows/test.yml` from `build/main-ci/test.yml` and `.github/scripts/verify-skill.mjs`, not part of the skill), through a pull request to `main`. It needs only Node.js ≥ 22; it has no `node_modules`.
2. **The source** in `src/` (TypeScript), the generators in `build/`, and the tests in `test/`. `npm ci && npm run build` reproduces `skills/universal-profile/scripts/` byte-for-byte (checked in CI). The source fingerprint stamped into the bundles and `scripts/BUILD.json` (`build/fingerprint.mjs`) covers exactly the files the build reads: the modules esbuild bundled, the build scripts and the package manifests. Local files that nothing imports (`.DS_Store`, tool databases) cannot change it.

## Runtime layout (shipped)

```
scripts/up.mjs          CLI           node scripts/up.mjs <verb> [args] [--options]
scripts/up-mcp.mjs      MCP (stdio)   every verb is a tool named up_<verb_words>
scripts/up-doctor.mjs   doctor        environment + signer + RPC checks
scripts/lib/app.mjs     application code (all modules below)
scripts/lib/backup.mjs  the code behind the backup verbs (src/backup/run.ts; also the local state `profile identity` reads), loaded on demand
scripts/lib/authorize.mjs  the code behind the authorization-link verbs (src/lsp/authorize-run.ts and authorize-link.ts), loaded on demand
scripts/lib/tokens.mjs  token transfer planning and holdings discovery (src/tokens/run.ts: plan.ts, holdings.ts), loaded on demand by the token verbs
scripts/lib/x402.mjs    exact USDC HTTP payments, loaded on demand
scripts/lib/vendor-*.mjs viem, erc725.js, qrcode — separate files so each stays < 1 MiB
```

The on-demand chunks bundle only the modules app.mjs does not contain and read every other module from app.mjs, so each module exists once (`build/build.mjs` step 2 refuses a module in two files and a static import of a chunk). A verb group moves into a chunk when its verbs file only declares the verbs and loads its run module with `import()`, and the run module is listed in `LAZY` in `build/build.mjs`.

## Source modules

| Module | Responsibility |
| --- | --- |
| `src/core/` | Shared contracts (`types.ts`), verb registry (one definition → CLI command + MCP tool), argv parsing, consent/delegation policy, state dir (`$UP_HOME`, 0700/0600, atomic writes), profile records (`profile-record.ts`: the shared per-profile file, linked per-chain addresses), cross-process locks (`lock.ts`: per state folder, owner token, heartbeat, breaker-guarded take-over and release), JSON/redaction, output envelope, errors with stable codes |
| `src/chain/` | Registry (bundled mirror of lsp-smart-contracts `deployments/` + local overlay), RPC manager (ranked endpoints, `eth_chainId` verification, freshness, failover, health cache), Chainlist discovery + remote registry refresh, transaction pipeline (simulate → estimate → fees → sign locally → send → receipt), revert decoding with all LSP/ERC725/EntryPoint errors |
| `src/signer/` | Signer backends: macOS login keychain via `/usr/bin/security`, Linux `systemd-creds`, Secret Service, Windows DPAPI (and WSL2 bridge), protected file (owner-approved inside agent VMs), remote signer interface; key selection per chain (`select.ts`: default key plus optional chain-specific keys); key lifecycle verbs (keys are permanent: additional keys can be added and switched to, no key is ever replaced or deleted) |
| `src/backup/` | Account backups in the Universal Profile mobile app's format (LSP-30 file version 2): `lsp30-crypto.ts` (PBKDF2-HMAC-SHA256 at the count the file states as `secrets.iterations`: 600,000 by default, 10,000 with `--legacy` or when the property is absent, never guessed; AES-256-GCM; tolerant reader), `lsp30-format.ts` (serializer in the app's key order plus `secrets.iterations`, tolerant validator that refuses a stated count outside 1 to 5,000,000), `lsp23-decode.ts` (deployment calldata → controllers, profile address re-derivation, verified manifest), `build.ts` (local state → file), `restore.ts` (the app's eligibility rules, key and record writes), `password.ts`, `store.ts` (`<UP_HOME>/backups` and its append-only index), `verbs.ts` (declares `backup export|list|inspect|verify|import`) and `run.ts` (their code, loaded on demand). Free text from a file and MCP identifiers go through `src/core/safe-text.ts` (key-shaped text is never repeated). Keys are recorded before they are stored and never overwritten; the backup password may pass through chat, keys never |
| `src/lsp/` | LSP constants, permissions/AllowedCalls/AllowedERC725YDataKeys, profile state, LSP23 precompute/deploy + manifests (V2 for new profiles, each profile's stored factory for later chains, the adoption check for code already at the address), LSP25 signatures and the profile's saved random relay channel (`relay-channel.ts`), controllers, ownership, ERC725Y data; LSP3 profile metadata (`lsp3.ts`: document, merge rules, VerifiableURI; `metadata.ts`: the LUKSO-mainnet default chain, image loading, LSP3Profile write check, current-metadata read; `profile-url.ts`: profile.link / universaleverything.io; verbs `profile metadata show|set`, `profile url` in `verbs-metadata.ts`); one profile across chains (`multichain.ts`: per-chain status, the per-chain preflight used by every write path, per-chain error hints; verbs `profile status` / `profile link`); the hand-over for a human's existing profile (`authorize-link.ts`: capabilities → least LSP6 grant and the link contract of https://authorize.universalprofile.cloud; `authorize-site.ts`: the website, its network and the capability names; `authorize-store.ts`: saved links; verbs `permissions authorize-link` / `permissions check-grant` declared in `verbs-authorize.ts`, their code in `authorize-run.ts`) |
| `src/ipfs/` | IPFS for profile metadata: upload providers behind one interface (`providers.ts`: Universal Profile IPFS API with an HS256 upload token from `jwt.ts`, Pinata, Kubo; credentials from env, then config; the marked hook for a default key), gateway reads, fetch-back verification and VerifiableURI target checks (`gateway.ts`) |
| `src/exec/` | Execution transports behind one interface (`transport.ts`): direct Key Manager, direct LSP0/LSP20, LSP25 relay (`relay.ts`: saved channel, attribution of relay outcomes by decoding the exact signed call); `executeAsProfile()` is the only way any module acts as the profile (it loads the agent's key for the request's chain and runs the chain preflight first) |
| `src/x402/` | CLI and MCP share `x402 pay` and `x402 status`. `http.ts` checks destinations and captures settlement headers. `protocol.ts` validates exact v2 offers and builds EIP-3009 data. `run.ts` handles consent, metering, signing and delivery. `status.ts` checks the local record and USDC logs. See the [payment guide](../skills/universal-profile/references/protocols.md#x402-http-payments). |
| `src/relayer/` | LSP15 client (execute + quota with top-level `chainId`, signed-message quota auth), LUKSO live-relayer profile |
| `src/erc4337/` | Opt-in ERC-4337: EntryPoint v0.6 deployment via Nick's factory, Extension4337 deploy/link, UserOperations, bundler client or self-bundling; registers the `userop` transport |
| `src/abi/` | Generic ABI codec, ABI discovery trust ladder for every chain (Blockscout / Sourcify / Etherscan V2 / Routescan → proxy → selector DBs), standard detection, generic `contract read/call`, protocol knowledge |
| `src/tokens/` | LSP7/LSP8/ERC-20/721/1155 balance, metadata, transfer, approvals/operators, asset discovery (LSP5, Envio, Blockscout, log scan) |
| `src/social/` | LSP26 follower system |
| `src/display/` | Blockies identicon PNG (port of the algorithm LUKSO uses), QR codes (plain address + EIP-681), funding/address cards, image header parsing for profile pictures (`image-info.ts`: PNG/JPEG/GIF/WebP size in pure JS, SVG refused) |
| `src/knowledge/` | `docs`, `standards list` |

## Data generation

| Script | Output | Source |
| --- | --- | --- |
| `build/gen-registry.mjs` | `assets/registry/**` | lsp-smart-contracts `deployments/` at a pinned commit (mirrored verbatim; `contracts.json` split losslessly), Chainlist RPC snapshot, `build/protocols.source.json` |
| `build/gen-abis.mjs --lsp-repo <checkout>` | `assets/abis/**`, `test/fixtures/bytecode/**` | compiled lsp-smart-contracts artifacts (ABI only shipped), viem reference ABIs |
| `build/gen-4337-bytecode.mjs` | `assets/bytecode/**` | EntryPoint v0.6 + Extension4337 creation code (deterministic deployment) |
| `build/gen-verb-docs.mjs` | `references/verbs.md` | the verb registry in the built bundle |
| `build/verify-skill.mjs` | — | release gate: spec, sizes, text-only, no local paths/secrets, manifest hashes, version consistency; with a folder argument standalone (Node.js built-ins only), shipped to `main` as `.github/scripts/verify-skill.mjs` for its `test` check (`build/main-ci/test.yml`) |
| `build/version.mjs` | version copies (`set` / `release`), checks (`check`) | `package.json` `version` (canonical) → lockfile root, SKILL.md metadata, plugin.json, CHANGELOG, README version blocks; `check` also BUILD.json and the bundles |

## Tests

- `test/unit/**` — pure logic, mocked network.
- `test/chain/**` — an in-process EVM (Hardhat/EDR, dev-only) exposed over a real HTTP JSON-RPC endpoint, with Nick's factory and the canonical LSP stack deployed at the real mainnet addresses using the upstream salts and creation bytecode. Every execution path, deployment, permission change and token flow runs against the real contracts. `test/chain/multichain.test.ts` adds a second, independent in-process chain (different chain id, same canonical stack) to test one profile across two chains. `test/chain/metadata.test.ts` runs profile metadata end to end against a local mock IPFS node (`test/support/mock-ipfs.ts`: Kubo API, Universal Profile API, Pinata and a gateway); the metadata default chain (LUKSO mainnet in the product) is pointed at the local chain through a test hook, and any request to a non-local host fails the suite.

## x402 verification

The CLI and MCP write lock serializes purchases within a state folder. Both USDC spending limits start at zero. Inside both limits, `--yes` uses the ordinary delegated policy and daily counter. Exceeding either limit or repeating a purchase with an unresolved result requires a matching quote and a fresh approval. Approval goes through the ordinary consent path (`requireConsent`): the human's words, relayed in chat, as `--approval`, so chat-only hosts work. `run.ts` sets `ConsentRequest.outside` above a limit, which refuses `--yes`; it never reads `--approval` itself and never raises the limits. Enabling a budget is `policy set`, which always needs the human (`ALWAYS_HUMAN_VERBS`). The host and state folder must be trusted. These checks do not impose an on-chain spending cap on a controller with `SIGN`.

Before signing, reserve the amount in `$UP_HOME/x402/<chain>-<YYYY-MM>.json` and record the nonce, transfer terms, resource key, expiry and starting block under `$UP_HOME/x402/<chain>/`. The latter directory holds a latest pointer, a per-profile resource index and one record per nonce. The resource key is an HMAC-SHA256 of the full URL under a random 32-byte key in `$UP_HOME/x402/resource-key.json` (created at the first reservation), never a plain hash, so neither a guessable URL nor a short redacted value can be brute-forced from the files; the audit log holds no URL and no hash of it. `displayUrl` (what the human sees and what error details repeat) hides credential-like names (key, token, secret, password, passphrase, auth, session, hmac, code, sid, ticket and similar) and random-looking tokens (32+ characters, 16+ hex digits, or 16+ characters mixing upper case, lower case and digits); a secret-looking path segment hides the whole path and query. Keep signatures, approvals, headers, URLs and paid bodies out of the journal. Save the settlement hash as headers arrive and the delivery outcome separately. An interrupted or uncertain purchase still counts. The paid body is returned inline as `untrustedBody`; with `--save` it goes to the private file `$UP_HOME/x402/<chain>/<nonce>.txt` (mode 0600) instead. Either way it is untrusted. See the [recovery procedure](../skills/universal-profile/references/protocols.md#delivery-and-recovery).

`x402 status` has no signing path. The evidence for a transfer is a successful receipt on the requested chain with the expected token, matching `AuthorizationUsed` and corresponding `Transfer`. If the seller's hash is absent or unusable, search by nonce in a bounded block window. A canceled or otherwise used nonce alone cannot establish settlement.

### Checks and evidence

Run `npm test -- test/unit/x402 test/chain/x402.test.ts test/chain/x402-fiattoken.test.ts`. The [transport](../test/unit/x402/http.test.ts), [protocol](../test/unit/x402/protocol.test.ts), [chat approval](../test/unit/x402/chat-approval.test.ts) and [profile](../test/chain/x402.test.ts) suites cover interrupted delivery, unsupported extensions, denial, recovery and replay handling. The [FiatToken tests](../test/chain/x402-fiattoken.test.ts) use Circle's v2.2 runtime and linked SignatureChecker with a deployed profile and Key Manager. Both overloads settle locally.

On 2026-12-18, the source client based on PR #6 plus the recovery changes completed one Base Sepolia purchase for 0.000001 test USDC. A loopback HTTPS test merchant called the public x402 test facilitator once each for verification and settlement. The deployed profile had a SIGN-only controller. Receipt events and balance deltas matched exactly. The built CLI confirmed the same payment after the signer exited. This was a testnet run with an injected merchant transport. It did not exercise a public merchant, hosted agent, mainnet, or release deployment.

### LUKSO boundary

A LUKSO service can sell a read-only resource using this Base Sepolia flow while keeping the payment chain explicit. Native settlement needs a compatible asset and facilitator on the requested network. The current USDC adapter rejects chain IDs 42 and 4201 before contacting a seller. A future [LSP7](https://docs.lukso.tech/standards/tokens/LSP7-Digital-Asset/) adapter would need negotiated support and its own settlement evidence. [LSP25](https://docs.lukso.tech/standards/accounts/lsp25-execute-relay-call/) can relay a constrained call. It does not by itself provide EIP-3009. Verify both LSP6 call permissions and the LSP7 transfer on LUKSO testnet before enabling such a route.

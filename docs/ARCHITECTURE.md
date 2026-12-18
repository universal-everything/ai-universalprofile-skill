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
| `src/x402/` | `x402 pay` and `up_x402_pay` share a verb. `http.ts` restricts HTTPS destinations, `protocol.ts` validates v2 offers and builds EIP-3009 data, `run.ts` checks the profile, approval, counter, ERC-1271 signature and USDC logs. See [payment guide](../skills/universal-profile/references/protocols.md#x402-http-payments). |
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

The CLI and MCP write lock serializes the authorization counter in `$UP_HOME/x402/<chain>-<YYYY-MM>.json`. A changed counter invalidates outstanding quotes. Inside `x402MaxPerPaymentUSDC` and the remaining `x402MonthlyUSDC` a payment passes `requireConsent` with `--yes` (policy path, counted in `maxTxPerDay`); above them `run.ts` sets `ConsentRequest.outside`, so `--yes` is refused and only an approval passes, for that payment only. `run.ts` never reads `--approval` itself. Policy changes require human approval. A corrupt file stops the command. An uncertain payment remains counted. This applies only to the dedicated verb.

The source change based on `2bedf9a` includes the generated client. Run `npm test -- test/unit/x402 test/chain/x402.test.ts` for [protocol cases](../test/unit/x402/protocol.test.ts) and [local contract checks](../test/chain/x402.test.ts). These run with a real UP and Key Manager and simulated HTTPS. `test/chain/x402-fiattoken.test.ts` runs Circle's real FiatToken v2.2 runtime and its linked `SignatureChecker` library (read with `eth_getCode` from Base mainnet into `test/fixtures/fiattoken/`, hashes asserted) behind an EIP-1167 proxy at the canonical Base USDC address, initialised with the token's own initializers. It settles a profile-signed authorization through both `transferWithAuthorization` overloads and checks the real receipt with `confirmed()`. A live payment through a hosted facilitator has not been made.

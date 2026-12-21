# Platforms: installing and running the skill on each host

The skill is one directory (`universal-profile/`: `SKILL.md`, `scripts/`, `references/`, `assets/`) that runs anywhere **Node.js 22.14 or newer** runs. There is no `npm install`, no native module, no admin step and nothing runs at install time. Repository: https://github.com/universal-everything/ai-universalprofile-skill (branch `main` is exactly this skill, `SKILL.md` at the root; the TypeScript sources, tests and build live on branch `source`). Releases ship `universal-profile-<version>.tar.gz` with a `SHA256SUMS` file. **Install only from branch `main` or from a release** (https://github.com/universal-everything/ai-universalprofile-skill/releases): other branches hold work in progress, also for versions that are not released yet.

Status words below: **documented** = the host's own documentation describes this route; **candidate** = should work, not yet proven by an end-to-end test on a fresh installation; **not available** = missing in this version. No host has a recorded end-to-end pass for this version yet; do not tell a human that a host "is supported and tested".

Ask the human before installing software (the skill itself or Node). Never use `sudo`.

## Node.js

`node scripts/up-doctor.mjs` checks the version and prints the remedy. If `node` is missing or older than 22.14, also 22.0 to 22.13 (2.0.0 stops at start with "needs Node.js 22.14 or newer"), ask the human, then install or upgrade it in user space:
- official binary archive from https://nodejs.org/en/download extracted under the home directory, with its `bin/` added to `PATH`;
- or a version manager: nvm (https://github.com/nvm-sh/nvm), fnm (https://github.com/Schniz/fnm) or Volta (https://volta.sh);
- on Windows, the official zip or `winget` in user scope where available.

OpenClaw gateways already run on a newer Node, so nothing is needed there.

## OpenClaw (first-class)

- **Install (documented OpenClaw routes; the `main` branch of the repository is exactly this skill, with `SKILL.md` at its root):**
  - `openclaw skills install git:universal-everything/ai-universalprofile-skill` (default branch `main`; pin a release with `@v<version>`).
  - ClawHub, slug `universal-profile`: `openclaw skills install @<owner>/universal-profile` (owner as shown on the listing), once published.
  - Local copy: `git clone --depth 1 https://github.com/universal-everything/ai-universalprofile-skill universal-profile && openclaw skills install ./universal-profile`, or clone straight into the workspace `skills/` folder.
  - Add `--global` to make it available to all agents.
- **Gating:** the frontmatter declares `metadata.openclaw.requires.bins: [node]` and the supported OS list. `openclaw skills check` shows missing requirements.
- **Running:** the agent runs `node {baseDir}/scripts/up.mjs …` through its exec tool. If an operator configured exec approvals (`ask`, `allowlist`, `deny`), a sandbox or an install policy, report that exact gate to the human instead of working around it.
- **MCP (optional):** `openclaw mcp add universal-profile --command node --arg <absolute skill path>/scripts/up-mcp.mjs`, then `openclaw mcp doctor universal-profile --probe`. Not required: the CLI through exec offers the same verbs.
- **Key storage:** on macOS the OpenClaw gateway runs in the logged-in user's session, so the login keychain backend works after the user has logged in once since boot. On Linux, `systemd-creds` (systemd 256+) works headless; older systems fall back to the labelled key file. On Windows, DPAPI. OpenClaw's own secret store is not used for the controller key (it cannot hand a value to a local script).
- **Images:** attach the PNG files from `media` with OpenClaw's media sending; always also send the text form.

## OpenAI dots

Status: **candidate**. Dots have a cloud computer that can run software; third-party skill installation inside it is not documented, and whether its files persist between sessions is not proven.

- **Primary route (in-VM):** in the dot's cloud computer, `git clone --depth 1 https://github.com/universal-everything/ai-universalprofile-skill universal-profile` (or fetch a release tarball), check `node --version`, run with `UP_AGENT_HOST=dots` so the key is kept in a protected file inside the VM (`vm-protected-file`; approved for this host). Then `up doctor`, `up init`, onboarding as usual.
- If the VM loses its files, the key is gone: recommend the human's wallet as second controller right after setup (`references/onboarding.md`).
- **Connected computer:** a dot can use "local skills" on a computer connected through the ChatGPT desktop app; install the skill there like on any machine. Whether a dot may execute the bundled scripts this way is not verified.
- **Home bridge (optional, advanced):** `platforms/openai/plugin.json` and `platforms/openai/mcp.json` are an [Agent Plugins](https://agent-plugins.org) template for a private plugin that points a dot at an MCP server the user runs at home, so the key never leaves their machine. To assemble it: a folder with those two files plus this skill copied to `skills/universal-profile/`, and the placeholder URL in `mcp.json` replaced by the user's own HTTPS endpoint. That endpoint needs an HTTP MCP transport (Streamable HTTP with OAuth, or the ChatGPT Secure MCP Tunnel to a local server); this version ships the **stdio** MCP server only, so the bridge is **not available** yet. The project hosts no MCP service.
- Images: delivery in dots is unverified; always include the text form.

## Meta Muse

Status: **candidate**. Muse runs agents in a Linux VM with a terminal and file system; outbound network access is approved by Sentinel; third-party skill installation is not documented.

- Install recipe (fetch release, verify sha256, extract to `~/skills/universal-profile`, Node check, egress approvals): `platforms/meta/README.md` in the skill directory.
- Run with `UP_AGENT_HOST=muse` (protected key file inside the VM, approved for this host).
- Egress: request approval for the hosts in `assets/registry/egress.json`, by category, only for what is needed (RPCs and explorers of the chains in use; relayer; GitHub for updates).
- Images: Muse Artifacts can show the QR and identicon PNGs; always include the text form.
- Optional home bridge through a Meta-reviewed MCP connector: not available in this version.

## Other Agent Skills hosts (Claude Code, Codex, Cursor, Gemini CLI, Goose, GitHub Copilot, …)

Status: **candidate** for all.

- `npx skills add universal-everything/ai-universalprofile-skill` (the skills CLI finds `SKILL.md` at the repository root and links the skill into the chosen agent's skills directory; `-a <agent>` selects the host).
- Or clone the repository (it is the skill directory) into the host's skills directory as `universal-profile` (for example `~/.claude/skills/universal-profile` for Claude Code, or `~/.agents/skills/universal-profile` for hosts that read that shared location). Check the host's documentation for its directory.
- Scripts run through the host's shell tool from the skill directory. The same OS key-store backends apply.

## MCP (any MCP client)

`node scripts/up-mcp.mjs` is a stdio MCP server (JSON-RPC, protocol versions 2024-11-05 to 2025-11-25). Each verb is a tool named `up_` + the verb words joined by `_`; tool arguments are the CLI flag names; reference documents are resources (`up://SKILL.md`, `up://references/<name>.md`). Results carry the same JSON as the CLI in `structuredContent`, and images as image content.

Client configuration (use the absolute path of the installed skill):

```json
{
  "mcpServers": {
    "universal-profile": {
      "command": "node",
      "args": ["/absolute/path/to/universal-profile/scripts/up-mcp.mjs"],
      "env": { "UP_HOME": "/absolute/path/to/state-dir" }
    }
  }
}
```

`UP_HOME` is optional (default `~/.universal-profile`); add `"UP_AGENT_HOST": "vm"` when the server runs inside a cloud agent VM. Command-line helpers exist in several hosts, for example `claude mcp add universal-profile -- node /absolute/path/to/universal-profile/scripts/up-mcp.mjs` in Claude Code.

A client's "always allow" setting for a tool is not the human's approval for a transaction; the rules in `SKILL.md` still apply: above the limits the skill answers with a one-time code, whatever the client allowed.

## The optional pop-up (the app's own confirmation box)

Some apps can show the human a box of their own when a tool asks a question (MCP "elicitation"). The skill can use it for one thing: **an ordinary action above the limits**: sending coins, sending tokens or NFTs, or a contract call the skill can read that carries no warning. Instead of a code in the chat, the app shows a box with the action in plain words and one tick box, "Allow once".

**Off by default. Only the human can switch it on,** in the app's own configuration of this server, with one environment variable:

```json
{
  "mcpServers": {
    "universal-profile": {
      "command": "node",
      "args": ["/absolute/path/to/universal-profile/scripts/up-mcp.mjs"],
      "env": { "UP_HOST_CONFIRM": "1", "UP_AGENT_NAME": "Nova" }
    }
  }
}
```

- The server reads `UP_HOST_CONFIRM` once, when it starts (restart the app or the server after changing it). No command, no tool argument and no settings file of the skill can switch it on, so the agent cannot. Only the exact value `1` counts.
- `UP_AGENT_NAME` is optional: the name the box shows ("Nova wants to send 5 LYX from its profile to 0x12…78 on LUKSO"). Without it the box says "Your AI".
- In Claude Code: `claude mcp add --env UP_HOST_CONFIRM=1 --transport stdio universal-profile -- node /absolute/path/to/universal-profile/scripts/up-mcp.mjs` (or the `env` object in `.mcp.json`). In Codex: `[mcp_servers.universal-profile.env]` with `UP_HOST_CONFIRM = "1"` in `~/.codex/config.toml`. In VS Code: the `env` object of the server in `.vscode/mcp.json`. Other apps: the `env` object of their MCP server entry.

**What happens**

| The human | Result |
| --- | --- |
| ticks "Allow once" and confirms | the action runs, once (`decision: host` in the audit log). No limit changes |
| declines | a "no": nothing is sent, no code is issued. The agent says "OK, I won't do that." and does not ask again |
| closes the box, confirms without the tick, or does not answer within 2 minutes; or the app fails to show it | the normal chat code. Its sentence starts: "No answer in the pop-up, so here's a code instead." |

- **What the box shows:** who asks and what for, then the same plain sentence the chat code would carry (what, how much, to whom, on which network, why it is asked, the main danger). Never a code, and it never asks for a password or a key.
- **What the box takes: ordinary actions only.** It is a fixed list, and anything that is not on it keeps the typed code:
  - sending coins;
  - sending tokens or NFTs;
  - a contract call the skill can read or name, when its explanation carries no warning (a follow, the profile's texts and pictures, a named function of a contract).
- **What never uses the box,** whatever it looks like:
  - any change to who controls the profile or what a controller may do: adding, changing or removing a controller, permissions, allowed lists, ownership, extensions, the receiver delegate, switching gasless operations on or off;
  - any change to the limits, also one that only lowers them (`up policy set`), the level (`LEVEL`), settings such as relayers, connections and the default profile (`CONFIG`), keys (`KEYSTORE`) and backups (`EXPORT`);
  - every signature, and every payment made by a signature (x402);
  - giving anyone a right over the profile's assets (an allowance or an operator, limited or not);
  - anything that only you may allow whatever the limits say (paying a call from the gas address, renouncing ownership);
  - anything the skill cannot fully explain, or explains with a warning: a function it cannot read, a preview that failed, a danger, and any action for which it has no explanation at all.

  They always need the typed code, and their sentence then starts: "This one always needs a typed code, even with pop-ups on." A preview (`--dry-run`) never opens the box either. `up autonomy show` says the same in one sentence: *"Pop-ups are on: for an ordinary action above my limits (sending coins, tokens or NFTs, or a contract call I can read that carries no warning), this app asks you in its own box instead of with a code. Everything else always needs a typed code: changes to who controls the profile or what its controllers may do, changes to my limits, settings, keys and backups, signatures, and anything I can't fully explain."*
- **Inside the limits nothing is asked,** with or without pop-ups. The limits decide first; the box only replaces the code.
- **While a box is open,** other changes of the same setup wait behind it (they run one at a time); reading (balances, status) goes on. After 2 minutes without an answer the skill stops waiting. If the app itself stops waiting for the tool earlier (many do after about a minute) and cancels the call, the skill withdraws the box and nothing runs; ask again and you get the box or a code. A call the app cancelled before its box opened never opens one, so nothing waits for an answer nobody will give.
- `up autonomy show` and `up doctor` say whether pop-ups are on: on, off, switched on but this app cannot show them, or not used here (the command line has none).

**Honest note: the box is a convenience, not a stronger wall than the code.** The skill cannot see who answers a box. Some apps let a script or setting answer it without the human, pass it to the AI, or run without any window. In such an app, switching pop-ups on lets the AI approve ordinary actions above the limits by itself. So:

- Switch it on only in an app that shows the box to **you**, and where you have set up nothing that answers it for you.
- Leave it off in headless or scripted runs.
- What the box can never do: change limits, settings or keys, make a backup, or allow one of the dangerous actions listed above. And what truly bounds the AI stays the same as without it: what the profile holds and what its key is allowed to do on the network.

**Which apps can show it** (checked against each app's own documentation on 2026-12-20; none was tested end to end with this version, so treat every row as "documented, not proven"):

| App | Box | Note |
| --- | --- | --- |
| Claude Code | documented | shown in the terminal. Its `Elicitation` hooks can answer a box without the human and then no box appears: do not combine such a hook with pop-ups. Headless runs (`-p`): behaviour not verified, leave pop-ups off |
| Claude Desktop, claude.ai | documented as available on paid plans | the desktop app's own box was not verified separately |
| VS Code (GitHub Copilot) | documented | the editor renders the box; it cancels the question in its autonomous mode, which ends in the chat code |
| Cursor | documented since 1.5 | user reports of the box not appearing on some systems; the code is the fallback |
| Goose | documented | desktop form or terminal prompt; it gives up after 5 minutes (the skill after 2) |
| OpenClaw | documented | shown in its control UI or as channel buttons |
| Codex CLI | documented as a setting | boxes are rejected automatically unless its approval settings let them through; a mode that approves everything would also approve this box: leave pop-ups off there |
| Windsurf, Cline, Gemini CLI, Zed, Continue, LM Studio, ChatGPT, Antigravity | not verified | where an app has no box, nothing changes: the chat code |

The box uses the request `elicitation/create` of the MCP revisions 2025-06-18 and 2025-11-25 (form mode, one yes/no field). An app that offers only a newer way of asking gets no box and the chat code.

## Remembering the profile across chats

`up profile identity` finds the saved profile(s) again in any chat that uses **the same state folder** (`UP_HOME`, default `~/.universal-profile`): same user, same machine or the same mounted persistent storage. It reads only public files; it never creates a key or profile, never touches the key store and makes no network call.

- **Works:** several chats of one user on one machine (Claude Code, Codex, OpenClaw and other hosts that run the skill on the user's computer), and any host whose agent VM keeps the state folder between chats.
- **Does not work by itself:** a chat in a different, fresh or reset environment (an isolated cloud VM such as OpenAI dots or Meta Muse without storage that persists between chats, a new machine, another user's account). It cannot see another environment's files, and the verb then reports that nothing is saved here. Whether a given dots/Muse chat keeps its files has not been tested; do not promise it. Ways back: persistent storage the platform mounts at the state folder, restoring an encrypted backup (`up backup import`), or the human authorising the new agent address on their existing profile. A public profile address alone is not access and recovers no key.
- Never keep the key or the state in chat memory, a note or a hosted sync; the skill creates none. Several people sharing one agent need one state folder each.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `UP_HOME` | state directory (default `~/.universal-profile`) |
| `UP_AGENT_HOST` | `dots`, `muse` or `vm`: declares a cloud agent VM so the in-VM protected key file may be used |
| `UP_AGENT_NAME` | the agent's own public display name (never a secret): the default backup file name starts with it when `--bot-name` is not given, and the pop-up names it. Not set by default; the skill never guesses a name |
| `UP_ASSETS_DIR` | override the bundled `assets/` location (development only) |
| `UP_RPC_TIMEOUT_MS` | RPC timeout in milliseconds (default 15000) |
| `UP_HOST_CONFIRM` | `1` switches on the app's own confirmation box for ordinary actions above the limits: sends of coins, tokens or NFTs and contract calls the skill can read ("The optional pop-up" above). Set only by the human in the app's MCP server configuration; read once at server start, never by a verb, `config.json` or a tool argument. Changes of control, limits, levels, settings, key stores, backups, signatures and anything the skill cannot fully explain always need the typed code. Switch it on only in an app that shows the box to the human: it is a convenience, not a stronger wall than the code |
| `UP_SIMULATE` | `off`: the skill sends no preview request (`eth_simulateV1`) before an action; previews, refusals and results then say that nothing was previewed. Default: on. The decision is never affected, only the explanation (`references/security.md`, "Previews") |
| `UP_SIMULATE_TIMEOUT_MS` | how long a preview request may take, in milliseconds (default 8000) |

Never put key material in environment variables.

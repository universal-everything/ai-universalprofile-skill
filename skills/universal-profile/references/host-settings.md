# Host settings that keep the agent's other tools away from the key (host guard pack)

The skill keeps the key inside its own process and refuses to print, read or upload key and backup files through its own verbs. It cannot stop **other tools of the same agent** (a shell, a file reader, a code runner) from reaching the key store as the same operating-system user. Where the host can deny those tools the skill's folders, do it. This page lists what to set per host.

**Read this first.**

- **Local limits hold on MCP-only hosts; on shell hosts only the on-chain limits hold.** These settings narrow what a shell agent can reach. They are not a wall: a hijacked agent with a shell may change its own host settings, and a program it starts some other way is not bound by them. The wall is on chain: the permissions the agent's key has and the money in its profile (`references/permissions.md`).
- **Install MCP-first.** On a host that offers both, run the skill as an MCP server (`node scripts/up-mcp.mjs`) and give the agent no general shell. Then the agent reaches the key only through the skill's verbs, and the local limits and approval codes hold.
- **`up doctor` reports what it can see** in its `host-guard` check (today: a Claude Code settings file with a deny rule naming the state folder), and otherwise says "not checked". It never says "safe".
- **Status of the setting names below: unverified.** Each host's exact setting names and syntax were **not** checked against that host's current documentation for 2.0.0 (the Mythos key-storage report marks them unverified as well). Check them in the host's own documentation before relying on them; where this page names no setting, none is claimed.

The folders to protect (defaults; `UP_HOME` moves all of them):

| Folder | Holds |
| --- | --- |
| `~/.universal-profile/keys/` | the agent's key (encrypted blob or, for `protected-file` / `vm-protected-file`, a plain key file) |
| `~/.universal-profile/backups/` | backup files and their index |
| `~/.universal-profile/` | the rest of the state (`policy.json`, `config.json`, `audit.log`, approvals): a shell agent that can edit these can change its local limits |

## The skill's own switches (verified: they are the skill's)

| Variable | Set by | Effect |
| --- | --- | --- |
| `UP_AGENT_HOST=dots\|muse\|vm` | the human, in the host's MCP or server configuration | declares a cloud agent VM: `auto` then picks `vm-protected-file` without a code. Declared by the agent itself (`up start --host`), the same choice needs the human's `KEYSTORE` code |
| `UP_HOME` | the human | the state folder. New keys in the macOS keychain, systemd-creds, the desktop keyring and DPAPI are bound to its real path (`KEY_BOUND_ELSEWHERE` from any other folder; `up key rebind` with a `KEYSTORE` code after a real move) |
| `UP_HOST_CONFIRM=1` | the human, in the host's MCP server configuration | the optional pop-up: the app's own confirmation box for ordinary actions above the limits: sends of coins, tokens or NFTs and contract calls the skill can read (`references/platforms.md`, "The optional pop-up"); never for `LIMIT`, `LEVEL`, `CONFIG`, `KEYSTORE` or `EXPORT`, a change of control, a signature or anything the skill cannot fully explain. Read once when the server starts; nothing the agent can pass or write sets it. Do not switch it on where something can answer the box without you (a hook, an approve-everything mode, a headless run): there it would let the agent approve such actions itself |
| `UP_SIMULATE=off`, `UP_SIMULATE_TIMEOUT_MS` | the operator | no preview request before an action, or its time limit (default 8000 ms). Changes only what is explained, never what is allowed (`references/security.md`, "Previews") |

## Per host

### Claude Code (shell host)

- **Prefer the MCP install** over letting the agent run `node scripts/up.mjs` in its shell.
- **Deny rules (unverified):** Claude Code has permission rules in its settings files (user, project and local settings) with an allow / deny list. A deny rule for reads of the state folder, for example `Read(~/.universal-profile/**)`, is the kind of rule `up doctor` looks for. The exact rule syntax, which tools a read rule covers (file tools versus shell commands), and the settings file locations are **unverified**: check the Claude Code documentation on settings and permissions.
- **Pop-ups:** Claude Code documents hooks that can answer a confirmation box without showing it (`Elicitation`, `ElicitationResult`). If you switch pop-ups on (`UP_HOST_CONFIRM=1`), set up no such hook for this server, and leave pop-ups off for headless runs.
- **Sandbox (unverified):** Claude Code documents a sandbox for shell commands. Whether and how it can exclude a folder from reads is **unverified**; no setting name is claimed here.

### Claude Desktop and other MCP-only hosts

- The agent reaches the skill only through MCP tools: the local limits, approval codes and the safe-channel rules hold. This is also where the optional pop-up fits best: an app that shows its box to you and has nothing that answers it for you. Do not add a general shell or file-system tool to the same agent if you want them to keep holding.
- No setting names are claimed for other MCP servers' file access (**unverified**); give the agent no file-system server that can read the home folder.

### OpenClaw

- **Container (unverified):** run the agent in its own container or as its own OS user, with the skill's state folder on a volume that only the skill's process mounts. OpenClaw's own setting names for this are **unverified**; none are claimed here.
- With shell access, only the on-chain limits hold.

### Cloud agent VMs (OpenAI dots, Meta Muse, other isolated VMs)

- The VM keeps other people out; it does not keep the key from the agent (the honest `vm-protected-file` sentence). No host setting can change that inside the VM: keep the profile's money and permissions small (Budget or Own account with small amounts).

### Linux servers, Docker

- Without systemd 256 the key is a plain file (`protected-file`). A separate OS user or a second container for a signer is possible later only if it stays small and optional; it is not part of 2.0.0. Until then, only the on-chain limits hold against a shell agent.

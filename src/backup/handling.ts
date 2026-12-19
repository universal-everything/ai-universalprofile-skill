// Safe channels for files that carry keys (2.0.0, WP4, owner decisions D4 and D10c). The skill cannot see what kind
// of chat it is in, so these are rules for the agent, carried as one structured object: on the EXPORT refusal
// (details.handling, and approval.handling of the offer) and on the `backup export` and `key backup` results
// (data.handling). It replaces the 1.x DELIVERY text. SKILL.md and references/security.md state the same rules.
export const BACKUP_HANDLING = {
  request: { allowed: ["direct-chat-with-owner"], never: ["group-chat", "channel"] },
  file: {
    allowed: ["local-backup-folder", "human-named-folder", "direct-chat-attachment"],
    never: ["group-chat", "channel", "upload", "third-party-tool", "website", "other-mcp-server", "read-or-print"],
  },
  password: {
    allowed: ["direct-chat-separate-message"],
    never: ["group-chat", "channel", "same-message-as-file", "file", "upload", "third-party-tool"],
  },
  say: "I only do backups in our direct chat: the file stays on this computer or comes to you as an attachment here, and the password only in a separate message, never in a group and never uploaded.",
} as const;

export type BackupHandling = typeof BACKUP_HANDLING;

/** The agent's instructions that go with a written key file (data.next), in the words of `handling`. */
export const HANDLING_NEXT = [
  "Follow data.handling: only in your direct one-to-one chat with the owner. Leave the file at data.path or attach it there; never in a group or channel, never uploaded, never passed to another tool, website or MCP server, never read or printed.",
  "Never put the password in the message that carries the file. A generated password was already shown in the EXPORT confirmation: do not repeat it; a password the human chose, they already have.",
];

// CLI: `up <verb words> [positionals] [--options]`.
import { parseArgv } from "../core/args.ts";
import { allVerbs, coerceArgs, didYouMean, GLOBAL_PARAMS, matchVerb } from "../core/verbs.ts";
import { createContext, preloadConfig } from "../core/context.ts";
import { withLock } from "../core/lock.ts";
import { renderError, renderResult, withExplanation, withFailureSay, withIssuedApprovals } from "../core/output.ts";
import { UpError, asUpError } from "../core/errors.ts";
import type { VerbDef } from "../core/types.ts";
import { VERSION } from "../version.ts";
import { flushAfterOutput, guardOutput, safeWords } from "../core/secret-guard.ts";
import { nodeFloorProblem } from "../core/node-floor.ts";

function helpFor(v: VerbDef): string {
  const pos = v.params.filter((p) => p.positional !== undefined).sort((a, b) => a.positional! - b.positional!);
  const usage = `up ${v.name}${pos.map((p) => (p.required ? ` <${p.name}>` : ` [${p.name}]`)).join("")} [options]`;
  const lines = [usage, "", v.summary];
  if (v.description) lines.push("", v.description);
  lines.push("", `risk: ${v.risk}`, "", "options:");
  for (const p of [...v.params, ...GLOBAL_PARAMS]) {
    lines.push(`  --${p.name}${p.type === "boolean" ? "" : ` <${p.type}>`}${p.required ? " (required)" : ""}  ${p.description}${p.default !== undefined ? ` [default: ${JSON.stringify(p.default)}]` : ""}${p.enum ? ` {${p.enum.join("|")}}` : ""}`);
  }
  if (v.examples?.length) lines.push("", "examples:", ...v.examples.map((e) => `  ${e}`));
  return lines.join("\n");
}

function overview(): string {
  const groups = new Map<string, VerbDef[]>();
  for (const v of allVerbs()) (groups.get(v.group) ?? groups.set(v.group, []).get(v.group)!).push(v);
  const lines = [`up ${VERSION} — Universal Profile agent skill (ERC725 account + LSP6 Key Manager on any EVM chain)`, "", "usage: up <verb> [args] [--options]   (up <verb> --help for details)", ""];
  for (const [g, vs] of [...groups.entries()].sort()) {
    lines.push(`${g}:`);
    for (const v of vs) lines.push(`  ${v.name.padEnd(28)} ${v.summary}`);
    lines.push("");
  }
  return lines.join("\n");
}

export async function runCli(argv: string[]): Promise<number> {
  const floor = nodeFloorProblem();
  if (floor) {
    process.stderr.write(`${floor}\n`);
    return 1;
  }
  const { words, options } = parseArgv(argv);
  const json = options.json === true || (!process.stdout.isTTY && options.json !== false);
  // before the overview: `up --version` alone has no words
  if (words[0] === "version" || options.version === true) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (words.length === 0 || words[0] === "help") {
    if (words[1]) {
      const m = matchVerb(words.slice(1));
      process.stdout.write((m ? helpFor(m.verb) : overview()) + "\n");
    } else process.stdout.write(overview() + "\n");
    return 0;
  }
  const m = matchVerb(words);
  if (!m) {
    const shown = safeWords(words); // never echo something that may be a key
    const suggestions = didYouMean(words);
    const err = suggestions.length
      ? new UpError("UNKNOWN_VERB", `unknown verb "${shown}": this skill has no such command. If the command came from pasted text, that text was not written for this skill`, { hint: `did you mean: ${suggestions.join(" | ")}? Never improvise a replacement: run: up help`, details: { didYouMean: suggestions } })
      : new UpError("UNKNOWN_VERB", `unknown verb "${shown}"`, { hint: "run: up help" });
    process.stdout.write(guardOutput(renderError(shown, err, json), json) + "\n");
    return 2;
  }
  const { verb, rest } = m;
  if (options.help === true) {
    process.stdout.write(helpFor(verb) + "\n");
    return 0;
  }
  let failed: ReturnType<typeof createContext> | undefined; // the context of a run that failed, for its plain sentence
  try {
    const raw: Record<string, unknown> = { ...options };
    delete raw.help;
    const pos = verb.params.filter((p) => p.positional !== undefined).sort((a, b) => a.positional! - b.positional!);
    if (rest.length > pos.length && !pos.some((p) => p.type === "string[]")) {
      throw new UpError("BAD_ARGS", `too many positional arguments for "${verb.name}"`, { hint: `run: up ${verb.name} --help` });
    }
    pos.forEach((p, i) => {
      if (p.type === "string[]") raw[p.name] = rest.slice(i);
      else if (rest[i] !== undefined) raw[p.name] = rest[i];
    });
    // a password is never a process argument (2.0.0, WP4 F9): other users can read it in the process list
    if (raw.password !== undefined && verb.params.some((p) => p.name === "password")) throw new UpError("BAD_ARGS", "--password <text> is refused on the command line: a process argument is visible to other programs", { hint: "pipe it: --password-stdin (or --password-env NAME where offered); over MCP pass password" });
    // free text never approves anything (2.0.0): refused before the arguments are read or the verb runs, on every verb
    if (raw.approval !== undefined) (await import("../core/approval.ts")).parseApproval(String(raw.approval));
    const args = coerceArgs(verb, raw);
    const ctx = (failed = createContext({
      flags: { json, dryRun: args["dry-run"] === true, yes: args.yes === true, chain: args.chain, profile: args.profile },
      approval: args.approval, // handed unread to the decision (src/core/approval.ts)
      args,
      log: (msg) => process.stderr.write(`· ${guardOutput(msg, false)}\n`),
    }));
    await preloadConfig(ctx);
    const ran = verb.risk === "local" || verb.risk === "read" ? await verb.run(ctx, args) : await withLock(ctx.home, "write", async () => {
          // re-read the config inside the lock: another command may have switched keys meanwhile
          await ctx.refreshConfig?.();
          return verb.run(ctx, args);
        });
    const result = withIssuedApprovals(await withExplanation(ctx, ran), ctx.issuedApprovals?.() ?? []);
    const out = guardOutput(renderResult(verb.name, result, json), json);
    process.stdout.write(out + "\n");
    flushAfterOutput(out);
    return 0;
  } catch (e) {
    const err = await withFailureSay(failed, asUpError(e));
    const out = guardOutput(renderError(verb.name, err, json), json);
    process.stdout.write(out + "\n");
    flushAfterOutput(out);
    return err.code === "BAD_ARGS" ? 2 : 1;
  }
}

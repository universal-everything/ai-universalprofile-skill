// `main` is protected by an organisation ruleset: changes only through a pull request with a green `test` check, no
// direct push. build/publish-main.mjs therefore builds main's tree as skills/universal-profile/ plus the `test` check
// (.github/workflows/test.yml from build/main-ci/test.yml, .github/scripts/verify-skill.mjs from build/verify-skill.mjs)
// and pushes it to publish/v<version>, never to main. These tests run the real script on small git repositories, the
// real package gate on a skill folder (standalone, as main's `test` job runs it) and the run steps of
// build/main-ci/test.yml on that folder.
import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const MAIN_CI = readFileSync(join(ROOT, "build", "main-ci", "test.yml"), "utf8");
const TOOLS = process.platform !== "win32" && ["bash", "git", "grep"].every((cmd) => !spawnSync(cmd, ["--version"], { stdio: "ignore" }).error);

function put(root: string, file: string, text: string | Uint8Array) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}
const base = () => realpathSync(mkdtempSync(join(tmpdir(), "up-main-ci-")));
const cleanEnv = (home: string): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_") && !name.startsWith("GITHUB_"))),
  XDG_CONFIG_HOME: home,
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
});

/** A small skill folder that passes the package gate: SKILL.md, the three entry scripts and a matching BUILD.json. */
function writeSkill(dir: string, version = "9.8.7", { upVersion = version, brokenDoctor = false } = {}) {
  const banner = `// Universal Profile Agent Skill v${version} (test fixture)\n`;
  const scripts: Record<string, string> = {
    "scripts/up.mjs": `${banner}if (process.argv.includes("--version")) console.log(${JSON.stringify(upVersion)});\n`,
    "scripts/up-doctor.mjs": `${banner}${brokenDoctor ? 'throw new Error("broken bundle");\n' : 'process.exitCode = 0;\n'}`,
    "scripts/up-mcp.mjs": `${banner}import { createInterface } from "node:readline";\nconst rl = createInterface({ input: process.stdin });\nrl.on("line", () => console.log('{"jsonrpc":"2.0","id":1,"result":{"serverInfo":{"name":"universal-profile"}}}'));\n`,
  };
  put(dir, "SKILL.md", `---\nname: universal-profile\ndescription: test fixture\nlicense: MIT-0\nmetadata:\n  version: "${version}"\n  data-version: "2026.10"\n---\n\n# Universal Profile\n`);
  put(dir, "CHANGELOG.md", `# Changelog\n\n## [${version}] — Unreleased\n`);
  put(dir, "references/verbs.md", "# Verbs\n");
  for (const [file, text] of Object.entries(scripts)) put(dir, file, text);
  const files = Object.fromEntries(Object.entries(scripts).map(([file, text]) => [file, { sha256: createHash("sha256").update(text).digest("hex") }]));
  put(dir, "scripts/BUILD.json", `${JSON.stringify({ version, files }, null, 2)}\n`);
}

type Repo = { root: string; base: string; env: NodeJS.ProcessEnv; git: (...args: string[]) => string; origin: (...args: string[]) => string };

/** A clean `source` checkout pushed to its bare `origin`, with the real publish script and build/main-ci/test.yml. */
function repo(): Repo {
  const b = base();
  const root = join(b, "repo");
  const env = cleanEnv(b);
  writeSkill(join(root, "skills", "universal-profile"));
  put(root, ".gitignore", readFileSync(join(ROOT, ".gitignore")));
  put(root, "build/publish-main.mjs", readFileSync(join(ROOT, "build", "publish-main.mjs")));
  put(root, "build/verify-skill.mjs", "// stands in for the package gate\n");
  put(root, "build/main-ci/test.yml", MAIN_CI);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, env, encoding: "utf8" }).trim();
  const origin = (...args: string[]) => execFileSync("git", ["--git-dir", join(b, "origin.git"), ...args], { env, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "source");
  git("add", "-A");
  git("commit", "-q", "-m", "fixture");
  git("init", "-q", "--bare", join(b, "origin.git"));
  git("remote", "add", "origin", join(b, "origin.git"));
  git("push", "-q", "origin", "source");
  return { root, base: b, env, git, origin };
}
const publish = (r: Repo, ...args: string[]) => publishWith(r, {}, ...args);
/** Runs the publish script with extra environment variables (GITHUB_ACTIONS, the `gh` stub on PATH). */
function publishWith(r: Repo, extra: NodeJS.ProcessEnv, ...args: string[]) {
  const out = join(r.base, `github-output-${Math.random().toString(36).slice(2)}`);
  writeFileSync(out, "");
  const p = spawnSync(process.execPath, [join("build", "publish-main.mjs"), ...args], { cwd: r.root, env: { ...r.env, ...extra, GITHUB_OUTPUT: out }, encoding: "utf8" });
  return { ...p, output: readFileSync(out, "utf8") };
}
const commitAll = (r: Repo, message: string) => {
  r.git("add", "-A");
  r.git("commit", "-q", "-m", message);
  r.git("push", "-q", "origin", "source");
};
/** Merges the publish branch into main as a squash merge would: same tree and subject, a new commit. */
function squashMerge(r: Repo, branch = "publish/v9.8.7") {
  const head = r.origin("rev-parse", branch);
  const tree = r.origin("rev-parse", `${head}^{tree}`);
  const subject = r.origin("log", "-1", "--format=%s", head);
  const parent = r.origin("for-each-ref", "--format=%(objectname)", "refs/heads/main");
  const commit = execFileSync("git", ["--git-dir", join(r.base, "origin.git"), "commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", `${subject} (#1)`], { env: r.env, encoding: "utf8" }).trim();
  r.origin("update-ref", "refs/heads/main", commit);
}
/** A direct edit on main (a pull request merged in the GitHub UI): replaces `file` on main with `text`. */
function editMain(r: Repo, file: string, text: string) {
  const clone = join(r.base, `main-${Math.random().toString(36).slice(2)}`);
  execFileSync("git", ["clone", "-q", "-b", "main", join(r.base, "origin.git"), clone], { env: r.env });
  put(clone, file, text);
  execFileSync("git", ["commit", "-q", "-am", `edit ${file}`], { cwd: clone, env: r.env });
  execFileSync("git", ["push", "-q", "origin", "main"], { cwd: clone, env: r.env });
}

describe.skipIf(!TOOLS)("publish-main.mjs: main's tree is the skill plus its test check, published through publish/v<version>", () => {
  it("dry run: shows the tree of main (skill + .github/workflows/test.yml + .github/scripts/verify-skill.mjs) and pushes nothing", () => {
    const r = repo();
    const p = publish(r);
    expect(p.status, p.stderr).toBe(0);
    expect(p.stdout).toMatch(/skill: 7 files[\s\S]*main tree: 9 files, tree [0-9a-f]{12} = skills\/universal-profile\/ \+ \.github\/workflows\/test\.yml \+ \.github\/scripts\/verify-skill\.mjs/);
    expect(p.stdout).toMatch(/blob [0-9a-f]+\t\.github\/workflows\/test\.yml/);
    expect(p.stdout).toMatch(/blob [0-9a-f]+\t\.github\/scripts\/verify-skill\.mjs/);
    expect(p.stdout).toMatch(/dry run: re-run with --push to push it to branch publish\/v9\.8\.7/);
    expect(r.origin("for-each-ref", "--format=%(refname)")).toBe("refs/heads/source");
    expect(p.output).toBe("");
  });

  it("--push: one commit on top of main, pushed to publish/v9.8.7 only; main is never pushed; a re-run reuses it", () => {
    const r = repo();
    const p = publish(r, "--push");
    expect(p.status, p.stderr).toBe(0);
    expect(r.origin("for-each-ref", "--format=%(refname)").split("\n").sort()).toEqual(["refs/heads/publish/v9.8.7", "refs/heads/source"]);
    const head = r.origin("rev-parse", "publish/v9.8.7");
    expect(r.origin("ls-tree", "-r", "--name-only", head).split("\n").sort()).toEqual([
      ".github/scripts/verify-skill.mjs",
      ".github/workflows/test.yml",
      "CHANGELOG.md",
      "SKILL.md",
      "references/verbs.md",
      "scripts/BUILD.json",
      "scripts/up-doctor.mjs",
      "scripts/up-mcp.mjs",
      "scripts/up.mjs",
    ]);
    expect(r.origin("rev-parse", `${head}:.github/workflows/test.yml`)).toBe(r.git("rev-parse", "HEAD:build/main-ci/test.yml"));
    expect(r.origin("rev-parse", `${head}:.github/scripts/verify-skill.mjs`)).toBe(r.git("rev-parse", "HEAD:build/verify-skill.mjs"));
    expect(r.origin("log", "-1", "--format=%s", head)).toBe(`publish universal-profile v9.8.7 from source ${r.git("rev-parse", "--short=7", "HEAD")}`);
    expect(p.output).toBe(`branch=publish/v9.8.7\ncommit=${head}\ntree=${r.origin("rev-parse", `${head}^{tree}`)}\npr=\n`);

    const again = publish(r, "--push");
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toMatch(/publish\/v9\.8\.7 already holds this tree/);
    expect(r.origin("rev-parse", "publish/v9.8.7")).toBe(head);
  });

  it("main already holding the combined tree: nothing to publish, empty outputs (release.yml then skips the pull request)", () => {
    const r = repo();
    expect(publish(r, "--push").status).toBe(0);
    squashMerge(r);
    const p = publish(r, "--push");
    expect(p.status, p.stderr).toBe(0);
    expect(p.stdout).toMatch(/main already publishes this tree/);
    expect(p.output).toBe("branch=\ncommit=\ntree=\npr=\n");
  });

  it("refuses to drop a direct edit of the skill on main; .github/ edits point to build/main-ci", () => {
    const r = repo();
    expect(publish(r, "--push").status).toBe(0);
    squashMerge(r);
    editMain(r, "references/verbs.md", "# Verbs (fixed on main)\n");
    put(r.root, "skills/universal-profile/CHANGELOG.md", "# Changelog\n\n## [9.8.7] — Unreleased\n\nmore\n");
    commitAll(r, "source change");
    const p = publish(r);
    expect(p.status).toBe(1);
    expect(p.stderr).toMatch(/main has direct edits since the last publish[\s\S]*references\/verbs\.md/);

    const c = repo();
    expect(publish(c, "--push").status).toBe(0);
    squashMerge(c);
    editMain(c, ".github/workflows/test.yml", "name: test\n");
    put(c.root, "skills/universal-profile/CHANGELOG.md", "# Changelog\n\n## [9.8.7] — Unreleased\n\nmore\n");
    commitAll(c, "source change");
    const q = publish(c);
    expect(q.status).toBe(1);
    expect(q.stderr).toMatch(/\.github\/workflows\/test\.yml[\s\S]*port changes there/);
    expect(q.stderr).toMatch(/build\/main-ci\/test\.yml/);
  });

  it("ignores .github/ of main when it equals what publish writes", () => {
    const r = repo();
    expect(publish(r, "--push").status).toBe(0);
    squashMerge(r);
    const next = `${MAIN_CI}# updated on source\n`;
    editMain(r, ".github/workflows/test.yml", next); // the same change, merged on main first
    put(r.root, "build/main-ci/test.yml", next);
    put(r.root, "skills/universal-profile/CHANGELOG.md", "# Changelog\n\n## [9.8.7] — Unreleased\n\nmore\n");
    commitAll(r, "source change");
    const p = publish(r);
    expect(p.status, p.stderr).toBe(0);
    expect(p.stdout).toMatch(/dry run/);
  });

  it("--pr needs --push; unknown options and a .github/ folder inside the skill are refused", () => {
    const r = repo();
    expect(publish(r, "--pr").stderr).toMatch(/--pr needs --push/);
    expect(publish(r, "--force").stderr).toMatch(/unknown option --force/);
    put(r.root, "skills/universal-profile/.github/workflows/x.yml", "name: x\n");
    commitAll(r, "skill .github");
    const p = publish(r);
    expect(p.status).toBe(1);
    expect(p.stderr).toMatch(/skills\/universal-profile\/\.github\/ is not allowed/);
  });

  // GITHUB_TOKEN may not push a commit that adds or changes a workflow file (no `workflows` permission).
  it("in GitHub Actions: stops before pushing a publish commit that adds .github/workflows/test.yml; reuses the branch a maintainer pushed", () => {
    const r = repo();
    const ci = publishWith(r, { GITHUB_ACTIONS: "true" }, "--push");
    expect(ci.status).toBe(1);
    expect(ci.stdout).toMatch(/^::error title=publish main by hand before tagging::[^\n]*\.github\/workflows\/test\.yml[^\n]*`npm run publish:main -- --push --pr` with their own credentials before tagging/m);
    expect(ci.stderr).toMatch(/✗ not pushed/);
    expect(r.origin("for-each-ref", "--format=%(refname)")).toBe("refs/heads/source");
    expect(ci.output).toBe("");
    expect(publish(r).stdout).toMatch(/! the publish commit changes \.github\/workflows\/test\.yml on main/); // the dry run says so

    expect(publish(r, "--push").status).toBe(0); // a maintainer, with their own credentials
    const head = r.origin("rev-parse", "publish/v9.8.7");
    const again = publishWith(r, { GITHUB_ACTIONS: "true" }, "--push");
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toMatch(/publish\/v9\.8\.7 already holds this tree/);
    expect(again.output).toBe(`branch=publish/v9.8.7\ncommit=${head}\ntree=${r.origin("rev-parse", `${head}^{tree}`)}\npr=\n`);
  });

  it("in GitHub Actions: pushes when main already has the same test.yml, stops again when build/main-ci/test.yml changes", () => {
    const r = repo();
    expect(publish(r, "--push").status).toBe(0);
    squashMerge(r);
    put(r.root, "skills/universal-profile/CHANGELOG.md", "# Changelog\n\n## [9.8.7] — Unreleased\n\nmore\n");
    commitAll(r, "skill change");
    const p = publishWith(r, { GITHUB_ACTIONS: "true" }, "--push");
    expect(p.status, p.stderr).toBe(0);
    expect(p.stdout).toMatch(/✓ pushed [0-9a-f]{7} to publish\/v9\.8\.7/);
    expect(p.stdout).not.toMatch(/::error|! the publish commit changes/);

    put(r.root, "build/main-ci/test.yml", `${MAIN_CI}# changed on source\n`);
    commitAll(r, "test.yml change");
    const before = r.origin("rev-parse", "publish/v9.8.7");
    const q = publishWith(r, { GITHUB_ACTIONS: "true" }, "--push");
    expect(q.status).toBe(1);
    expect(q.stdout).toMatch(/^::error title=publish main by hand before tagging::/m);
    expect(r.origin("rev-parse", "publish/v9.8.7")).toBe(before);
  });
});

const SSH_KEYGEN = TOOLS && !spawnSync("ssh-keygen", ["-?"], { stdio: "ignore" }).error;
describe.skipIf(!SSH_KEYGEN)("publish-main.mjs: the publish commit is signed when the git config signs commits", () => {
  const gpgsig = (r: Repo, ref: string) => r.origin("cat-file", "commit", r.origin("rev-parse", ref)).split("\n\n")[0].includes("\ngpgsig ");
  it("signs with commit.gpgsign (SSH key), stays unsigned without it, and never reuses an unsigned commit when signing", () => {
    const r = repo();
    const unsigned = publish(r, "--push");
    expect(unsigned.status, unsigned.stderr).toBe(0);
    expect(gpgsig(r, "publish/v9.8.7")).toBe(false);
    const key = join(r.base, "signing-key");
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "test", "-f", key], { env: r.env });
    r.git("config", "gpg.format", "ssh");
    r.git("config", "user.signingkey", key);
    r.git("config", "commit.gpgsign", "true");
    const p = publish(r, "--push");
    expect(p.status, p.stderr).toBe(0);
    expect(p.stdout).not.toMatch(/already holds this tree/);
    expect(p.stdout).toMatch(/signed the publish commit/);
    expect(gpgsig(r, "publish/v9.8.7")).toBe(true);
    const again = publish(r, "--push");
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toMatch(/already holds this tree/);
  });
});

describe.skipIf(!TOOLS)("publish-main.mjs: signing required but no key available", () => {
  it("stops with a clear message instead of a raw exception and pushes nothing", () => {
    const r = repo();
    r.git("config", "gpg.format", "ssh");
    r.git("config", "user.signingkey", join(r.base, "no-such-key"));
    r.git("config", "commit.gpgsign", "true");
    const p = publish(r, "--push");
    expect(p.status).toBe(1);
    expect(p.stderr).toMatch(/^✗ commit\.gpgsign is set but git could not sign the publish commit \(.+\); nothing was pushed\. Check user\.signingkey and gpg\.format/m);
    expect(p.stderr).not.toMatch(/\n\s+at |Error: Command failed/);
    expect(r.origin("for-each-ref", "--format=%(refname)")).toBe("refs/heads/source");
  });
  it("says when the pushed publish commit is unsigned", () => {
    const r = repo();
    const p = publish(r, "--push");
    expect(p.status, p.stderr).toBe(0);
    expect(p.stdout).toMatch(/! the publish commit [0-9a-f]{7} is unsigned: .*before tagging/);
  });
});

/** A stand-in for the GitHub CLI: logs every call, answers `pr list` with `prs`, `pr create` with a URL (or fails). */
const GH_STUB = `import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(process.env.GH_STUB_LOG, JSON.stringify(args) + "\\n");
const [cmd, sub] = args;
if (cmd === "pr" && sub === "list") process.stdout.write(readFileSync(process.env.GH_STUB_PRS, "utf8"));
else if (cmd === "pr" && sub === "edit") process.stdout.write("");
else if (cmd === "pr" && sub === "create" && process.env.GH_STUB_CREATE_FAIL) {
  process.stderr.write("GraphQL: GitHub Actions is not permitted to create or approve pull requests (createPullRequest)\\n");
  process.exit(1);
} else if (cmd === "pr" && sub === "create") process.stdout.write("https://github.com/example-org/skill/pull/42\\n");
else {
  process.stderr.write("unexpected gh call\\n");
  process.exit(2);
}
`;
type Pr = { number: number; url: string; isCrossRepository: boolean; headRepositoryOwner: { login: string } };
function ghStub(r: Repo, prs: Pr[], { createFails = false } = {}) {
  const bin = join(r.base, `gh-${Math.random().toString(36).slice(2)}`);
  mkdirSync(bin);
  const log = join(bin, "calls.jsonl");
  writeFileSync(log, "");
  writeFileSync(join(bin, "prs.json"), JSON.stringify(prs));
  writeFileSync(join(bin, "gh.mjs"), GH_STUB);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, "gh.mjs")}" "$@"\n`, { mode: 0o755 });
  const env: NodeJS.ProcessEnv = {
    PATH: `${bin}${delimiter}${r.env.PATH ?? ""}`,
    GH_STUB_LOG: log,
    GH_STUB_PRS: join(bin, "prs.json"),
    GITHUB_REPOSITORY: "example-org/skill",
    ...(createFails ? { GH_STUB_CREATE_FAIL: "1" } : {}),
  };
  const calls = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string[]);
  return { env, calls, call: (sub: string) => calls().filter((c) => c[0] === "pr" && c[1] === sub) };
}
const OWN: Pr = { number: 7, url: "https://github.com/example-org/skill/pull/7", isCrossRepository: false, headRepositoryOwner: { login: "Example-Org" } };
const FORK: Pr = { number: 8, url: "https://github.com/example-org/skill/pull/8", isCrossRepository: true, headRepositoryOwner: { login: "attacker" } };
/** Inconsistent data (not cross-repository, but another owner): never trusted either. */
const ODD: Pr = { number: 9, url: "https://github.com/example-org/skill/pull/9", isCrossRepository: false, headRepositoryOwner: { login: "attacker" } };
const arg = (call: string[], name: string) => call[call.indexOf(name) + 1];

describe.skipIf(!TOOLS)("publish-main.mjs --push --pr: the pull request to main (GitHub CLI stubbed on PATH)", () => {
  it("no pull request yet: lists every open one from publish/v9.8.7 (with its head repository, no --limit 1), opens one with the publish title and body; output pr is its URL", () => {
    const r = repo();
    const gh = ghStub(r, []);
    const p = publishWith(r, gh.env, "--push", "--pr");
    expect(p.status, p.stderr).toBe(0);
    expect(gh.call("list")).toEqual([
      ["pr", "list", "--repo", "example-org/skill", "--head", "publish/v9.8.7", "--base", "main", "--state", "open", "--json", "number,url,isCrossRepository,headRepositoryOwner", "--limit", "1000"],
    ]);
    expect(gh.call("edit")).toEqual([]);
    const [create] = gh.call("create");
    expect(create.slice(0, 8)).toEqual(["pr", "create", "--repo", "example-org/skill", "--base", "main", "--head", "publish/v9.8.7"]);
    const source = r.git("rev-parse", "HEAD");
    const commit = r.origin("rev-parse", "publish/v9.8.7");
    const tree = r.origin("rev-parse", `${commit}^{tree}`);
    expect(arg(create, "--title")).toBe(`publish universal-profile v9.8.7 from source ${source.slice(0, 7)}`);
    const body = arg(create, "--body");
    expect(body).toContain("- Tag: `v9.8.7`");
    expect(body).toContain(`- Source commit: [\`${source.slice(0, 7)}\`](https://github.com/example-org/skill/commit/${source}) (\`${source}\`)`);
    expect(body).toContain(`- Tree: \`${tree}\``);
    expect(body).toContain(`- Publish commit: \`${commit}\` on \`publish/v9.8.7\`, parent none (first publish)`);
    expect(body).toContain("Merge after approval from the required reviewer team once `test` is green, keeping the title.");
    expect(body).not.toMatch(/code.owner/i);
    expect(p.stdout).toMatch(/✓ opened pull request https:\/\/github\.com\/example-org\/skill\/pull\/42/);
    expect(p.output).toBe(`branch=publish/v9.8.7\ncommit=${commit}\ntree=${tree}\npr=https://github.com/example-org/skill/pull/42\n`);
  });

  it("a fork's pull request from a branch of the same name is ignored (never edited or output) and a new one is opened", () => {
    const r = repo();
    const gh = ghStub(r, [FORK, ODD]);
    const p = publishWith(r, gh.env, "--push", "--pr");
    expect(p.status, p.stderr).toBe(0);
    expect(gh.call("edit")).toEqual([]);
    expect(gh.call("create")).toHaveLength(1);
    expect(p.stderr).toMatch(/! ignored 2 open pull request\(s\) to main from another repository \(a fork\) with the head branch publish\/v9\.8\.7/);
    expect(`${p.stdout}${p.stderr}${p.output}`).not.toMatch(/\/pull\/(8|9)\b/);
    expect(p.output).toMatch(/\npr=https:\/\/github\.com\/example-org\/skill\/pull\/42\n$/);
  });

  it("this repository's pull request is reused and updated (title, body), also when a fork's is listed first", () => {
    const r = repo();
    const gh = ghStub(r, [FORK, OWN]);
    const p = publishWith(r, gh.env, "--push", "--pr");
    expect(p.status, p.stderr).toBe(0);
    expect(gh.call("create")).toEqual([]);
    const edits = gh.call("edit");
    expect(edits).toHaveLength(1);
    expect(edits[0].slice(0, 5)).toEqual(["pr", "edit", "7", "--repo", "example-org/skill"]);
    expect(arg(edits[0], "--title")).toBe(`publish universal-profile v9.8.7 from source ${r.git("rev-parse", "--short=7", "HEAD")}`);
    expect(arg(edits[0], "--body")).toContain("- Tag: `v9.8.7`");
    expect(p.stdout).toMatch(/✓ updated pull request https:\/\/github\.com\/example-org\/skill\/pull\/7/);
    expect(p.output).toMatch(/\npr=https:\/\/github\.com\/example-org\/skill\/pull\/7\n$/);
    expect(`${p.stdout}${p.stderr}${p.output}`).not.toMatch(/\/pull\/8\b/);
  });

  it("gh pr create failing: in GitHub Actions a notice with the command to run by hand (empty pr), elsewhere an error", () => {
    const r = repo();
    expect(publish(r, "--push").status).toBe(0); // test.yml is new on main: a maintainer pushes the branch
    const gh = ghStub(r, [], { createFails: true });
    const ci = publishWith(r, { ...gh.env, GITHUB_ACTIONS: "true" }, "--push", "--pr");
    expect(ci.status, ci.stderr).toBe(0);
    expect(ci.stdout).toMatch(/^::notice title=open the pull request by hand::[^\n]*Allow GitHub Actions to create and approve pull requests[^\n]*`npm run publish:main -- --push --pr`/m);
    expect(ci.output).toMatch(/^branch=publish\/v9\.8\.7\n[\s\S]*\npr=\n$/);

    const local = publishWith(r, gh.env, "--push", "--pr");
    expect(local.status).toBe(1);
    expect(local.stderr).toMatch(/✗ gh pr create failed/);
  });
});

/** A checkout of main as the `test` job sees it: the skill at the root, .github/ with the workflow and the gate. */
function mainCheckout(options?: Parameters<typeof writeSkill>[2]) {
  const dir = join(base(), "main");
  writeSkill(dir, "9.8.7", options);
  put(dir, ".github/workflows/test.yml", MAIN_CI);
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  copyFileSync(join(ROOT, "build", "verify-skill.mjs"), join(dir, ".github", "scripts", "verify-skill.mjs"));
  put(dir, ".git/HEAD", "ref: refs/heads/main\n"); // never part of the package
  return dir;
}
/** The `run:` scripts of build/main-ci/test.yml, in order. */
function runSteps(): string[] {
  const lines = MAIN_CI.split(/\r?\n/);
  const steps: string[] = [];
  lines.forEach((line, i) => {
    const m = /^(\s*)run: (.*)$/.exec(line);
    if (!m) return;
    if (m[2] !== "|") return void steps.push(m[2]);
    const indent = lines[i + 1].length - lines[i + 1].trimStart().length;
    const block: string[] = [];
    for (const l of lines.slice(i + 1)) {
      if (l.trim() && l.length - l.trimStart().length < indent) break;
      block.push(l.slice(indent));
    }
    steps.push(block.join("\n"));
  });
  return steps;
}
const runMainSteps = (dir: string) =>
  runSteps().map((script) => spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], { cwd: dir, env: { ...cleanEnv(dir), RUNNER_TEMP: mkdtempSync(join(tmpdir(), "up-runner-")) }, encoding: "utf8" }));

describe.skipIf(!TOOLS)("build/main-ci/test.yml: the `test` check of main", () => {
  it("is the job `test` on pull requests to main, pushes to main and by hand, read-only", () => {
    expect(MAIN_CI).toMatch(/^on:\n {2}pull_request:\n {4}branches: \[main\]\n {2}push:\n {4}branches: \[main\]\n {2}workflow_dispatch:\n/m);
    expect(MAIN_CI).toMatch(/^permissions:\n {2}contents: read\n/m);
    expect(MAIN_CI).toMatch(/^jobs:\n {2}test:\n {4}name: test\n/m);
    expect(runSteps()).toHaveLength(3);
    expect(runSteps().join("\n")).not.toMatch(/\b(npm|npx|curl|wget)\b/); // offline, nothing installed
  });

  it("every step passes on a good checkout of main; the copy of the gate runs standalone and skips .git/ and .github/", () => {
    const dir = mainCheckout();
    const results = runMainSteps(dir);
    for (const r of results) expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(results[0].stdout).toMatch(/skill files: 7, .*\(\+2 in \.github\/, not part of the skill\)[\s\S]*✓ skill package verified \(9\.8\.7\)/);
    expect(results[1].stdout).toMatch(/up\.mjs --version: 9\.8\.7/);
    expect(results[2].stdout).toMatch(/ok {2}scripts\/up-doctor\.mjs[\s\S]*ok {2}scripts\/up-mcp\.mjs --version[\s\S]*ok {2}scripts\/up\.mjs --version[\s\S]*up-mcp\.mjs answers initialize/);
  });

  it("fails when up.mjs prints another version, an entry script does not load, or a copy of the version disagrees", () => {
    const wrong = runMainSteps(mainCheckout({ upVersion: "9.8.6" }));
    expect(wrong[1].status).not.toBe(0);
    expect(wrong[1].stdout).toMatch(/printed '9\.8\.6', expected 9\.8\.7/);

    const broken = runMainSteps(mainCheckout({ brokenDoctor: true }));
    expect(broken[2].status).not.toBe(0);
    expect(broken[2].stdout).toMatch(/scripts\/up-doctor\.mjs does not load/);

    const dir = mainCheckout();
    put(dir, "CHANGELOG.md", "# Changelog\n\n## [9.8.8] — Unreleased\n");
    const gate = runMainSteps(dir)[0];
    expect(gate.status).not.toBe(0);
    expect(gate.stdout).toMatch(/✗ version: newest CHANGELOG\.md entry 9\.8\.8 \(SKILL\.md: 9\.8\.7\)/);
  });

  it("the hygiene checks (no local paths, no secrets, text only) also apply to .github/, which is not counted as package files", () => {
    const clean = mainCheckout();
    put(clean, ".github/notes.md", "nothing local here\n");
    const ok = runMainSteps(clean)[0];
    expect(ok.status, ok.stdout).toBe(0);
    expect(ok.stdout).toMatch(/skill files: 7, .*\(\+3 in \.github\/, not part of the skill\)/);

    const local = mainCheckout();
    put(local, ".github/notes.md", "built in /Users/someone/work\n");
    const l = runMainSteps(local)[0];
    expect(l.status).not.toBe(0);
    expect(l.stdout).toMatch(/skill files: 7, .*\(\+3 in \.github\//);
    expect(l.stdout).toMatch(/✗ absolute local path in \.github\/notes\.md/);

    const secret = mainCheckout();
    put(secret, ".github/workflows/leak.yml", `env:\n  TOKEN: ghp_${"a".repeat(36)}\n`);
    const s = runMainSteps(secret)[0];
    expect(s.status).not.toBe(0);
    expect(s.stdout).toMatch(/✗ secret-like string in \.github\/workflows\/leak\.yml/);

    const binary = mainCheckout();
    put(binary, ".github/logo.png", Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    const b = runMainSteps(binary)[0];
    expect(b.status).not.toBe(0);
    expect(b.stdout).toMatch(/✗ non-text file type: \.github\/logo\.png/);
    expect(b.stdout).toMatch(/✗ binary content: \.github\/logo\.png/);
  });

  it("the package gate still applies to the published files (e.g. a local path)", () => {
    const dir = mainCheckout();
    put(dir, "references/notes.md", "built in /Users/someone/work\n");
    const gate = runMainSteps(dir)[0];
    expect(gate.status).not.toBe(0);
    expect(gate.stdout).toMatch(/✗ absolute local path in references\/notes\.md/);
  });
});

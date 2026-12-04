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
import { dirname, join } from "node:path";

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
const publish = (r: Repo, ...args: string[]) => {
  const out = join(r.base, `github-output-${Math.random().toString(36).slice(2)}`);
  writeFileSync(out, "");
  const p = spawnSync(process.execPath, [join("build", "publish-main.mjs"), ...args], { cwd: r.root, env: { ...r.env, GITHUB_OUTPUT: out }, encoding: "utf8" });
  return { ...p, output: readFileSync(out, "utf8") };
};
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

  it("the package gate still applies to the published files (e.g. a local path), never to .github/", () => {
    const dir = mainCheckout();
    put(dir, ".github/notes.md", "built in /Users/someone/work\n");
    expect(runMainSteps(dir)[0].status).toBe(0);
    put(dir, "references/notes.md", "built in /Users/someone/work\n");
    const gate = runMainSteps(dir)[0];
    expect(gate.status).not.toBe(0);
    expect(gate.stdout).toMatch(/✗ absolute local path in references\/notes\.md/);
  });
});

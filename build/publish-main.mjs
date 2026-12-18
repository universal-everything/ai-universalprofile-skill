// Publishes the shipped skill to the `main` branch, with SKILL.md at the repository root, through a pull request.
//
// `main` holds only the built skill (so every installer finds SKILL.md at the root and installs stay within the
// 256-file / 8 MiB skill bundle limits); development happens on `source`. An organisation ruleset protects `main`:
// changes only through a reviewed pull request (squash or rebase, approval from the required reviewer team) with a
// green `test` check.
// So this script makes ONE commit on top of origin/main whose tree is
//   the committed `skills/universal-profile/` of the current source commit
//   + .github/workflows/test.yml          (from build/main-ci/test.yml: the `test` check, run on main)
//   + .github/scripts/verify-skill.mjs    (from build/verify-skill.mjs: the package gate that check runs)
// and pushes it to the branch `publish/v<version>`, never to `main`. An approver from the required reviewer team
// squash-merges the pull request.
// The two .github/ files are not part of the skill package (tarball, skills/universal-profile/, verify-skill). It
// never rewrites main's history and never touches the working tree or the real index.
//
//   node build/publish-main.mjs              checks + dry run (prints the tree that would be published)
//   node build/publish-main.mjs --push       creates the publish commit and pushes it to branch publish/v<version>
//   node build/publish-main.mjs --push --pr  also opens (or updates) the pull request to main (GitHub CLI `gh`)
//
// With --push in GitHub Actions, the step outputs (GITHUB_OUTPUT) are branch, commit, tree and pr; all are empty
// when main already publishes this tree.
//
// In GitHub Actions (the release workflow):
//  - GITHUB_TOKEN may not push a commit that adds or changes a file under .github/workflows/. When the publish commit
//    would change .github/workflows/test.yml against main, the script stops before pushing: a maintainer runs
//    `npm run publish:main -- --push --pr` with their own credentials before tagging; the workflow then finds
//    publish/v<version> already holding this tree, reuses it without pushing and continues.
//  - `gh pr create` needs the setting "Allow GitHub Actions to create and approve pull requests". When it fails, the
//    script prints a notice with the command to open the pull request by hand and continues (output pr is empty).
// --pr adopts only a pull request whose head branch is in this repository: a fork may open a pull request from a
// branch of the same name, which is never edited, reused or output.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const PREFIX = "skills/universal-profile";
const REPO = process.env.GITHUB_REPOSITORY || "universal-everything/ai-universalprofile-skill";
const OWNER = REPO.split("/")[0].toLowerCase();
const ACTIONS = process.env.GITHUB_ACTIONS === "true";
/** Files of `main` outside the skill package: [path on main, committed source path]. */
const MAIN_CI = [
  [".github/workflows/test.yml", "build/main-ci/test.yml"],
  [".github/scripts/verify-skill.mjs", "build/verify-skill.mjs"],
];

const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tryGit = (...a) => {
  try {
    return git(...a);
  } catch {
    return "";
  }
};
const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};
/** Runs `fn(env)` with a throwaway GIT_INDEX_FILE, so the real index and working tree stay untouched. */
function withIndex(fn) {
  const dir = mkdtempSync(join(tmpdir(), "up-publish-"));
  try {
    return fn({ ...process.env, GIT_INDEX_FILE: join(dir, "index") });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const gitWith = (env, a, input) => execFileSync("git", a, { cwd: root, env, encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] }).trim();
const output = (values) => {
  if (!process.env.GITHUB_OUTPUT) return;
  appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(values).map(([k, v]) => `${k}=${v}\n`).join(""));
};

const unknown = args.filter((a) => a !== "--push" && a !== "--pr");
if (unknown.length) fail(`unknown option ${unknown.join(" ")} (usage: node build/publish-main.mjs [--push [--pr]])`);
const push = args.includes("--push");
const pr = args.includes("--pr");
if (pr && !push) fail("--pr needs --push: the pull request is opened from the pushed branch publish/v<version>");

// 1) The skill must be committed exactly as built and verified.
if (git("status", "--porcelain", "--", ".")) fail("working tree is not clean; commit (including the rebuilt scripts) first");
execFileSync("node", [join(root, "build", "verify-skill.mjs")], { cwd: root, stdio: "inherit" });

const head = git("rev-parse", "HEAD");
const short = head.slice(0, 7);
const skillTree = git("rev-parse", `HEAD:${PREFIX}`);
const files = git("ls-tree", "-r", "--name-only", skillTree).split("\n").filter(Boolean);
if (!files.includes("SKILL.md")) fail(`${PREFIX}/SKILL.md is not committed`);
if (files.some((f) => f.startsWith(".github/"))) fail(`${PREFIX}/.github/ is not allowed: publishing writes .github/ of main from build/main-ci/`);

// 2) The tree of main: the skill tree plus the MAIN_CI files, built in a throwaway index.
const tree = withIndex((env) => {
  gitWith(env, ["read-tree", skillTree]);
  for (const [path, from] of MAIN_CI) {
    const blob = tryGit("rev-parse", "--verify", "--quiet", `HEAD:${from}`);
    if (!blob) fail(`${from} is not committed`);
    gitWith(env, ["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`]);
  }
  return gitWith(env, ["write-tree"]);
});
const ciTree = git("rev-parse", `${tree}:.github`);

// 3) The source commit should be on the remote, so the published commit can point to it.
git("fetch", "--quiet", "origin");
const onRemote = git("branch", "-r", "--contains", head);
if (!onRemote) console.warn(`! source commit ${short} is not on any remote branch yet; push it first so the publish commit links to published source`);

const parent = tryGit("rev-parse", "--verify", "--quiet", "refs/remotes/origin/main");
if (parent && git("rev-parse", `${parent}^{tree}`) === tree) {
  console.log(`main already publishes this tree (${tree.slice(0, 12)}: ${PREFIX}/ + .github/); nothing to do.`);
  if (push) output({ branch: "", commit: "", tree: "", pr: "" });
  process.exit(0);
}

// 4) Never drop edits made directly on main (e.g. a README fix in the GitHub UI): every file changed on main since the
//    last publish must already be identical in the tree to publish. main's .github/ is written by this script: it is
//    left out of the check only when main already holds exactly what publish writes there.
if (parent) {
  const lastPublish = git("log", parent, "--grep=^publish universal-profile ", "-1", "--format=%H");
  if (lastPublish && lastPublish !== parent) {
    const scope = tryGit("rev-parse", "--verify", "--quiet", `${parent}:.github`) === ciTree ? ["--", ".", ":(exclude).github"] : [];
    // The main-side edits are "contained" when their patch applies in reverse onto the tree to publish.
    const patch = execFileSync("git", ["diff", "--binary", lastPublish, parent, ...scope], { cwd: root, encoding: "utf8" });
    let contained = true;
    if (patch.trim()) {
      withIndex((env) => {
        try {
          gitWith(env, ["read-tree", tree]);
          gitWith(env, ["apply", "--cached", "--reverse", "--check", "-"], patch);
        } catch {
          contained = false;
        }
      });
    }
    if (!contained) {
      const changed = git("diff", "--name-only", lastPublish, parent, ...scope).split("\n").filter(Boolean);
      const ci = changed.filter((f) => f.startsWith(".github/"));
      fail(
        `main has direct edits since the last publish (${lastPublish.slice(0, 7)}..${parent.slice(0, 7)}) that the tree to publish does not contain yet:\n  ${changed.join("\n  ")}\n` +
          `  port them first: git diff ${lastPublish.slice(0, 7)} ${parent.slice(0, 7)} -- . ':(exclude).github' | git apply --directory=${PREFIX}, then rebuild, commit and push` +
          (ci.length ? `\n  .github/ of main is written from ${MAIN_CI.map(([p, from]) => `${from} (${p})`).join(" and ")}: port changes there` : ""),
      );
    }
  }
}

const version = JSON.parse(git("show", `HEAD:${PREFIX}/scripts/BUILD.json`)).version;
const branch = `publish/v${version}`;
const title = `publish universal-profile v${version} from source ${short}`;
const message = `${title}\n\nTree: ${PREFIX}/ of https://github.com/${REPO}/commit/${head}\nplus ${MAIN_CI.map(([p, from]) => `${p} (${from})`).join(" and ")}`;
console.log(`skill: ${files.length} files, tree ${skillTree.slice(0, 12)}, version ${version}, source ${short}`);
console.log(`main tree: ${files.length + MAIN_CI.length} files, tree ${tree.slice(0, 12)} = ${PREFIX}/ + ${MAIN_CI.map(([p]) => p).join(" + ")}`);
for (const line of git("ls-tree", tree).split("\n")) console.log(`  ${line}`);
for (const line of git("ls-tree", "-r", ciTree).split("\n")) console.log(`  ${line.replace("\t", "\t.github/")}`);
console.log(`parent: ${parent ? `origin/main ${parent.slice(0, 7)}` : "none (first publish)"}`);
// Workflow files the publish commit adds or changes against main: GITHUB_TOKEN may not push those.
const workflowChanges = MAIN_CI.map(([p]) => p)
  .filter((p) => p.startsWith(".github/workflows/"))
  .filter((p) => (parent ? tryGit("rev-parse", "--verify", "--quiet", `${parent}:${p}`) : "") !== git("rev-parse", `${tree}:${p}`));
const byHand = `a maintainer must run \`npm run publish:main -- --push --pr\` with their own credentials before tagging (the release workflow then finds ${branch} and its pull request and continues)`;
if (workflowChanges.length) console.log(`! the publish commit changes ${workflowChanges.join(", ")} on main: GitHub Actions' token cannot push it, so ${byHand}`);

if (!push) {
  console.log(`dry run: re-run with --push to push it to branch ${branch} (and --pr to open the pull request to main)`);
  process.exit(0);
}

// 5) Push to publish/v<version> (the only branch this script force-updates); reuse it when it already holds this tree.
//    The publish commit is signed (commit-tree -S) when the git config signs commits (commit.gpgsign), as a
//    maintainer's does: rules on the repository may require signed commits. In GitHub Actions no key is configured,
//    so the commit stays unsigned there and would be blocked by a rule requiring signed commits: the maintainer's
//    signed manual publish before tagging is required (AGENTS.md, release step 7). A signing setup never reuses an
//    unsigned commit. With signing set but no usable key, the script stops with a clear message and pushes nothing.
const sign = tryGit("config", "--bool", "commit.gpgsign") === "true";
const signed = (c) => /^gpgsig(-sha256)? /m.test(git("cat-file", "commit", c).split("\n\n")[0]);
const existing = tryGit("rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`);
let commit;
if (existing && git("rev-parse", `${existing}^{tree}`) === tree && tryGit("rev-parse", "--verify", "--quiet", `${existing}^`) === parent && (!sign || signed(existing))) {
  commit = existing;
  console.log(`✓ ${branch} already holds this tree on top of main: ${commit.slice(0, 7)}`);
} else {
  if (ACTIONS && workflowChanges.length) {
    console.log(`::error title=publish main by hand before tagging::The publish commit adds or changes ${workflowChanges.join(", ")} on main, which GITHUB_TOKEN may not push: ${byHand}.`);
    fail(`not pushed: the publish commit changes ${workflowChanges.join(", ")}; ${byHand}`);
  }
  try {
    commit = execFileSync("git", ["commit-tree", ...(sign ? ["-S"] : []), tree, ...(parent ? ["-p", parent] : []), "-m", message], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (e) {
    const why = String(e.stderr ?? e.message ?? "").trim().split("\n")[0].slice(0, 200);
    // A missing key must not surface as a raw exception: say what to fix, and that nothing was pushed.
    if (sign) fail(`commit.gpgsign is set but git could not sign the publish commit (${why}); nothing was pushed. Check user.signingkey and gpg.format (an SSH key file must exist or be loaded in ssh-agent), then run the command again`);
    fail(`git commit-tree failed (${why}); nothing was pushed`);
  }
  if (sign && !signed(commit)) fail("commit.gpgsign is set but the publish commit is not signed; check the signing key");
  if (sign) console.log(`✓ signed the publish commit ${commit.slice(0, 7)}`);
  else console.log(`! the publish commit ${commit.slice(0, 7)} is unsigned: rules on the repository that require signed commits block it; a maintainer publishes with \`npm run publish:main -- --push --pr\` with commit.gpgsign set, before tagging`);
  execFileSync("git", ["push", "origin", `+${commit}:refs/heads/${branch}`], { cwd: root, stdio: "inherit" });
  console.log(`✓ pushed ${commit.slice(0, 7)} to ${branch}`);
}

// 6) The pull request to main. Its title keeps the "publish universal-profile " prefix: step 4 finds the last publish
//    on main by it (a squash merge takes the pull request's title as its subject).
let url = "";
if (pr) {
  const body = [
    `Publishes universal-profile **v${version}** to \`main\` (SKILL.md at the repository root).`,
    "",
    `- Tag: \`v${version}\``,
    `- Source commit: [\`${short}\`](https://github.com/${REPO}/commit/${head}) (\`${head}\`)`,
    `- Tree: \`${tree}\` = \`${PREFIX}/\` (\`${skillTree}\`) + ${MAIN_CI.map(([p, from]) => `\`${p}\` (from \`${from}\`)`).join(" + ")}`,
    `- Publish commit: \`${commit}\` on \`${branch}\`, parent ${parent ? `\`${parent}\` (main)` : "none (first publish)"}`,
    "",
    "Written by `build/publish-main.mjs`. Merge after approval from the required reviewer team once `test` is green, keeping the title.",
  ].join("\n");
  const gh = (...a) => execFileSync("gh", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
  // `--head <branch>` also matches pull requests from forks with a branch of that name. List them all (no --limit 1:
  // a fork hit must not hide the real one) and adopt only the one whose head is this repository's branch.
  const listed = JSON.parse(gh("pr", "list", "--repo", REPO, "--head", branch, "--base", "main", "--state", "open", "--json", "number,url,isCrossRepository,headRepositoryOwner", "--limit", "1000") || "[]");
  const own = listed.filter((p) => p.isCrossRepository === false && String(p.headRepositoryOwner?.login ?? "").toLowerCase() === OWNER);
  if (listed.length > own.length) console.warn(`! ignored ${listed.length - own.length} open pull request(s) to main from another repository (a fork) with the head branch ${branch}`);
  if (own[0]) {
    gh("pr", "edit", String(own[0].number), "--repo", REPO, "--title", title, "--body", body);
    url = own[0].url;
    console.log(`✓ updated pull request ${url}`);
  } else {
    try {
      url = gh("pr", "create", "--repo", REPO, "--base", "main", "--head", branch, "--title", title, "--body", body).split("\n").pop() ?? "";
      console.log(`✓ opened pull request ${url}`);
    } catch (e) {
      if (!ACTIONS) fail(`gh pr create failed (${e.message.split("\n")[0]}); open the pull request from ${branch} to main by hand`);
      // Needs "Allow GitHub Actions to create and approve pull requests" (repository or organisation setting).
      url = "";
      console.log(
        `::notice title=open the pull request by hand::The workflow could not open the pull request from ${branch} to main (is "Allow GitHub Actions to create and approve pull requests" off?). ` +
          `A maintainer runs \`npm run publish:main -- --push --pr\` with their own credentials in a clean worktree of ${short} (it reuses ${branch}).`,
      );
    }
  }
}
output({ branch, commit, tree, pr: url });

// .github/workflows/release.yml makes the release files (universal-profile-<version>.tar.gz and SHA256SUMS) in its
// `build` job; its `publish` job downloads them to $RUNNER_TEMP/release again and runs build/publish-main.mjs, whose
// first guard refuses a working tree with any change or untracked file. So the files
// go to $RUNNER_TEMP/release, outside the checkout: the v0.2.0 run wrote them into the repository root and stopped at
// that guard. On a small git repository these tests run the workflow's own step, then the real publish-main.mjs (dry
// run), and check the checksum file, the archive and the files the GitHub release uploads.
import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const WORKFLOW = readFileSync(join(ROOT, ".github", "workflows", "release.yml"), "utf8").split(/\r?\n/);
const TAG = "v9.8.7";
const ARCHIVE = "universal-profile-9.8.7.tar.gz";
// The v0.2.0 step, for the control: both files in the repository root
// (https://github.com/universal-everything/ai-universalprofile-skill/actions/runs/39901192703).
const ROOT_FILES_STEP = 'V="${GITHUB_REF_NAME#v}"\ntar -C skills -czf "universal-profile-$V.tar.gz" universal-profile\nsha256sum "universal-profile-$V.tar.gz" > SHA256SUMS\n';
// The release job runs on ubuntu-latest; skipped where the step's tools are missing (Windows).
const TOOLS = process.platform !== "win32" && ["bash", "git", "tar", "sha256sum"].every((cmd) => !spawnSync(cmd, ["--version"], { stdio: "ignore" }).error);

function put(root: string, file: string, text: string | Uint8Array) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}

type Checkout = { root: string; temp: string; env: NodeJS.ProcessEnv; git: (...args: string[]) => string };

/**
 * A clean checkout, committed and pushed to its `origin`: a small skill folder, this repository's .gitignore and
 * build/publish-main.mjs, and a stand-in for the package gate. Git sees neither the developer's configuration (identity,
 * signing, global ignores) nor an outer repository (a hook's GIT_DIR). $RUNNER_TEMP is a folder next to the checkout.
 */
function checkout(): Checkout {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "up-release-")));
  const root = join(base, "repo");
  const temp = join(base, "runner-temp");
  mkdirSync(temp);
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_") && name !== "GITHUB_OUTPUT"));
  const env = { ...inherited, XDG_CONFIG_HOME: base, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.invalid" };
  put(root, "skills/universal-profile/SKILL.md", "---\nname: universal-profile\n---\n\n# Universal Profile\n");
  put(root, "skills/universal-profile/scripts/BUILD.json", '{ "version": "9.8.7" }\n');
  put(root, "skills/universal-profile/references/verbs.md", "# Verbs\n");
  put(root, ".gitignore", readFileSync(join(ROOT, ".gitignore")));
  put(root, "build/publish-main.mjs", readFileSync(join(ROOT, "build", "publish-main.mjs")));
  put(root, "build/verify-skill.mjs", "// stands in for the package gate, which publish-main.mjs runs after its clean-tree guard\n");
  put(root, "build/main-ci/test.yml", readFileSync(join(ROOT, "build", "main-ci", "test.yml")));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, env, encoding: "utf8" });
  git("init", "-q", "-b", "source");
  git("add", "-A");
  git("commit", "-q", "-m", "fixture");
  git("init", "-q", "--bare", join(base, "origin.git"));
  git("remote", "add", "origin", join(base, "origin.git"));
  git("push", "-q", "origin", "source");
  return { root, temp, env, git };
}

/** The lines of the block scalar (`key: |`) on line `at` of release.yml, without their indentation. */
function block(at: number): string[] {
  const indent = WORKFLOW[at + 1].length - WORKFLOW[at + 1].trimStart().length;
  const lines: string[] = [];
  for (const line of WORKFLOW.slice(at + 1)) {
    if (line.trim() && line.length - line.trimStart().length < indent) break;
    lines.push(line.slice(indent));
  }
  return lines;
}
/** Runs a step script as the runner does (bash -e), in the checkout, for tag v9.8.7. */
function runScript(c: Checkout, script: string) {
  execFileSync("bash", ["-e", "-c", script], { cwd: c.root, env: { ...c.env, GITHUB_REF_NAME: TAG, RUNNER_TEMP: c.temp }, stdio: "pipe" });
}
function runStep(c: Checkout, name: string) {
  const at = WORKFLOW.findIndex((line) => line.trim() === `- name: ${name}`);
  expect(WORKFLOW[at + 1]?.trim(), `release.yml has a step "${name}" with a run script`).toBe("run: |");
  runScript(c, block(at + 1).join("\n"));
}
/** The files the `gh release create` step uploads: its FILES=(...) list, with $RELEASE_DIR / ${{ runner.temp }} resolved by the caller. */
function releaseFiles(): string[] {
  const at = WORKFLOW.findIndex((line) => line.trim() === "- name: create the GitHub release");
  expect(at, "release.yml creates the release with gh").toBeGreaterThan(0);
  const run = WORKFLOW.findIndex((line, i) => i > at && line.trim() === "run: |");
  const m = /^FILES=\((.*)\)$/m.exec(block(run).join("\n"));
  expect(m, "release.yml lists FILES=(...) for the release").not.toBeNull();
  return [...m![1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}
/** build/publish-main.mjs as the step after the release files runs it, here as a dry run (the workflow adds --push --pr). */
const publishMain = (c: Checkout) => spawnSync(process.execPath, [join("build", "publish-main.mjs")], { cwd: c.root, env: c.env, encoding: "utf8" });
/** Every file under `dir`, by its relative path, with its bytes as hex. */
const filesIn = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((file) => statSync(join(dir, file)).isFile())
      .sort()
      .map((file) => [file.split(sep).join("/"), readFileSync(join(dir, file)).toString("hex")]),
  );

describe.skipIf(!TOOLS)("release.yml: the release files are made outside the checkout", () => {
  it("the step leaves the checkout clean, so publish-main.mjs (the next step) passes its clean-tree guard", () => {
    const c = checkout();
    runStep(c, "tarball + checksums");
    expect(c.git("status", "--porcelain")).toBe("");
    const publish = publishMain(c);
    expect(publish.stderr).not.toMatch(/not clean/);
    expect(publish.status).toBe(0);
    expect(publish.stdout).toMatch(/version 9\.8\.7[\s\S]*dry run/);
  });

  it("SHA256SUMS lists the bare archive name and verifies in its folder; the archive holds exactly the skill folder, as universal-profile/", () => {
    const c = checkout();
    runStep(c, "tarball + checksums");
    const dir = join(c.temp, "release");
    expect(readdirSync(c.temp)).toEqual(["release"]);
    expect(readdirSync(dir).sort()).toEqual(["SHA256SUMS", ARCHIVE]);
    const sha256 = createHash("sha256").update(readFileSync(join(dir, ARCHIVE))).digest("hex");
    expect(readFileSync(join(dir, "SHA256SUMS"), "utf8")).toBe(`${sha256}  ${ARCHIVE}\n`);
    expect(execFileSync("sha256sum", ["-c", "SHA256SUMS"], { cwd: dir, encoding: "utf8" }).trim()).toBe(`${ARCHIVE}: OK`);
    const unpacked = realpathSync(mkdtempSync(join(tmpdir(), "up-release-unpacked-")));
    execFileSync("tar", ["-xzf", join(dir, ARCHIVE), "-C", unpacked]);
    expect(readdirSync(unpacked)).toEqual(["universal-profile"]);
    expect(filesIn(join(unpacked, "universal-profile"))).toEqual(filesIn(join(c.root, "skills", "universal-profile")));
  });

  it("the GitHub release uploads exactly those two files, from $RUNNER_TEMP/release", () => {
    const c = checkout();
    runStep(c, "tarball + checksums");
    const files = releaseFiles();
    expect(files).toEqual(["$RELEASE_DIR/universal-profile-$V.tar.gz", "$RELEASE_DIR/SHA256SUMS"]);
    expect(WORKFLOW.join("\n")).toContain("RELEASE_DIR: ${{ runner.temp }}/release");
    const made = readdirSync(join(c.temp, "release")).map((file) => `${c.temp}/release/${file}`).sort();
    expect(files.map((file) => file.replace("$RELEASE_DIR", `${c.temp}/release`).replace("$V", "9.8.7")).sort()).toEqual(made);
  });

  it("control: the same files in the repository root, where the v0.2.0 release run wrote them, make publish-main.mjs refuse", () => {
    const c = checkout();
    runScript(c, ROOT_FILES_STEP);
    expect(c.git("status", "--porcelain")).toBe(`?? SHA256SUMS\n?? ${ARCHIVE}\n`);
    const publish = publishMain(c);
    expect(publish.status).toBe(1);
    expect(publish.stderr).toMatch(/✗ working tree is not clean/);
  });
});

/** The lines of job `name` of release.yml, without comment lines. */
function job(name: string): string {
  const start = WORKFLOW.indexOf(`  ${name}:`);
  expect(start, `release.yml has a job "${name}"`).toBeGreaterThan(0);
  const next = WORKFLOW.findIndex((line, i) => i > start && /^ {2}\S/.test(line));
  return WORKFLOW.slice(start, next < 0 ? undefined : next)
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
}

describe("release.yml: a read-only `build` job and a `publish` job that runs no dev dependencies", () => {
  it("the workflow's default token is read-only", () => {
    expect(WORKFLOW.join("\n")).toMatch(/^permissions:\n {2}contents: read\n\njobs:\n/m);
  });

  it("build: read-only token, no stored credentials; installs, tests, builds and gates; uploads the release files", () => {
    const build = job("build");
    expect(build).toMatch(/^ {4}permissions:\n {6}contents: read\n {4}steps:\n/m);
    expect(build).not.toMatch(/: write\b/);
    expect(build).toMatch(/- uses: actions\/checkout@[0-9a-f]{40} # v\d+\.\d+\.\d+\n {8}with:\n {10}persist-credentials: false\n/);
    for (const step of ["- run: npm ci --ignore-scripts\n", 'node build/version.mjs check --release --tag "$GITHUB_REF_NAME"', "- run: npm run typecheck && npm test", "git diff --exit-code -- skills/universal-profile", "- run: npm run verify:skill", "- name: tarball + checksums"]) expect(build).toContain(step);
    expect(build).toMatch(/- uses: actions\/upload-artifact@[0-9a-f]{40} # v\d+\.\d+\.\d+\n {8}with:\n {10}name: release-files\n {10}path: \|\n {12}\$\{\{ runner\.temp \}\}\/release\/universal-profile-\*\.tar\.gz\n {12}\$\{\{ runner\.temp \}\}\/release\/SHA256SUMS\n {10}if-no-files-found: error/);
    expect(build).not.toMatch(/publish-main|action-gh-release|gh workflow|gh release/);
    expect(build).not.toMatch(/cache: npm/);
    expect(build).not.toMatch(/npm ci(?! --ignore-scripts)/);
  });

  it("publish: needs build, holds the write scopes, runs no npm; publishes, starts test, and creates the release even if publishing to main failed", () => {
    const publish = job("publish");
    expect(publish).toMatch(/^ {4}needs: build\n/m);
    expect(publish).toMatch(/^ {4}permissions:\n {6}contents: write\b.*\n {6}pull-requests: write\b.*\n {6}actions: write\b.*\n {6}id-token: write\b.*\n {6}attestations: write\b.*\n {4}steps:\n/m);
    expect(publish).toMatch(/- uses: actions\/checkout@[0-9a-f]{40} # v\d+\.\d+\.\d+\n {8}with:\n {10}fetch-depth: 0\n/);
    expect(publish).not.toMatch(/\bnpm\b|\bnpx\b|cache: npm/);
    expect(publish).toMatch(/- uses: actions\/download-artifact@[0-9a-f]{40} # v\d+\.\d+\.\d+\n {8}with:\n {10}name: release-files\n {10}path: \$\{\{ runner\.temp \}\}\/release\n/);
    expect(publish).toContain("node build/publish-main.mjs --push --pr");
    expect(publish).toMatch(/- name: create the GitHub release\n {8}if: \$\{\{ !cancelled\(\) && needs\.build\.result == 'success' \}\}\n/);
    expect(publish).toContain("gh release create");
    expect(publish).toContain("GH_TOKEN: ${{ github.token }}");
    const order = ["download-artifact", "build/publish-main.mjs", "gh workflow run test.yml", "attest-build-provenance", "gh release create"].map((s) => publish.indexOf(s));
    expect(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), order.join(",")).toBe(true);
  });

  it("the scripts the publish job runs import Node.js built-ins only (no node_modules there)", () => {
    for (const file of ["publish-main.mjs", "verify-skill.mjs", "version.mjs"]) {
      const src = readFileSync(join(ROOT, "build", file), "utf8");
      for (const m of src.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)"/gm)) expect(m[1], file).toMatch(/^node:/);
      for (const m of src.matchAll(/\bimport\(\s*"([^"]+)"\s*\)/g)) expect(m[1], file).toMatch(/^(node:|\.\/[\w-]+\.mjs$)/);
    }
  });
});

describe("release.yml: supply chain", () => {
  const text = WORKFLOW.join("\n");

  it("every action is pinned to a full commit SHA with its version in a trailing comment", () => {
    const uses = WORKFLOW.filter((line) => /^\s*(- )?uses:/.test(line));
    expect(uses.length).toBeGreaterThanOrEqual(6);
    for (const line of uses) expect(line.trim(), line).toMatch(/^(- )?uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  });

  it("no third-party release action: the release is made with gh", () => {
    expect(text).not.toMatch(/softprops/);
    expect(text).toContain("gh release create");
    expect(text).toContain("gh release upload");
    expect(text).toContain("--clobber");
  });

  it("build: no npm cache, and install scripts of dependencies do not run", () => {
    expect(job("build")).not.toMatch(/cache:/);
    expect(job("build")).toContain("- run: npm ci --ignore-scripts\n");
  });

  it("build: the first step after checkout checks that the tagged commit is an ancestor of origin/source, before any install or build", () => {
    const build = job("build");
    const at = build.indexOf("git merge-base --is-ancestor \"$GITHUB_SHA\" FETCH_HEAD");
    expect(at).toBeGreaterThan(0);
    expect(build).toContain("git fetch --no-tags origin source");
    expect(build).toMatch(/::error::/);
    expect(build.indexOf("actions/checkout@")).toBeLessThan(at);
    const rest = ["actions/setup-node@", "npm ci", "npm run", "npm test", "version.mjs"];
    for (const s of rest) expect(build.indexOf(s), s).toBeGreaterThan(at);
    expect(build.slice(build.indexOf("actions/checkout@"), at)).not.toMatch(/- run:|- name:.*\n {8}uses:/);
  });

  it("the ancestry check passes for a commit on source and fails with an error annotation for one that is not", () => {
    const step = (() => {
      const at = WORKFLOW.findIndex((line) => line.trim() === "- name: the tagged commit is on the source branch");
      return block(at + 1).join("\n");
    })();
    if (!TOOLS) return;
    const c = checkout();
    const run = (sha: string) => spawnSync("bash", ["-e", "-c", step], { cwd: c.root, env: { ...c.env, GITHUB_SHA: sha, GITHUB_REF_NAME: TAG }, encoding: "utf8" });
    const onSource = c.git("rev-parse", "HEAD").trim();
    expect(run(onSource).status).toBe(0);
    c.git("checkout", "-q", "-b", "elsewhere");
    put(c.root, "other.txt", "x\n");
    c.git("add", "other.txt");
    c.git("commit", "-q", "-m", "not on source");
    const off = run(c.git("rev-parse", "HEAD").trim());
    expect(off.status).toBe(1);
    expect(off.stdout).toMatch(/::error::.*not an ancestor of origin\/source/);
  });

  it("the build provenance of the release archive is attested in the job that holds the archive and runs no dev dependencies", () => {
    expect(text).toMatch(/uses: actions\/attest-build-provenance@[0-9a-f]{40} # v\d+\.\d+\.\d+\n {8}with:\n {10}subject-path: \$\{\{ runner\.temp \}\}\/release\/universal-profile-\*\.tar\.gz\n/);
    const publish = job("publish");
    expect(publish).toContain("attest-build-provenance");
    expect(publish).toMatch(/^ {6}id-token: write\b/m);
    expect(publish).toMatch(/^ {6}attestations: write\b/m);
    const build = job("build");
    expect(build).not.toMatch(/id-token|attestations|attest-build-provenance/);
  });
});

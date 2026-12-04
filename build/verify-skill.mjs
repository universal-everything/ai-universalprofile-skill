// Release gate for the shipped skill folder:
//  - Agent Skills spec: SKILL.md frontmatter (name == dir, description <= 1024,
//    compatibility <= 500), SKILL.md < 500 lines, references one level deep
//  - catalogue constraints: text files only, every file <= 1 MiB, total <= 8 MiB,
//    <= 256 files (OpenClaw managed bundles), no symlinks, no OS junk files
//  - hygiene: no absolute local paths, no secret-looking strings, no minified lines
//  - build manifest hashes match the files on disk
//
//   node build/verify-skill.mjs          skills/universal-profile of this repository, and every copy of the version
//                                        (build/version.mjs: package.json, lockfile, READMEs, …)
//   node build/verify-skill.mjs <dir>    a folder that holds the skill at its root, e.g. a checkout of `main`, where
//                                        build/publish-main.mjs ships this file as .github/scripts/verify-skill.mjs and
//                                        the `test` check runs it. Standalone: Node.js built-ins only, nothing from the
//                                        repository; the copies of the version inside the folder must agree. The
//                                        folder's top-level .git/ and .github/ are not part of the skill package and
//                                        are left out of the checks above; .github/ still counts towards the file and
//                                        size limits of the folder as a whole, and its files must pass the hygiene
//                                        checks too (text only, no symlinks, no local paths, no secrets).
import { readFileSync, readdirSync, lstatSync, existsSync } from "node:fs";
import { dirname, join, relative, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const standalone = process.argv[2] !== undefined;
const skill = standalone ? resolve(process.argv[2]) : join(root, "skills", "universal-profile");
const OUTSIDE_PACKAGE = new Set([".git", ".github"]); // top level of <dir> only
const problems = [];
const warn = [];
if (!existsSync(skill) || !lstatSync(skill).isDirectory()) {
  console.log(`✗ not a folder: ${skill}`);
  process.exit(1);
}
const rel = (p) => relative(skill, p).split(sep).join("/");
const walk = (d) => readdirSync(d).flatMap((n) => {
  const p = join(d, n);
  const s = lstatSync(p);
  if (s.isSymbolicLink()) {
    problems.push(`symlink not allowed: ${rel(p)}`);
    return [];
  }
  return s.isDirectory() ? walk(p) : [p];
});
const top = readdirSync(skill);
// publish-main.mjs adds .github/ to the tree of `main`; inside the skill folder it would collide with those files
if (!standalone && top.includes(".github")) problems.push("skills/universal-profile/.github is not allowed (build/publish-main.mjs writes .github/ of main)");
const files = top.filter((n) => !(standalone && OUTSIDE_PACKAGE.has(n))).flatMap((n) => {
  const p = join(skill, n);
  if (lstatSync(p).isSymbolicLink()) {
    problems.push(`symlink not allowed: ${rel(p)}`);
    return [];
  }
  return lstatSync(p).isDirectory() ? walk(p) : [p];
});
const TEXT = new Set([".md", ".json", ".mjs", ".js", ".txt", ".yaml", ".yml", ".sh", ".ps1", ""]);
/** Text only, no local paths, no secrets: for the package files and for .github/ of a standalone folder. */
function hygiene(f, buf) {
  const r = rel(f);
  if (/(^|\/)(\.DS_Store|Thumbs\.db)$/.test(r)) problems.push(`OS junk file: ${r}`);
  if (!TEXT.has(extname(f)) && !r.endsWith("LICENSE")) problems.push(`non-text file type: ${r}`);
  if (buf.includes(0)) problems.push(`binary content: ${r}`);
  if (buf.length > 1024 * 1024) problems.push(`file > 1 MiB: ${r} (${buf.length})`);
  const txt = buf.toString("utf8");
  if (/\/Users\/[a-z]|\/home\/[a-z]+\/|C:\\Users\\/i.test(txt)) problems.push(`absolute local path in ${r}`);
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk_live_[0-9a-zA-Z]{8,}|\bghp_[0-9A-Za-z]{20,}|\bAKIA[0-9A-Z]{16}\b/.test(txt)) problems.push(`secret-like string in ${r}`);
  return txt;
}
let total = 0;
for (const f of files) {
  const r = rel(f);
  const buf = readFileSync(f);
  total += buf.length;
  const txt = hygiene(f, buf);
  if ((extname(f) === ".mjs" || extname(f) === ".js") && txt.split("\n").some((l) => l.length > 2000 && !/^\s*(\/\/|\*)/.test(l) && !/"0x[0-9a-f]{1000,}"/i.test(l))) warn.push(`very long code line (minified?) in ${r}`);
}
if (files.length > 256) problems.push(`too many files: ${files.length} > 256`);
if (total > 8 * 1024 * 1024) problems.push(`total size ${total} > 8 MiB`);

// <dir> as a whole (a `git:` install clones it with .github/, never with .git/) stays within the same limits, and the
// files of .github/ pass the same hygiene checks (not counted as package files)
let extraFiles = 0;
if (standalone && top.includes(".github") && lstatSync(join(skill, ".github")).isDirectory()) {
  const extra = walk(join(skill, ".github"));
  extraFiles = extra.length;
  let extraBytes = 0;
  for (const f of extra) {
    const buf = readFileSync(f);
    extraBytes += buf.length;
    hygiene(f, buf);
  }
  if (files.length + extra.length > 256) problems.push(`too many files with .github/: ${files.length + extra.length} > 256`);
  if (total + extraBytes > 8 * 1024 * 1024) problems.push(`total size with .github/ ${total + extraBytes} > 8 MiB`);
}

// SKILL.md frontmatter
const skillMd = join(skill, "SKILL.md");
let skillMdVersion = null;
if (!existsSync(skillMd)) problems.push("SKILL.md missing");
else {
  const s = readFileSync(skillMd, "utf8");
  const m = s.match(/^---\n([\s\S]*?)\n---\n/);
  if (!m) problems.push("SKILL.md has no YAML frontmatter");
  else {
    const fm = m[1];
    const get = (k) => {
      const r = fm.match(new RegExp(`^${k}:\\s*(.*)$`, "m"));
      if (!r) return undefined;
      let v = r[1].trim();
      if (v === ">" || v === "|" || v === ">-" || v === "|-") {
        const after = fm.slice(fm.indexOf(r[0]) + r[0].length).split("\n");
        const block = [];
        for (const l of after.slice(1)) {
          if (/^\S/.test(l)) break;
          block.push(l.trim());
        }
        v = block.join(" ").trim();
      }
      return v.replace(/^["']|["']$/g, "");
    };
    const name = get("name");
    const desc = get("description");
    const compat = get("compatibility");
    if (name !== "universal-profile") problems.push(`frontmatter name "${name}" must equal directory name "universal-profile"`);
    if (!desc || desc.length > 1024) problems.push(`description missing or > 1024 chars (${desc?.length})`);
    if (compat && compat.length > 500) problems.push(`compatibility > 500 chars (${compat.length})`);
    if (!/^license:\s*MIT-0/m.test(fm)) warn.push("license is not MIT-0");
    const meta = /^metadata:\n((?:[ ]+.*\n?)*)/m.exec(fm);
    skillMdVersion = (meta && /^ {2}version: "([^"]*)"$/m.exec(meta[1])?.[1]) ?? null;
  }
  const lines = s.split("\n").length;
  if (lines >= 500) problems.push(`SKILL.md has ${lines} lines (>= 500)`);
  // references linked from SKILL.md must exist and be one level deep
  for (const link of s.matchAll(/\]\((references\/[^)#]+)\)/g)) {
    const p = link[1];
    if (p.split("/").length > 2) problems.push(`reference not one level deep: ${p}`);
    if (!existsSync(join(skill, p))) problems.push(`broken reference link: ${p}`);
  }
}

// build manifest
const buildJson = join(skill, "scripts", "BUILD.json");
let buildVersion = null;
if (existsSync(buildJson)) {
  const b = JSON.parse(readFileSync(buildJson, "utf8"));
  buildVersion = b.version ?? null;
  for (const [r, m] of Object.entries(b.files)) {
    const p = join(skill, r);
    if (!existsSync(p)) problems.push(`BUILD.json lists missing file ${r}`);
    else if (createHash("sha256").update(readFileSync(p)).digest("hex") !== m.sha256) problems.push(`BUILD.json hash mismatch for ${r}`);
  }
} else problems.push("scripts/BUILD.json missing (run npm run build)");

if (!standalone) {
  // version: every copy agrees with package.json (lockfile root, SKILL.md, plugin.json, CHANGELOG, READMEs, BUILD.json, bundles)
  const { checkVersion } = await import("./version.mjs");
  for (const p of checkVersion(root)) problems.push(`version: ${p}`);
} else {
  // version: the copies inside the folder agree with SKILL.md metadata.version
  const v = skillMdVersion;
  if (!v) problems.push("version: SKILL.md metadata.version missing");
  else {
    if (buildVersion !== v) problems.push(`version: scripts/BUILD.json ${buildVersion} (SKILL.md: ${v})`);
    const plugin = join(skill, "platforms", "openai", "plugin.json");
    if (existsSync(plugin) && JSON.parse(readFileSync(plugin, "utf8")).version !== v) problems.push(`version: platforms/openai/plugin.json ${JSON.parse(readFileSync(plugin, "utf8")).version} (SKILL.md: ${v})`);
    const changelog = join(skill, "CHANGELOG.md");
    const newest = existsSync(changelog) ? /^## \[([^\]]+)\] /m.exec(readFileSync(changelog, "utf8"))?.[1] : v;
    if (newest !== v) problems.push(`version: newest CHANGELOG.md entry ${newest} (SKILL.md: ${v})`);
    for (const f of files.filter((f) => rel(f).startsWith("scripts/") && f.endsWith(".mjs"))) {
      const m = /Universal Profile Agent Skill v(\S+) /.exec(readFileSync(f, "utf8").slice(0, 2000));
      if (!m || m[1] !== v) problems.push(`version: ${rel(f)} built as v${m ? m[1] : "?"} (SKILL.md: ${v})`);
    }
  }
}

console.log(`skill files: ${files.length}, total ${(total / 1024).toFixed(0)} KiB${extraFiles ? ` (+${extraFiles} in .github/, not part of the skill)` : ""}`);
for (const w of warn) console.log(`⚠️  ${w}`);
if (problems.length) {
  for (const p of problems) console.log(`✗ ${p}`);
  process.exit(1);
}
console.log(`✓ skill package verified${standalone ? ` (${skillMdVersion})` : ""}`);

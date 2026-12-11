// Tags v<version> at the released commit and creates the GitHub release. Runs in the Release workflow's
// release-tag job, the only job that can write to the repository, after a stable (latest or next) publish.
//
//   node scripts/release-tag.mjs --stable-version <v> --sha <commit> --repo <owner/name> [--dry-run]
//
// It takes no pack job output. The version comes from packages/fiber/package.json in this checkout (the
// released commit); --stable-version is the publish job's checked version and must equal it. Order:
//   1. the tag already exists on another commit -> fail, even if a release exists;
//   2. the release already exists -> nothing to do (a re-run is safe);
//   3. otherwise create it, with notes from the CHANGELOG.md section `## <version>`, or generated notes and a
//      warning when there is no such section. A prerelease version makes a GitHub prerelease.
// --dry-run prints the command and the notes instead of running it.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** The body of the `## <version>` section (heading `## <version>` or `## <version> (<date>)`), up to the next `## `. */
export function changelogSection(text, version) {
  const heading = `## ${version}`;
  const out = [];
  let on = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("## ")) {
      if (on) break;
      on = line === heading || line.startsWith(`${heading} `);
      continue;
    }
    if (on) out.push(line);
  }
  return out.join("\n");
}

/** Runs `gh api <path>`; returns the parsed body, or null on HTTP 404. Any other failure throws. */
function ghGet(gh, path) {
  const r = gh(["api", path]);
  let body;
  try {
    body = JSON.parse(r.stdout);
  } catch {
    throw new Error(`gh api ${path} failed (status ${r.status}): ${r.stderr || r.stdout}`);
  }
  if (r.status === 0) return body;
  if (String(body?.status) === "404") return null;
  throw new Error(`gh api ${path} failed (status ${r.status}): ${body?.message ?? r.stderr}`);
}

/** The commit the tag points at (annotated tags are followed), or null if the tag does not exist. */
export function tagCommit(gh, repo, tag) {
  const ref = ghGet(gh, `repos/${repo}/git/ref/tags/${tag}`);
  if (ref === null) return null;
  if (ref.ref !== `refs/tags/${tag}`) throw new Error(`gh returned ${ref.ref} for tag ${tag}`);
  let obj = ref.object;
  for (let i = 0; i < 4 && obj?.type === "tag"; i++) {
    const t = ghGet(gh, `repos/${repo}/git/tags/${obj.sha}`);
    if (t === null) throw new Error(`annotated tag object ${obj.sha} for ${tag} is missing`);
    obj = t.object;
  }
  if (obj?.type !== "commit" || !/^[0-9a-f]{40}$/.test(obj.sha ?? "")) throw new Error(`tag ${tag} does not resolve to a commit`);
  return obj.sha;
}

/**
 * @param {{repoDir: string, stableVersion: string, sha: string, repo: string, dryRun: boolean,
 *   gh: (args: string[]) => {status: number|null, stdout: string, stderr: string},
 *   log?: (s: string) => void, warn?: (s: string) => void, notesDir?: string}} o
 * @returns {{action: "skip" | "create" | "dry-run", command?: string[]}}
 */
export function releaseTag({ repoDir, stableVersion, sha, repo, dryRun, gh, log = console.log, warn = console.log, notesDir }) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) throw new Error(`--sha is not a 40-character commit sha: ${JSON.stringify(sha)}`);
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo ?? "")) throw new Error(`--repo is not owner/name: ${JSON.stringify(repo)}`);
  const version = JSON.parse(readFileSync(join(repoDir, "packages/fiber/package.json"), "utf8")).version;
  const m = SEMVER.exec(version ?? "");
  if (!m) throw new Error(`packages/fiber/package.json version ${JSON.stringify(version)} is not semver`);
  if (version !== stableVersion) {
    throw new Error(`the publish job verified ${JSON.stringify(stableVersion)}, but the released commit is at ${version}`);
  }
  const prerelease = m[4] !== undefined;
  const tag = `v${version}`;

  const at = tagCommit(gh, repo, tag);
  if (at !== null && at !== sha) throw new Error(`tag ${tag} already points at ${at}, not the released commit ${sha}`);
  if (ghGet(gh, `repos/${repo}/releases/tags/${tag}`) !== null) {
    log(`release ${tag} already exists; nothing to do`);
    return { action: "skip" };
  }

  const notes = changelogSection(readFileSync(join(repoDir, "CHANGELOG.md"), "utf8"), version);
  let notesArgs;
  if (/\S/.test(notes)) {
    const file = join(notesDir ?? mkdtempSync(join(tmpdir(), "release-notes-")), "release-notes.md");
    writeFileSync(file, notes);
    notesArgs = ["--notes-file", file];
  } else {
    warn(`::warning::CHANGELOG.md has no '## ${version}' section; the release uses generated notes`);
    notesArgs = ["--generate-notes"];
  }
  const command = ["release", "create", tag, "--repo", repo, "--target", sha, "--title", `ThreeGPU ${version}`, ...notesArgs];
  if (prerelease) command.push("--prerelease");
  if (dryRun) {
    log(`dry run; would run: gh ${command.join(" ")}`);
    log("--- notes ---");
    log(notes);
    return { action: "dry-run", command };
  }
  const r = gh(command);
  if (r.status !== 0) throw new Error(`gh release create failed (status ${r.status}): ${r.stderr}`);
  log(`created release ${tag} at ${sha}`);
  return { action: "create", command };
}

function args(argv) {
  const o = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") o.dryRun = true;
    else if (a === "--stable-version" || a === "--sha" || a === "--repo") o[a === "--stable-version" ? "stableVersion" : a.slice(2)] = argv[++i];
    else throw new Error(`unknown argument: ${a}`);
  }
  for (const k of ["stableVersion", "sha", "repo"]) if (!o[k]) throw new Error(`missing --${k}`);
  return o;
}

function main() {
  const repoDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const gh = (a) => {
    const r = spawnSync("gh", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    if (r.error) throw r.error;
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  try {
    releaseTag({ repoDir, gh, ...args(process.argv.slice(2)) });
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

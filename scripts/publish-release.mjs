// Uploads the verified release tarballs to npm. Runs in the Release workflow's publish job, after
// scripts/verify-release-artifact.mjs passed, from the same sparse checkout of the released commit (node builtins
// only). Every npm call runs in a new empty folder, with stdin closed, the registry named and install scripts off.
//
//   node scripts/publish-release.mjs --artifact <dir> --tag <latest|next|canary> --stable-version <v or ""> [--dry-run]
//
// --stable-version is the verify step's value (empty for canary). This writes stable_version=<v> to
// $GITHUB_OUTPUT only when it is set AND at least one tarball was uploaded (or, in a dry run, went through
// `npm publish --dry-run`). When every package is already on npm, nothing was released here, so the release-tag
// job must not tag this commit.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DIST_TAGS, NPM_REGISTRY, readTarball } from "./verify-release-artifact.mjs";

/** Trusted Publishing needs npm 11.5.1 or later. */
export function npmIsNewEnough(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  if (!m) return false;
  const [a, b, c] = m.slice(1).map(Number);
  return a > 11 || (a === 11 && (b > 5 || (b === 5 && c >= 1)));
}

/**
 * @param {{artifactDir: string, tag: string, stableVersion: string, dryRun: boolean,
 *   npm: (args: string[]) => {status: number|null, stdout: string, stderr: string}, log?: (s: string) => void}} o
 * @returns {{uploaded: number, stableVersion: string}}
 */
export function publishRelease({ artifactDir, tag, stableVersion, dryRun, npm, log = console.log }) {
  if (!DIST_TAGS.includes(tag)) throw new Error(`dist-tag ${JSON.stringify(tag)} is not one of ${DIST_TAGS.join(", ")}`);
  const v = npm(["--version"]);
  if (v.status !== 0 || !npmIsNewEnough(v.stdout)) {
    throw new Error(`npm ${v.stdout.trim()} is older than 11.5.1, which Trusted Publishing needs`);
  }
  let uploaded = 0;
  const lines = readFileSync(join(artifactDir, "SHA256SUMS"), "utf8").split("\n").filter(Boolean);
  for (const line of lines) {
    const file = line.slice(66);
    const tgz = join(artifactDir, file);
    const { name, version } = JSON.parse(readTarball(readFileSync(tgz), file).manifest.toString("utf8"));
    const spec = `${name}@${version}`;
    const view = npm(["view", spec, "version", "--registry", NPM_REGISTRY]);
    if (view.status === 0 && view.stdout.trim() === version) {
      log(`${spec} is already on npm; skipping`);
      continue;
    }
    const args = ["publish", tgz, "--access", "public", "--tag", tag, "--registry", NPM_REGISTRY, "--ignore-scripts"];
    args.push(dryRun ? "--dry-run" : "--provenance");
    const r = npm(args);
    if (r.status !== 0) throw new Error(`npm publish ${spec} failed (status ${r.status}): ${r.stderr}`);
    uploaded += 1;
    log(`${dryRun ? "dry run: would publish" : "published"} ${spec} on dist-tag ${tag}`);
  }
  return { uploaded, stableVersion: stableVersion !== "" && uploaded > 0 ? stableVersion : "" };
}

function args(argv) {
  const o = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") o.dryRun = true;
    else if (a === "--artifact" && i + 1 < argv.length) o.artifactDir = resolve(argv[++i]);
    else if (a === "--tag" && i + 1 < argv.length) o.tag = argv[++i];
    else if (a === "--stable-version" && i + 1 < argv.length) o.stableVersion = argv[++i];
    else throw new Error(`unknown or incomplete argument: ${a}`);
  }
  for (const k of ["artifactDir", "tag", "stableVersion"]) if (o[k] === undefined) throw new Error(`missing ${k}`);
  return o;
}

function main() {
  const o = args(process.argv.slice(2));
  // A new empty folder: no .npmrc or package.json from anywhere else can reach npm.
  const cwd = mkdtempSync(join(tmpdir(), "npm-publish-"));
  const npm = (a) => {
    const r = spawnSync("npm", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    if (r.error) throw r.error;
    if (a[0] === "publish") process.stdout.write(r.stdout + r.stderr);
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  let r;
  try {
    r = publishRelease({ ...o, npm });
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  console.log(`${r.uploaded} tarball(s) ${o.dryRun ? "went through npm publish --dry-run" : "uploaded"}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `stable_version=${r.stableVersion}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

// Decides what the Release workflow publishes, then packs it. Runs in the pack job, which holds no npm
// credential; the publish job only uploads the tarballs this writes, after checking their sha256.
//
//   node scripts/release-plan.mjs --sha <commit> [--before <commit>] [--force-canary] [--out dist/release]
//   node scripts/release-plan.mjs --check-lockstep   (CI on pull requests: lockstep check only; no npm, no git)
//
// stable: the lockstep version is not on npm for some package -> publish exactly those, dist-tag latest
//         (next for a prerelease such as 0.2.0-alpha.1). A version bump merged to main is a release.
// canary: --force-canary (always), or the version is on npm and packages/ changed between --before and --sha
//         -> all three as 0.0.0-canary-<UTC yyyymmddHHMMSS of the commit>-<sha7>, dist-tag canary.
// skip:   otherwise (a docs or site change). Nothing is packed.
//
// Writes <out>/*.tgz, <out>/SHA256SUMS and <out>/release.json, and mode/version/dist_tag to $GITHUB_OUTPUT.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PACKAGES = [
  { name: "@threegpu/fiber", dir: "packages/fiber" },
  { name: "@threegpu/d3", dir: "packages/d3" },
  { name: "@threegpu/decoders", dir: "packages/decoders" },
];

const SECTIONS = ["dependencies", "peerDependencies", "optionalDependencies", "devDependencies"];
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

function parse(version) {
  const m = SEMVER.exec(version);
  if (!m) throw new Error(`not a semver version: "${version}"`);
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ?? null };
}

/** Compare two prerelease strings by npm's rules: numeric parts numerically, others as text. */
function comparePre(a, b) {
  const pa = a.split(".");
  const pb = b.split(".");
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if (pa[i] === undefined) return -1;
    if (pb[i] === undefined) return 1;
    const na = /^\d+$/.test(pa[i]);
    const nb = /^\d+$/.test(pb[i]);
    if (na && nb && +pa[i] !== +pb[i]) return +pa[i] - +pb[i];
    if (na !== nb) return na ? -1 : 1;
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

/** npm's caret range, for the one internal range form this repo uses. */
export function caretSatisfies(range, version) {
  if (!range.startsWith("^")) throw new Error(`not a caret range: "${range}"`);
  const lo = parse(range.slice(1));
  const v = parse(version);
  // A prerelease matches only when the range names a prerelease on the same major.minor.patch.
  if (v.pre !== null && !(lo.pre !== null && lo.major === v.major && lo.minor === v.minor && lo.patch === v.patch)) {
    return false;
  }
  const cmp = v.major - lo.major || v.minor - lo.minor || v.patch - lo.patch || (v.pre === lo.pre ? 0 : v.pre === null ? 1 : lo.pre === null ? -1 : comparePre(v.pre, lo.pre));
  if (cmp < 0) return false;
  if (lo.major > 0) return v.major === lo.major;
  if (lo.minor > 0) return v.major === 0 && v.minor === lo.minor;
  return v.major === 0 && v.minor === 0 && v.patch === lo.patch;
}

/**
 * All packages share one version, and every internal (@threegpu/*) range accepts it. Returns the version.
 * Throws with every problem listed, so a release fails before anything is packed.
 */
export function checkLockstep(pkgs) {
  const versions = new Set(pkgs.map((p) => p.version));
  if (versions.size !== 1) {
    throw new Error(`package versions differ: ${pkgs.map((p) => `${p.name}@${p.version}`).join(", ")}`);
  }
  const [version] = versions;
  parse(version);
  const internal = new Set(pkgs.map((p) => p.name));
  const problems = [];
  for (const p of pkgs) {
    for (const section of SECTIONS) {
      for (const [dep, range] of Object.entries(p.manifest[section] ?? {})) {
        if (!internal.has(dep) || range === "workspace:*") continue;
        if (!range.startsWith("^")) problems.push(`${p.name} ${section}.${dep}: unsupported internal range "${range}"`);
        else if (!caretSatisfies(range, version)) problems.push(`${p.name} ${section}.${dep} "${range}" does not include ${version}`);
      }
    }
  }
  if (problems.length) throw new Error(`internal ranges:\n  ${problems.join("\n  ")}`);
  return version;
}

/** 0.0.0 base, so no ^0.x range ever resolves to a canary. One alphanumeric identifier, so a sha like
 * 0123456 cannot become an invalid numeric identifier with a leading zero. */
export function canaryVersion(commitEpochSeconds, sha) {
  if (!/^[0-9a-f]{7,40}$/.test(sha)) throw new Error(`not a commit sha: "${sha}"`);
  const stamp = new Date(commitEpochSeconds * 1000).toISOString().replace(/[-:T]/g, "").slice(0, 14);
  return `0.0.0-canary-${stamp}-${sha.slice(0, 7)}`;
}

export function distTagFor(version) {
  return parse(version).pre === null ? "latest" : "next";
}

/** @param {{version: string, missing: string[], packagesChanged: boolean, forceCanary?: boolean, all?: string[]}} o */
export function decide({ version, missing, packagesChanged, forceCanary = false, all = PACKAGES.map((p) => p.name) }) {
  // A dispatch that asks for a canary always gets one, so the publish job can insist on the canary dist-tag.
  if (forceCanary) return { mode: "canary", distTag: "canary", publish: [...all] };
  if (missing.length) return { mode: "stable", distTag: distTagFor(version), publish: [...missing] };
  if (packagesChanged) return { mode: "canary", distTag: "canary", publish: [...all] };
  return { mode: "skip", distTag: null, publish: [] };
}

/** A copy of the manifest at `version`, with internal non-workspace ranges pinned to it exactly. */
export function withVersion(manifest, version, internalNames) {
  const out = structuredClone(manifest);
  out.version = version;
  for (const section of SECTIONS) {
    for (const dep of Object.keys(out[section] ?? {})) {
      if (internalNames.includes(dep) && out[section][dep] !== "workspace:*") out[section][dep] = version;
    }
  }
  return out;
}

/** Reads `npm view <name>@<version> version --json`. Only E404 means "not published"; any other failure throws,
 * because guessing would either republish a version or skip a release. */
export function isPublished({ status, stdout }, version) {
  let body;
  try {
    body = stdout.trim() === "" ? undefined : JSON.parse(stdout);
  } catch {
    throw new Error(`npm view printed something that is not JSON: ${stdout.slice(0, 200)}`);
  }
  if (status === 0 && body === version) return true;
  if (status !== 0 && body?.error?.code === "E404") return false;
  if (status !== 0) throw new Error(`npm view failed: ${body?.error?.code ?? "unknown"} ${body?.error?.summary ?? ""}`);
  throw new Error(`npm view returned an unexpected answer for ${version}: ${JSON.stringify(body)}`);
}

function args(argv) {
  const o = { out: "dist/release", forceCanary: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--force-canary") o.forceCanary = true;
    else if (a === "--sha" || a === "--before" || a === "--out") o[a.slice(2)] = argv[++i];
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!o.sha) throw new Error("--sha is required");
  return o;
}

function packagesChanged(repo, before, sha) {
  if (!before) return false; // manual dispatch: no previous commit to compare; use --force-canary
  if (/^0+$/.test(before)) return true; // first push of a branch
  const r = spawnSync("git", ["diff", "--quiet", before, sha, "--", "packages/"], { cwd: repo });
  if (r.status === 0) return false;
  if (r.status === 1) return true;
  throw new Error(`git diff ${before} ${sha} failed (status ${r.status}): ${r.stderr}`);
}

function readPackages(repo) {
  return PACKAGES.map((p) => {
    const manifest = JSON.parse(readFileSync(join(repo, p.dir, "package.json"), "utf8"));
    if (manifest.name !== p.name) throw new Error(`${p.dir}/package.json is ${manifest.name}, expected ${p.name}`);
    return { ...p, version: manifest.version, manifest };
  });
}

function main() {
  const repo = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === "--check-lockstep") {
    console.log(`lockstep: all packages at ${checkLockstep(readPackages(repo))}; internal ranges include it`);
    return;
  }
  const o = args(argv);
  const pkgs = readPackages(repo);
  const version = checkLockstep(pkgs);

  const missing = pkgs
    .filter((p) => {
      const r = spawnSync("npm", ["view", `${p.name}@${version}`, "version", "--json"], { encoding: "utf8" });
      return !isPublished(r, version);
    })
    .map((p) => p.name);
  const changed = packagesChanged(repo, o.before, o.sha);
  const d = decide({ version, missing, packagesChanged: changed, forceCanary: o.forceCanary });

  let releaseVersion = version;
  if (d.mode === "canary") {
    const epoch = Number(execFileSync("git", ["show", "-s", "--format=%ct", o.sha], { cwd: repo, encoding: "utf8" }).trim());
    releaseVersion = canaryVersion(epoch, o.sha);
    const names = pkgs.map((p) => p.name);
    for (const p of pkgs) {
      writeFileSync(join(repo, p.dir, "package.json"), `${JSON.stringify(withVersion(p.manifest, releaseVersion, names), null, 2)}\n`);
    }
  }

  const out = resolve(repo, o.out);
  mkdirSync(out, { recursive: true });
  const packed = [];
  for (const name of d.publish) {
    const p = pkgs.find((x) => x.name === name);
    const line = execFileSync("pnpm", ["pack", "--pack-destination", out], { cwd: join(repo, p.dir), encoding: "utf8" })
      .trim()
      .split(/\r?\n/)
      .pop();
    const file = basename(line);
    const sha256 = createHash("sha256").update(readFileSync(join(out, file))).digest("hex");
    packed.push({ name, file, sha256 });
  }
  writeFileSync(join(out, "SHA256SUMS"), packed.map((p) => `${p.sha256}  ${p.file}\n`).join(""));
  const plan = { mode: d.mode, version: releaseVersion, distTag: d.distTag, sha: o.sha, packages: packed };
  writeFileSync(join(out, "release.json"), `${JSON.stringify(plan, null, 2)}\n`);

  console.log(`release plan: ${d.mode}${d.mode === "skip" ? "" : ` ${releaseVersion} -> dist-tag ${d.distTag}`}`);
  console.log(`  lockstep version ${version}; missing on npm: ${missing.join(", ") || "none"}; packages/ changed: ${changed}`);
  for (const p of packed) console.log(`  ${p.sha256}  ${p.file}`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `mode=${d.mode}\nversion=${releaseVersion}\ndist_tag=${d.distTag ?? ""}\n`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

// Checks the release artifact before the Release workflow's publish job uploads anything to npm.
//
// The pack job runs pnpm install, so third-party code, and everything it hands over is untrusted: its job outputs
// and every file in the artifact. This script runs from a sparse checkout of the released commit (the trusted
// checkout), imports node builtins only, and fails unless every rule below holds. Node and npm read nothing from
// the artifact folder until this passes.
//
//   node scripts/verify-release-artifact.mjs --artifact <dir> --trusted <dir> --sha <GITHUB_SHA>
//     --sums-sha256 <hex> --dist-tag <latest|next|canary> --version <version> [--require-canary]
//
// --require-canary (a dispatch with canary on): fail unless the dist-tag is canary.
//
// Prints the verified tarballs, then writes stable_version=<version> to $GITHUB_OUTPUT for latest and next, and
// stable_version= (empty) for canary.
import { createHash } from "node:crypto";
import { appendFileSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, inflateRawSync } from "node:zlib";

/** The publishable packages, by folder. Their names and versions come from the trusted checkout. */
export const PACKAGE_DIRS = ["packages/fiber", "packages/d3", "packages/decoders"];
export const DIST_TAGS = ["latest", "next", "canary"];
export const NPM_REGISTRY = "https://registry.npmjs.org/";

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const SUMS_LINE = /^([0-9a-f]{64}) {2}([A-Za-z0-9][A-Za-z0-9._-]*\.tgz)$/;
const BLOCK = 512;

class Rejected extends Error {}
const fail = (msg) => {
  throw new Rejected(msg);
};

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** A NUL-terminated header string. Bytes after the first NUL must all be NUL: readers differ on what they keep. */
function headerString(h, off, len, what, where) {
  const field = h.subarray(off, off + len);
  const nul = field.indexOf(0);
  if (nul >= 0 && !field.subarray(nul).every((b) => b === 0)) fail(`${where}: tar header ${what} field has bytes after its first NUL`);
  return field.subarray(0, nul < 0 ? len : nul).toString("utf8");
}

/** A NUL- or space-terminated octal header number. Base-256 (high bit) numbers are refused. */
function headerOctal(h, off, len, what, where) {
  const s = h.subarray(off, off + len).toString("latin1").replace(/[\0 ]+$/, "").replace(/^ +/, "");
  if (!/^[0-7]+$/.test(s)) fail(`${where}: tar header ${what} is not an octal number`);
  return parseInt(s, 8);
}

/**
 * Decompresses exactly one gzip member (RFC 1952). Bytes after it, such as a second member, fail: a parser that
 * reads every member could see entries this one did not check.
 */
function gunzipOne(gz, where) {
  if (gz.length < 18 || gz[0] !== 0x1f || gz[1] !== 0x8b || gz[2] !== 8) fail(`${where}: not a gzip file`);
  const flags = gz[3];
  if (flags & 0xe0) fail(`${where}: gzip header has reserved flags set`);
  let off = 10;
  if (flags & 4) off += 2 + gz.readUInt16LE(off); // FEXTRA
  for (const bit of [8, 16]) if (flags & bit) off = gz.indexOf(0, off) + 1 || gz.length + 1; // FNAME, FCOMMENT
  if (flags & 2) off += 2; // FHCRC
  if (off + 8 > gz.length) fail(`${where}: gzip header runs past the end of the file`);
  let out;
  try {
    out = inflateRawSync(gz.subarray(off), { info: true });
  } catch (e) {
    fail(`${where}: gzip does not decompress: ${e.message}`);
  }
  const end = off + out.engine.bytesWritten + 8;
  if (end > gz.length) fail(`${where}: gzip member has no trailer`);
  if (end < gz.length) fail(`${where}: ${gz.length - end} bytes after the first gzip member`);
  const tar = out.buffer;
  if (gz.readUInt32LE(end - 8) !== crc32(tar) || gz.readUInt32LE(end - 4) !== tar.length % 2 ** 32) {
    fail(`${where}: gzip CRC32 or size does not match the data`);
  }
  return tar;
}

/**
 * Lists a .tgz's entries and returns them with package/package.json's bytes. Refuses anything but POSIX ustar
 * regular files and directories. PAX headers are refused: node-tar reads their records differently from a strict
 * parser (it splits on newlines), so a PAX value could hide a path npm would use. pnpm pack writes none.
 */
export function readTarball(gz, where) {
  const tar = gunzipOne(gz, where);
  const entries = [];
  let off = 0;
  for (;;) {
    if (off + BLOCK > tar.length) fail(`${where}: tar ends without an end-of-archive block`);
    const h = tar.subarray(off, off + BLOCK);
    if (h.every((b) => b === 0)) {
      if (!tar.subarray(off).every((b) => b === 0)) fail(`${where}: data after the end-of-archive block`);
      break;
    }
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
    if (headerOctal(h, 148, 8, "checksum", where) !== sum) fail(`${where}: tar header checksum does not match`);
    if (h.subarray(257, 265).toString("latin1") !== "ustar\u000000") fail(`${where}: tar header is not POSIX ustar`);
    const type = String.fromCharCode(h[156]);
    const size = headerOctal(h, 124, 12, "size", where);
    const dataStart = off + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) fail(`${where}: tar entry runs past the end of the archive`);
    const data = tar.subarray(dataStart, dataEnd);
    off = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    if (type === "x" || type === "g") fail(`${where}: PAX header (tar type ${JSON.stringify(type)}); PAX is not allowed`);
    // The standard ustar join, as node-tar reads a header with no PAX.
    const prefix = headerString(h, 345, 155, "prefix", where);
    const name = headerString(h, 0, 100, "name", where);
    const path = prefix ? `${prefix}/${name}` : name;
    let kind;
    if (type === "0" || type === "\0") kind = "file";
    else if (type === "5") kind = "dir";
    else fail(`${where}: ${JSON.stringify(path)} is tar type ${JSON.stringify(type)}; only files and directories are allowed`);
    if (kind === "file" && path.endsWith("/")) fail(`${where}: file ${JSON.stringify(path)} ends in "/"`);
    if (kind === "dir" && size !== 0) fail(`${where}: directory ${JSON.stringify(path)} has size ${size}, not 0`);
    entries.push({ path, kind, data });
  }

  const seen = new Set();
  let manifest = null;
  for (const { path, kind, data } of entries) {
    const q = JSON.stringify(path);
    if (path.startsWith("/")) fail(`${where}: ${q} is an absolute path`);
    if (/[\u0000-\u001f\u007f\\]/.test(path)) fail(`${where}: ${q} has a control character or backslash`);
    const parts = (kind === "dir" && path.endsWith("/") ? path.slice(0, -1) : path).split("/");
    if (parts[0] !== "package" || (kind === "file" && parts.length < 2)) fail(`${where}: ${q} is not under package/`);
    for (const part of parts) {
      if (part === "" || part === "." || part === "..") fail(`${where}: ${q} has an empty, "." or ".." path part`);
    }
    const key = parts.join("/");
    if (seen.has(key)) fail(`${where}: ${q} appears more than once`);
    seen.add(key);
    if (key === "package/package.json") {
      if (kind !== "file") fail(`${where}: package/package.json is not a file`);
      manifest = data;
    }
  }
  if (!manifest) fail(`${where}: no package/package.json`);
  return { entries: entries.map((e) => e.path), manifest };
}

/** Name and version of each package in the trusted checkout. */
export function readTrusted(trustedDir) {
  return PACKAGE_DIRS.map((dir) => {
    const m = JSON.parse(readFileSync(join(trustedDir, dir, "package.json"), "utf8"));
    if (typeof m.name !== "string" || typeof m.version !== "string") fail(`trusted ${dir}/package.json has no name or version`);
    return { name: m.name, version: m.version };
  });
}

/**
 * @param {{artifactDir: string, trustedDir: string, sha: string, sumsSha256: string, distTag: string, version: string,
 *   requireCanary?: boolean}} o
 * @returns {{packages: {file: string, name: string, version: string, sha256: string}[], stableVersion: string}}
 */
export function verifyReleaseArtifact({ artifactDir, trustedDir, sha, sumsSha256, distTag, version, requireCanary = false }) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) fail(`--sha is not a 40-character commit sha: ${JSON.stringify(sha)}`);
  if (!DIST_TAGS.includes(distTag)) fail(`dist-tag ${JSON.stringify(distTag)} is not one of ${DIST_TAGS.join(", ")}`);
  if (requireCanary && distTag !== "canary") fail(`canary was requested, but the dist-tag is ${JSON.stringify(distTag)}`);
  if (typeof version !== "string" || !SEMVER.test(version)) fail(`claimed version ${JSON.stringify(version)} is not semver`);

  const trusted = readTrusted(trustedDir);
  if (distTag === "canary") {
    const re = new RegExp(`^0\\.0\\.0-canary-\\d{14}-${sha.slice(0, 7)}$`);
    if (!re.test(version)) fail(`canary version ${version} is not 0.0.0-canary-<14 digits>-${sha.slice(0, 7)}`);
  } else {
    const pre = SEMVER.exec(version)[4] !== undefined;
    if (distTag === "latest" && pre) fail(`dist-tag latest with prerelease version ${version}`);
    if (distTag === "next" && !pre) fail(`dist-tag next with non-prerelease version ${version}`);
  }

  // The artifact's file set: SHA256SUMS, the tarballs it lists, and release.json (never read). Nothing else.
  const sumsPath = join(artifactDir, "SHA256SUMS");
  const present = readdirSync(artifactDir);
  for (const f of present) {
    if (!lstatSync(join(artifactDir, f)).isFile()) fail(`artifact entry ${JSON.stringify(f)} is not a regular file`);
  }
  if (!present.includes("SHA256SUMS")) fail("artifact has no SHA256SUMS");
  const sumsBuf = readFileSync(sumsPath);
  if (!/^[0-9a-f]{64}$/.test(sumsSha256 ?? "")) fail(`pack job's SHA256SUMS hash is not a sha256: ${JSON.stringify(sumsSha256)}`);
  if (sha256(sumsBuf) !== sumsSha256) fail("SHA256SUMS does not match the pack job's hash");
  const text = sumsBuf.toString("utf8");
  if (text === "" || !text.endsWith("\n")) fail("SHA256SUMS lists no tarballs or does not end in a newline");
  const listed = text
    .slice(0, -1)
    .split("\n")
    .map((line) => {
      const m = SUMS_LINE.exec(line);
      if (!m) fail(`SHA256SUMS line is malformed: ${JSON.stringify(line)}`);
      return { sha256: m[1], file: m[2] };
    });
  const files = listed.map((l) => l.file);
  if (new Set(files).size !== files.length) fail("SHA256SUMS lists a tarball more than once");
  const allowed = new Set(["SHA256SUMS", "release.json", ...files]);
  for (const f of present) if (!allowed.has(f)) fail(`artifact has an unexpected file: ${JSON.stringify(f)}`);
  for (const f of files) if (!present.includes(f)) fail(`SHA256SUMS lists ${f}, which is not in the artifact`);

  const names = new Set();
  const packages = [];
  for (const { sha256: want, file } of listed) {
    const gz = readFileSync(join(artifactDir, file));
    if (sha256(gz) !== want) fail(`${file} does not match its SHA256SUMS line`);
    const { manifest: raw } = readTarball(gz, file);
    let m;
    try {
      m = JSON.parse(raw.toString("utf8"));
    } catch {
      fail(`${file}: package/package.json is not JSON`);
    }
    if (m === null || typeof m !== "object" || Array.isArray(m)) fail(`${file}: package/package.json is not an object`);
    const t = trusted.find((p) => p.name === m.name);
    if (!t) fail(`${file}: package name ${JSON.stringify(m.name)} is not one of ${trusted.map((p) => p.name).join(", ")}`);
    if (names.has(m.name)) fail(`${file}: ${m.name} appears in more than one tarball`);
    names.add(m.name);
    if ("publishConfig" in m) {
      const pc = m.publishConfig;
      const ok = pc !== null && typeof pc === "object" && !Array.isArray(pc) && Object.keys(pc).length === 1 && pc.registry === NPM_REGISTRY;
      if (!ok) fail(`${file}: publishConfig must be absent or exactly {"registry":"${NPM_REGISTRY}"}: ${JSON.stringify(pc)}`);
    }
    if (m.version !== version) fail(`${file}: ${m.name}@${m.version} is not the claimed version ${version}`);
    if (distTag !== "canary" && m.version !== t.version) {
      fail(`${file}: ${m.name}@${m.version} is not the version at the released commit (${t.version})`);
    }
    packages.push({ file, name: m.name, version: m.version, sha256: want });
  }
  return { packages, stableVersion: distTag === "canary" ? "" : version };
}

function args(argv) {
  const keys = { "--artifact": "artifactDir", "--trusted": "trustedDir", "--sha": "sha", "--sums-sha256": "sumsSha256", "--dist-tag": "distTag", "--version": "version" };
  const o = { requireCanary: false };
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === "--require-canary") {
      o.requireCanary = true;
      i -= 1;
      continue;
    }
    if (!(argv[i] in keys) || i + 1 >= argv.length) throw new Error(`usage: unknown or incomplete argument ${argv[i]}`);
    o[keys[argv[i]]] = argv[i + 1];
  }
  for (const k of Object.values(keys)) if (o[k] === undefined) throw new Error(`usage: missing --${k}`);
  o.artifactDir = resolve(o.artifactDir);
  o.trustedDir = resolve(o.trustedDir);
  return o;
}

function main() {
  const o = args(process.argv.slice(2));
  let r;
  try {
    r = verifyReleaseArtifact(o);
  } catch (e) {
    console.error(`release artifact rejected: ${e.message}`);
    process.exit(1);
  }
  console.log(`release artifact verified: ${r.packages.length} tarball(s), dist-tag ${o.distTag}`);
  for (const p of r.packages) console.log(`  ${p.sha256}  ${p.file}  ${p.name}@${p.version}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `stable_version=${r.stableVersion}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

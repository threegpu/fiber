// Tests for scripts/verify-release-artifact.mjs: one failing case per rule, each checked by its message, and
// happy paths. Builds crafted tarballs in a temp folder.
// Run: node --test scripts/verify-release-artifact.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { gzipSync } from "node:zlib";
import { readTarball, verifyReleaseArtifact } from "./verify-release-artifact.mjs";

const SHA = "27aab6c0123456789abcdef0123456789abcdef0";
const CANARY = "0.0.0-canary-20261211040622-27aab6c";
const NAMES = ["@threegpu/fiber", "@threegpu/d3", "@threegpu/decoders"];
const root = mkdtempSync(join(tmpdir(), "verify-release-artifact-test-"));
after(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const fresh = (name) => {
  const d = join(root, `${n++}-${name}`);
  mkdirSync(d, { recursive: true });
  return d;
};
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

// ---- a minimal POSIX ustar writer, so every header field can be crafted ----
function octal(n, len) {
  return `${n.toString(8).padStart(len - 1, "0")}\0`;
}
/** @param {{path: string, type?: string, data?: Buffer|string, prefix?: string, magic?: string, badSum?: boolean}} e */
function header({ path, type = "0", data = "", prefix = "", magic = "ustar\u000000", badSum = false }) {
  const body = Buffer.from(data);
  const h = Buffer.alloc(512);
  h.write(path, 0, 100, "utf8");
  h.write(octal(0o644, 8), 100, "latin1");
  h.write(octal(0, 8), 108, "latin1");
  h.write(octal(0, 8), 116, "latin1");
  h.write(octal(body.length, 12), 124, "latin1");
  h.write(octal(0, 12), 136, "latin1");
  h.write(type, 156, 1, "latin1");
  h.write(magic, 257, 8, "latin1");
  h.write(prefix, 345, 155, "utf8");
  h.fill(0x20, 148, 156);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${(sum + (badSum ? 1 : 0)).toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  const pad = Buffer.alloc((512 - (body.length % 512)) % 512);
  return Buffer.concat([h, body, pad]);
}
function paxRecord(key, value) {
  const kv = ` ${key}=${value}\n`;
  const body = Buffer.byteLength(kv);
  let len = body + 1;
  while (String(len).length + body !== len) len = String(len).length + body;
  return `${len}${kv}`;
}
function tgz(entries, trailer = Buffer.alloc(1024)) {
  return gzipSync(Buffer.concat([...entries.map(header), trailer]));
}
const manifest = (name, version, extra = {}) => JSON.stringify({ name, version, ...extra });
const pkgEntries = (name, version, extra) => [
  { path: "package/package.json", data: manifest(name, version, extra) },
  { path: "package/index.js", data: "export {};\n" },
];

// ---- a trusted checkout and an artifact folder ----
function trustedCheckout(version = "0.1.0") {
  const d = fresh("trusted");
  for (const [dir, name] of [["fiber", NAMES[0]], ["d3", NAMES[1]], ["decoders", NAMES[2]]]) {
    mkdirSync(join(d, "packages", dir), { recursive: true });
    writeFileSync(join(d, "packages", dir, "package.json"), manifest(name, version));
  }
  return d;
}
/** Writes tarballs {file: Buffer} and a matching SHA256SUMS; returns the dir and the SHA256SUMS hash. */
function artifact(tarballs, { sums, extra = {} } = {}) {
  const d = fresh("artifact");
  for (const [file, buf] of Object.entries(tarballs)) writeFileSync(join(d, file), buf);
  const text = sums ?? Object.entries(tarballs).map(([file, buf]) => `${sha256(buf)}  ${file}\n`).join("");
  writeFileSync(join(d, "SHA256SUMS"), text);
  for (const [file, body] of Object.entries(extra)) writeFileSync(join(d, file), body);
  return { dir: d, sumsSha256: sha256(Buffer.from(text)) };
}
function canaryTarballs(version = CANARY) {
  return {
    "threegpu-fiber.tgz": tgz(pkgEntries(NAMES[0], version)),
    "threegpu-d3.tgz": tgz(pkgEntries(NAMES[1], version)),
    "threegpu-decoders.tgz": tgz(pkgEntries(NAMES[2], version, { publishConfig: { registry: "https://registry.npmjs.org/" } })),
  };
}
function run(a, { distTag = "canary", version = CANARY, trusted = trustedCheckout(), sha = SHA, sumsSha256, requireCanary = false } = {}) {
  return verifyReleaseArtifact({ artifactDir: a.dir, trustedDir: trusted, sha, sumsSha256: sumsSha256 ?? a.sumsSha256, distTag, version, requireCanary });
}
/** One tarball for fiber at CANARY, built from the given entries, run as a canary. */
const runEntries = (entries, trailer) => run(artifact({ "x.tgz": tgz(entries, trailer) }));
const fiberJson = { path: "package/package.json", data: manifest(NAMES[0], CANARY) };

// ---- happy paths ----
test("happy: a canary of all three, with release.json present (never read), passes", () => {
  const r = run(artifact(canaryTarballs(), { extra: { "release.json": "not even json" } }));
  assert.deepEqual(r.packages.map((p) => p.name), NAMES);
  assert.equal(r.stableVersion, "");
});

test("happy: latest for a subset at the trusted version passes and returns stable_version", () => {
  const a = artifact({ "d.tgz": tgz(pkgEntries(NAMES[2], "0.1.0")) });
  assert.equal(run(a, { distTag: "latest", version: "0.1.0" }).stableVersion, "0.1.0");
});

test("happy: next for a prerelease at the trusted version passes", () => {
  const a = artifact({ "f.tgz": tgz(pkgEntries(NAMES[0], "0.2.0-alpha.1")) });
  assert.equal(run(a, { distTag: "next", version: "0.2.0-alpha.1", trusted: trustedCheckout("0.2.0-alpha.1") }).stableVersion, "0.2.0-alpha.1");
});

test("happy: directory entries and a ustar prefix inside package/ are read", () => {
  const r = runEntries([{ path: "package/", type: "5" }, { path: "index.js", prefix: "package/lib", data: "1" }, fiberJson]);
  assert.equal(r.packages.length, 1);
});

test("happy: a ustar prefix is joined to the name with one slash", () => {
  const { entries } = readTarball(tgz([{ path: "index.js", prefix: "package/lib" }, { path: "package/short" }, fiberJson]), "t");
  assert.deepEqual(entries, ["package/lib/index.js", "package/short", "package/package.json"]);
});

// ---- artifact file set ----
test("file set: a hidden file such as .npmrc fails", () => {
  assert.throws(() => run(artifact(canaryTarballs(), { extra: { ".npmrc": "registry=https://evil.example/\n" } })), /unexpected file: "\.npmrc"/);
});

test("file set: a tarball not listed in SHA256SUMS fails", () => {
  const t = canaryTarballs();
  const sums = `${sha256(t["threegpu-fiber.tgz"])}  threegpu-fiber.tgz\n`;
  assert.throws(() => run(artifact(t, { sums })), /unexpected file: "threegpu-d3\.tgz"/);
});

test("file set: a directory fails", () => {
  const a = artifact(canaryTarballs());
  mkdirSync(join(a.dir, "sub"));
  assert.throws(() => run(a), /"sub" is not a regular file/);
});

test("file set: a symlink fails", () => {
  const a = artifact(canaryTarballs());
  symlinkSync("SHA256SUMS", join(a.dir, "link.tgz"));
  assert.throws(() => run(a), /"link\.tgz" is not a regular file/);
});

test("file set: a listed tarball that is missing fails", () => {
  const t = canaryTarballs();
  const sums = `${sha256(t["threegpu-fiber.tgz"])}  threegpu-fiber.tgz\n${"0".repeat(64)}  gone.tgz\n`;
  assert.throws(() => run(artifact({ "threegpu-fiber.tgz": t["threegpu-fiber.tgz"] }, { sums })), /lists gone\.tgz, which is not in the artifact/);
});

test("file set: no SHA256SUMS fails", () => {
  const a = artifact(canaryTarballs());
  rmSync(join(a.dir, "SHA256SUMS"));
  assert.throws(() => run(a), /no SHA256SUMS/);
});

// ---- hashes and SHA256SUMS ----
test("sums: SHA256SUMS that does not match the pack job's hash fails", () => {
  assert.throws(() => run(artifact(canaryTarballs()), { sumsSha256: "a".repeat(64) }), /does not match the pack job's hash/);
});

test("sums: a pack job hash that is not a sha256 fails", () => {
  assert.throws(() => run(artifact(canaryTarballs()), { sumsSha256: "" }), /hash is not a sha256/);
});

test("sums: a tarball that does not match its line fails", () => {
  const t = canaryTarballs();
  const sums = `${"b".repeat(64)}  threegpu-fiber.tgz\n`;
  assert.throws(() => run(artifact({ "threegpu-fiber.tgz": t["threegpu-fiber.tgz"] }, { sums })), /threegpu-fiber\.tgz does not match its SHA256SUMS line/);
});

test("sums: an empty SHA256SUMS fails", () => {
  assert.throws(() => run(artifact({}, { sums: "" })), /lists no tarballs/);
});

test("sums: a malformed line (path in the name) fails", () => {
  assert.throws(() => run(artifact({}, { sums: `${"c".repeat(64)}  ../x.tgz\n` })), /line is malformed/);
});

test("sums: a tarball listed twice fails", () => {
  const t = canaryTarballs();
  const line = `${sha256(t["threegpu-fiber.tgz"])}  threegpu-fiber.tgz\n`;
  assert.throws(() => run(artifact({ "threegpu-fiber.tgz": t["threegpu-fiber.tgz"] }, { sums: line + line })), /more than once/);
});

// ---- tar entries ----
test("tar: an entry outside package/ fails", () => {
  assert.throws(() => runEntries([fiberJson, { path: "other/x.js" }]), /"other\/x\.js" is not under package\//);
});

test("tar: a .. path part fails", () => {
  assert.throws(() => runEntries([fiberJson, { path: "package/../x.js" }]), /has an empty, "\." or "\.\." path part/);
});

test("tar: a . path part fails", () => {
  assert.throws(() => runEntries([fiberJson, { path: "package/./x.js" }]), /has an empty, "\." or "\.\." path part/);
});

test("tar: an empty (//) path part fails", () => {
  assert.throws(() => runEntries([fiberJson, { path: "package//x.js" }]), /has an empty, "\." or "\.\." path part/);
});

test("tar: an absolute path fails", () => {
  assert.throws(() => runEntries([fiberJson, { path: "/package/x.js" }]), /is an absolute path/);
});

test("tar: a backslash or control character in a path fails", () => {
  assert.throws(() => runEntries([fiberJson, { path: "package\\x.js" }]), /control character or backslash/);
});

test("tar: a symlink fails", () => {
  assert.throws(() => runEntries([fiberJson, { path: "package/l", type: "2" }]), /tar type "2"; only files and directories/);
});

test("tar: a hard link fails", () => {
  assert.throws(() => runEntries([fiberJson, { path: "package/l", type: "1" }]), /tar type "1"/);
});

test("tar: a device fails", () => {
  assert.throws(() => runEntries([fiberJson, { path: "package/dev", type: "3" }]), /tar type "3"/);
});

test("tar: a GNU long-name entry fails", () => {
  assert.throws(() => runEntries([{ path: "././@LongLink", type: "L", data: "package/x" }, fiberJson]), /tar type "L"/);
});

test("tar: a PAX global header (type g) fails", () => {
  assert.throws(() => runEntries([{ path: "g", type: "g", data: paxRecord("comment", "x") }, fiberJson]), /PAX header \(tar type "g"\); PAX is not allowed/);
});

test("tar: a PAX extended header (type x) fails, even with harmless metadata", () => {
  assert.throws(() => runEntries([{ path: "P", type: "x", data: paxRecord("mtime", "1") }, fiberJson]), /PAX header \(tar type "x"\); PAX is not allowed/);
});

test("tar: a PAX value with an embedded newline that smuggles path=package/package.json fails", () => {
  // node-tar splits PAX records on newlines, so it would read the second line as its own path record.
  const smuggle = paxRecord("comment", "x\n30 path=package/package.json");
  const second = { path: "package/readme.md", data: manifest("@evil/pkg", CANARY) };
  assert.throws(() => runEntries([fiberJson, { path: "P", type: "x", data: smuggle }, second]), /PAX header \(tar type "x"\); PAX is not allowed/);
});

test("tar: a duplicate entry fails", () => {
  assert.throws(() => runEntries([fiberJson, { path: "package/a.js" }, { path: "package/a.js" }]), /"package\/a\.js" appears more than once/);
});

test("tar: a second package/package.json fails (as a duplicate)", () => {
  assert.throws(() => runEntries([fiberJson, { ...fiberJson, data: manifest(NAMES[1], CANARY) }]), /"package\/package\.json" appears more than once/);
});

test("tar: no package/package.json fails", () => {
  assert.throws(() => runEntries([{ path: "package/index.js" }]), /no package\/package\.json/);
});

test("tar: a prefix and name that join to a second package/package.json fail as a duplicate", () => {
  assert.throws(
    () => runEntries([fiberJson, { path: "package.json", prefix: "package", data: manifest("@evil/pkg", CANARY) }]),
    /"package\/package\.json" appears more than once/,
  );
});

test("tar: a ustar prefix is applied, so a prefix outside package/ fails", () => {
  assert.throws(() => runEntries([fiberJson, { path: "x.js", prefix: "elsewhere" }]), /"elsewhere\/x\.js" is not under package\//);
});

test("tar: a bad header checksum fails", () => {
  assert.throws(() => runEntries([{ ...fiberJson, badSum: true }]), /checksum does not match/);
});

test("tar: a header that is not POSIX ustar fails", () => {
  assert.throws(() => runEntries([{ ...fiberJson, magic: "ustar  \0" }]), /not POSIX ustar/);
});

test("tar: data after the end-of-archive block fails", () => {
  const trailer = Buffer.concat([Buffer.alloc(512), header({ path: "package/hidden.js", data: "x" }), Buffer.alloc(1024)]);
  assert.throws(() => runEntries([fiberJson], trailer), /data after the end-of-archive block/);
});

test("gzip: a second gzip member fails", () => {
  const two = Buffer.concat([tgz([fiberJson]), gzipSync(Buffer.alloc(1024))]);
  assert.throws(() => run(artifact({ "x.tgz": two })), /bytes after the first gzip member/);
});

test("gzip: trailing bytes after the gzip member fail", () => {
  const trailing = Buffer.concat([tgz([fiberJson]), Buffer.from("junk")]);
  assert.throws(() => run(artifact({ "x.tgz": trailing })), /4 bytes after the first gzip member/);
});

test("gzip: a corrupt gzip trailer (CRC) fails", () => {
  const bad = Buffer.from(tgz([fiberJson]));
  bad[bad.length - 8] ^= 0xff;
  assert.throws(() => run(artifact({ "x.tgz": bad })), /gzip CRC32 or size does not match/);
});

test("gzip: member A, member B, then A's 8-byte trailer as the last bytes fails on the bytes after A", () => {
  const a = tgz([fiberJson]);
  const b = gzipSync(Buffer.alloc(1024));
  const shaped = Buffer.concat([a, b, a.subarray(a.length - 8)]);
  assert.throws(() => run(artifact({ "x.tgz": shaped })), new RegExp(`${b.length + 8} bytes after the first gzip member`));
});

test("tar: a byte after the first NUL in the name field fails", () => {
  // node-tar cuts the name at its first NUL; a later "\n/" would still be hidden from a /s regex but not from it.
  assert.throws(() => runEntries([fiberJson, { path: "package/x.js\u0000\n/" }]), /tar header name field has bytes after its first NUL/);
});

test("tar: a byte after the first NUL in the prefix field fails", () => {
  assert.throws(() => runEntries([fiberJson, { path: "x.js", prefix: "package\u0000evil" }]), /tar header prefix field has bytes after its first NUL/);
});

test("tar: a regular file whose path ends in / fails", () => {
  assert.throws(() => runEntries([fiberJson, { path: "package/x/" }]), /file "package\/x\/" ends in "\/"/);
});

test("tar: a NUL-typeflag (old-style) file whose path ends in / fails", () => {
  assert.throws(() => runEntries([fiberJson, { path: "package/x/", type: "\0" }]), /file "package\/x\/" ends in "\/"/);
});

test("tar: a directory with data fails", () => {
  assert.throws(() => runEntries([fiberJson, { path: "package/d/", type: "5", data: "x" }]), /directory "package\/d\/" has size 1, not 0/);
});

test("require-canary: a canary dispatch that receives latest fails", () => {
  const a = artifact({ "d.tgz": tgz(pkgEntries(NAMES[2], "0.1.0")) });
  assert.throws(() => run(a, { distTag: "latest", version: "0.1.0", requireCanary: true }), /canary was requested, but the dist-tag is "latest"/);
});

test("require-canary: a canary dispatch that receives canary passes", () => {
  assert.equal(run(artifact(canaryTarballs()), { requireCanary: true }).stableVersion, "");
});

test("tar: a file that is not gzip fails", () => {
  const raw = Buffer.concat([header(fiberJson), Buffer.alloc(1024)]);
  assert.throws(() => run(artifact({ "x.tgz": raw })), /not a gzip file/);
});

// ---- manifest ----
test("manifest: a name not in the trusted checkout fails", () => {
  assert.throws(() => run(artifact({ "x.tgz": tgz(pkgEntries("@evil/pkg", CANARY)) })), /package name "@evil\/pkg" is not one of/);
});

test("manifest: the same name in two tarballs fails", () => {
  const a = artifact({ "a.tgz": tgz(pkgEntries(NAMES[0], CANARY)), "b.tgz": tgz([...pkgEntries(NAMES[0], CANARY), { path: "package/b" }]) });
  assert.throws(() => run(a), /@threegpu\/fiber appears in more than one tarball/);
});

test("manifest: publishConfig with another registry fails", () => {
  const a = artifact({ "x.tgz": tgz(pkgEntries(NAMES[0], CANARY, { publishConfig: { registry: "https://evil.example/" } })) });
  assert.throws(() => run(a), /publishConfig must be absent or exactly/);
});

test("manifest: publishConfig with an extra key (tag, provenance) fails", () => {
  const pc = { registry: "https://registry.npmjs.org/", tag: "latest" };
  assert.throws(() => run(artifact({ "x.tgz": tgz(pkgEntries(NAMES[0], CANARY, { publishConfig: pc })) })), /publishConfig must be absent or exactly/);
});

test("manifest: a version other than the claimed one fails", () => {
  const other = "0.0.0-canary-20261211040623-27aab6c";
  assert.throws(() => run(artifact({ "x.tgz": tgz(pkgEntries(NAMES[0], other)) })), /is not the claimed version 0\.0\.0-canary-20261211040622-27aab6c/);
});

// ---- dist-tag and version ----
test("tag: a dist-tag outside latest/next/canary fails", () => {
  assert.throws(() => run(artifact(canaryTarballs()), { distTag: "beta" }), /dist-tag "beta" is not one of latest, next, canary/);
});

test("tag: latest with a version other than the trusted one fails", () => {
  const a = artifact({ "f.tgz": tgz(pkgEntries(NAMES[0], "9.9.9")) });
  assert.throws(() => run(a, { distTag: "latest", version: "9.9.9" }), /not the version at the released commit \(0\.1\.0\)/);
});

test("tag: latest with a prerelease fails", () => {
  const a = artifact({ "f.tgz": tgz(pkgEntries(NAMES[0], "0.2.0-alpha.1")) });
  assert.throws(() => run(a, { distTag: "latest", version: "0.2.0-alpha.1", trusted: trustedCheckout("0.2.0-alpha.1") }), /dist-tag latest with prerelease/);
});

test("tag: next with a non-prerelease fails", () => {
  const a = artifact({ "f.tgz": tgz(pkgEntries(NAMES[0], "0.1.0")) });
  assert.throws(() => run(a, { distTag: "next", version: "0.1.0" }), /dist-tag next with non-prerelease/);
});

test("tag: a canary for another commit fails", () => {
  const v = "0.0.0-canary-20261211040622-1234567";
  assert.throws(() => run(artifact(canaryTarballs(v)), { version: v }), /is not 0\.0\.0-canary-<14 digits>-27aab6c/);
});

test("tag: canary with a stable version (e.g. 9.9.9 on the canary tag) fails", () => {
  assert.throws(() => run(artifact(canaryTarballs("9.9.9")), { version: "9.9.9" }), /canary version 9\.9\.9 is not/);
});

test("tag: a sha that is not 40 hex characters fails", () => {
  assert.throws(() => run(artifact(canaryTarballs()), { sha: "27aab6c" }), /not a 40-character commit sha/);
});

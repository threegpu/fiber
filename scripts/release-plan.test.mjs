// Tests for scripts/release-plan.mjs: the pure decisions the Release workflow's pack job makes.
// Run: node --test scripts/release-plan.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  canaryVersion,
  caretSatisfies,
  checkLockstep,
  decide,
  distTagFor,
  isPublished,
  withVersion,
} from "./release-plan.mjs";

const pkg = (name, version, extra = {}) => ({ name, version, manifest: { name, version, ...extra } });
const three = (v, d3Extra = {}) => [
  pkg("@threegpu/fiber", v),
  pkg("@threegpu/d3", v, d3Extra),
  pkg("@threegpu/decoders", v),
];

test("lockstep: equal versions and a satisfied internal peer pass, and return the version", () => {
  assert.equal(checkLockstep(three("0.1.0", { peerDependencies: { "@threegpu/fiber": "^0.1.0" } })), "0.1.0");
  assert.equal(checkLockstep(three("0.1.3", { peerDependencies: { "@threegpu/fiber": "^0.1.0" } })), "0.1.3");
});

test("lockstep: a version that differs fails and names every package and version", () => {
  const pkgs = three("0.1.0");
  pkgs[2] = pkg("@threegpu/decoders", "0.1.1");
  assert.throws(() => checkLockstep(pkgs), /versions differ.*@threegpu\/decoders@0\.1\.1/s);
});

test("lockstep: an internal range the release version does not satisfy fails", () => {
  const pkgs = three("0.2.0", { peerDependencies: { "@threegpu/fiber": "^0.1.0" } });
  assert.throws(() => checkLockstep(pkgs), /@threegpu\/d3 peerDependencies\.@threegpu\/fiber "\^0\.1\.0" does not include 0\.2\.0/);
});

test("lockstep: workspace:* passes; any other internal range form fails loudly", () => {
  assert.equal(checkLockstep(three("0.1.0", { dependencies: { "@threegpu/fiber": "workspace:*" } })), "0.1.0");
  assert.throws(
    () => checkLockstep(three("0.1.0", { peerDependencies: { "@threegpu/fiber": ">=0.1.0" } })),
    /unsupported internal range ">=0\.1\.0"/,
  );
});

test("lockstep: external dependencies are not checked", () => {
  assert.equal(checkLockstep(three("0.1.0", { peerDependencies: { three: ">=0.185" } })), "0.1.0");
});

test("caretSatisfies follows npm's caret rules for 0.x and 1.x+", () => {
  assert.equal(caretSatisfies("^0.1.0", "0.1.0"), true);
  assert.equal(caretSatisfies("^0.1.0", "0.1.9"), true);
  assert.equal(caretSatisfies("^0.1.2", "0.1.1"), false);
  assert.equal(caretSatisfies("^0.1.0", "0.2.0"), false);
  assert.equal(caretSatisfies("^0.0.3", "0.0.4"), false);
  assert.equal(caretSatisfies("^1.2.0", "1.9.0"), true);
  assert.equal(caretSatisfies("^1.2.0", "2.0.0"), false);
  // A prerelease only satisfies a caret range on the same major.minor.patch, as in npm.
  assert.equal(caretSatisfies("^0.1.0", "0.2.0-alpha.1"), false);
  assert.equal(caretSatisfies("^0.2.0-alpha.0", "0.2.0-alpha.1"), true);
});

test("caretSatisfies compares prerelease identifiers by npm's rules, not as plain strings", () => {
  // Numeric identifiers compare as numbers: alpha.10 is after alpha.2 (a string compare puts "10" first).
  assert.equal(caretSatisfies("^0.2.0-alpha.2", "0.2.0-alpha.10"), true);
  assert.equal(caretSatisfies("^0.2.0-alpha.10", "0.2.0-alpha.2"), false);
  // A numeric identifier is lower than a text one.
  assert.equal(caretSatisfies("^0.2.0-alpha.1", "0.2.0-alpha.beta"), true);
  assert.equal(caretSatisfies("^0.2.0-alpha.beta", "0.2.0-alpha.1"), false);
  // With an equal prefix, the shorter prerelease is lower.
  assert.equal(caretSatisfies("^0.2.0-alpha", "0.2.0-alpha.1"), true);
  assert.equal(caretSatisfies("^0.2.0-alpha.1", "0.2.0-alpha"), false);
});

test("canaryVersion: 0.0.0 base, UTC commit time to the second, 7-char sha", () => {
  // 2026-12-11T04:06:22Z
  assert.equal(canaryVersion(1796961982, "27aab6c0123456789"), "0.0.0-canary-20261211040622-27aab6c");
});

test("canaryVersion: an all-digit sha with a leading zero is still valid semver (one alphanumeric identifier)", () => {
  const v = canaryVersion(1796961982, "0123456abc");
  assert.equal(v, "0.0.0-canary-20261211040622-0123456");
  assert.match(v, /^0\.0\.0-[0-9A-Za-z-]+$/);
});

test("canaryVersion rejects a sha that is not hex", () => {
  assert.throws(() => canaryVersion(1796961982, "main"), /sha/);
});

test("distTagFor: release versions go to latest, prereleases to next", () => {
  assert.equal(distTagFor("0.1.0"), "latest");
  assert.equal(distTagFor("0.2.0-alpha.1"), "next");
});

test("decide: a version missing from npm is a stable release of exactly the missing packages", () => {
  const d = decide({ version: "0.2.0", missing: ["@threegpu/fiber", "@threegpu/d3", "@threegpu/decoders"], packagesChanged: false });
  assert.deepEqual(d, { mode: "stable", distTag: "latest", publish: ["@threegpu/fiber", "@threegpu/d3", "@threegpu/decoders"] });
});

test("decide: a half-finished stable release publishes only what is still missing", () => {
  const d = decide({ version: "0.2.0", missing: ["@threegpu/decoders"], packagesChanged: true });
  assert.deepEqual(d, { mode: "stable", distTag: "latest", publish: ["@threegpu/decoders"] });
});

test("decide: a prerelease version is stable mode on dist-tag next", () => {
  const d = decide({ version: "0.2.0-alpha.1", missing: ["@threegpu/fiber"], packagesChanged: false });
  assert.equal(d.distTag, "next");
});

test("decide: published version + packages changed = canary of all three", () => {
  const d = decide({ version: "0.1.0", missing: [], packagesChanged: true, all: ["a", "b", "c"] });
  assert.deepEqual(d, { mode: "canary", distTag: "canary", publish: ["a", "b", "c"] });
});

test("decide: published version + only docs/site changed = skip", () => {
  assert.deepEqual(decide({ version: "0.1.0", missing: [], packagesChanged: false, all: ["a"] }), { mode: "skip", distTag: null, publish: [] });
});

test("decide: forceCanary always makes a canary, even when the version is missing from npm", () => {
  const d = decide({ version: "0.2.0", missing: ["@threegpu/fiber"], packagesChanged: false, forceCanary: true, all: ["a", "b"] });
  assert.deepEqual(d, { mode: "canary", distTag: "canary", publish: ["a", "b"] });
});

test("decide: forceCanary makes a canary with no package change (manual dispatch)", () => {
  assert.equal(decide({ version: "0.1.0", missing: [], packagesChanged: false, forceCanary: true, all: ["a"] }).mode, "canary");
});

test("withVersion sets the version and pins internal deps exactly, leaving external ones alone", () => {
  const m = { name: "@threegpu/d3", version: "0.1.0", peerDependencies: { "@threegpu/fiber": "^0.1.0", three: ">=0.185" } };
  const out = withVersion(m, "0.0.0-canary-20261211040622-27aab6c", ["@threegpu/fiber", "@threegpu/d3"]);
  assert.equal(out.version, "0.0.0-canary-20261211040622-27aab6c");
  assert.equal(out.peerDependencies["@threegpu/fiber"], "0.0.0-canary-20261211040622-27aab6c");
  assert.equal(out.peerDependencies.three, ">=0.185");
  assert.equal(m.version, "0.1.0", "input is not mutated");
});

test("withVersion keeps workspace:* (pnpm pack rewrites it to the packed version)", () => {
  const m = { name: "x", version: "0.1.0", dependencies: { "@threegpu/fiber": "workspace:*" } };
  assert.equal(withVersion(m, "0.0.0-canary-1-abcdef0", ["@threegpu/fiber"]).dependencies["@threegpu/fiber"], "workspace:*");
});

test("isPublished: the version printed means published; E404 means not; anything else throws", () => {
  assert.equal(isPublished({ status: 0, stdout: '"0.1.0"\n' }, "0.1.0"), true);
  assert.equal(isPublished({ status: 1, stdout: '{"error":{"code":"E404","summary":"No match found"}}' }, "9.9.9"), false);
  assert.throws(() => isPublished({ status: 1, stdout: '{"error":{"code":"ETIMEDOUT"}}' }, "0.1.0"), /ETIMEDOUT/);
  assert.throws(() => isPublished({ status: 0, stdout: "" }, "0.1.0"), /unexpected/);
  assert.throws(() => isPublished({ status: 1, stdout: "not json" }, "0.1.0"), /npm view/);
});

test("--check-lockstep checks the real packages/*/package.json and exits 0 when they agree", () => {
  const script = fileURLToPath(new URL("./release-plan.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [script, "--check-lockstep"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^lockstep: all packages at \d+\.\d+\.\d+/);
});

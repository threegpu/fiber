// Tests for scripts/release-tag.mjs, with a fake `gh`. Run: node --test scripts/release-tag.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { changelogSection, releaseTag } from "./release-tag.mjs";

const SHA = "27aab6c0123456789abcdef0123456789abcdef0";
const OTHER = "1111111111111111111111111111111111111111";
const REPO = "threegpu/fiber";
const root = mkdtempSync(join(tmpdir(), "release-tag-test-"));
after(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

const CHANGELOG = "# Changelog\n\n## 0.2.0 (2026-12-11)\n\n- new thing\n\n## 0.1.0 (2026-12-10)\n\n- first\n";
function checkout(version, changelog = CHANGELOG) {
  const d = join(root, String(n++));
  mkdirSync(join(d, "packages/fiber"), { recursive: true });
  writeFileSync(join(d, "packages/fiber/package.json"), JSON.stringify({ name: "@threegpu/fiber", version }));
  writeFileSync(join(d, "CHANGELOG.md"), changelog);
  return d;
}
const notFound = { status: 1, stdout: '{"message":"Not Found","status":"404"}', stderr: "gh: Not Found (HTTP 404)" };
const ok = (body) => ({ status: 0, stdout: JSON.stringify(body), stderr: "" });
/** A fake gh: `api` paths answer from `routes` (default 404); `release create` succeeds. Records every call. */
function fakeGh(routes = {}) {
  const calls = [];
  const gh = (a) => {
    calls.push(a);
    if (a[0] === "api") return routes[a[1]] ?? notFound;
    if (a[0] === "release" && a[1] === "create") return { status: 0, stdout: "", stderr: "" };
    throw new Error(`unexpected gh call: ${a.join(" ")}`);
  };
  return { gh, calls };
}
const lightTag = (tag, sha) => ({ [`repos/${REPO}/git/ref/tags/${tag}`]: ok({ ref: `refs/tags/${tag}`, object: { type: "commit", sha } }) });
const release = (tag) => ({ [`repos/${REPO}/releases/tags/${tag}`]: ok({ tag_name: tag }) });
function run(o) {
  const logs = [];
  const r = releaseTag({ sha: SHA, repo: REPO, dryRun: false, log: (s) => logs.push(s), warn: (s) => logs.push(s), notesDir: mkdtempSync(join(root, "notes-")), ...o });
  return { ...r, logs };
}

test("changelogSection takes the `## <version> (<date>)` section up to the next `## `", () => {
  assert.equal(changelogSection(CHANGELOG, "0.2.0").trim(), "- new thing");
  assert.equal(changelogSection(CHANGELOG, "0.1.0").trim(), "- first");
  assert.equal(changelogSection(CHANGELOG, "0.2"), "", "a prefix of a version is not a match");
});

test("creates the release at the released commit, with CHANGELOG notes", () => {
  const { gh, calls } = fakeGh();
  const r = run({ repoDir: checkout("0.2.0"), stableVersion: "0.2.0", gh });
  assert.equal(r.action, "create");
  const create = calls.find((c) => c[0] === "release");
  assert.deepEqual(create.slice(0, 9), ["release", "create", "v0.2.0", "--repo", REPO, "--target", SHA, "--title", "ThreeGPU 0.2.0"]);
  assert.equal(create[9], "--notes-file");
  assert.equal(readFileSync(create[10], "utf8").trim(), "- new thing");
  assert.ok(!create.includes("--prerelease"));
});

test("a prerelease version makes a GitHub prerelease", () => {
  const { gh, calls } = fakeGh();
  run({ repoDir: checkout("0.3.0-alpha.1"), stableVersion: "0.3.0-alpha.1", gh });
  assert.ok(calls.find((c) => c[0] === "release").includes("--prerelease"));
});

test("no CHANGELOG section: generated notes and a ::warning::", () => {
  const { gh, calls } = fakeGh();
  const r = run({ repoDir: checkout("0.4.0"), stableVersion: "0.4.0", gh });
  assert.ok(calls.find((c) => c[0] === "release").includes("--generate-notes"));
  assert.ok(r.logs.some((l) => l.startsWith("::warning::CHANGELOG.md has no '## 0.4.0' section")));
});

test("the publish job's version must equal the released commit's version", () => {
  const { gh, calls } = fakeGh();
  assert.throws(() => run({ repoDir: checkout("0.2.0"), stableVersion: "9.9.9", gh }), /verified "9\.9\.9", but the released commit is at 0\.2\.0/);
  assert.equal(calls.length, 0, "fails before asking GitHub anything");
});

test("a tag on another commit fails, even when the release already exists (tag is checked first)", () => {
  const { gh, calls } = fakeGh({ ...lightTag("v0.2.0", OTHER), ...release("v0.2.0") });
  assert.throws(() => run({ repoDir: checkout("0.2.0"), stableVersion: "0.2.0", gh }), /tag v0\.2\.0 already points at 1111111/);
  assert.ok(!calls.some((c) => c[0] === "release"));
});

test("an annotated tag is followed to its commit", () => {
  const routes = {
    [`repos/${REPO}/git/ref/tags/v0.2.0`]: ok({ ref: "refs/tags/v0.2.0", object: { type: "tag", sha: "a".repeat(40) } }),
    [`repos/${REPO}/git/tags/${"a".repeat(40)}`]: ok({ object: { type: "commit", sha: OTHER } }),
  };
  assert.throws(() => run({ repoDir: checkout("0.2.0"), stableVersion: "0.2.0", gh: fakeGh(routes).gh }), /already points at 1111111/);
});

test("an existing release with the tag on the released commit is left alone", () => {
  const { gh, calls } = fakeGh({ ...lightTag("v0.2.0", SHA), ...release("v0.2.0") });
  const r = run({ repoDir: checkout("0.2.0"), stableVersion: "0.2.0", gh });
  assert.equal(r.action, "skip");
  assert.ok(!calls.some((c) => c[0] === "release"));
});

test("an existing tag on the released commit with no release still creates the release", () => {
  const { gh } = fakeGh(lightTag("v0.2.0", SHA));
  assert.equal(run({ repoDir: checkout("0.2.0"), stableVersion: "0.2.0", gh }).action, "create");
});

test("a GitHub API error that is not 404 fails instead of guessing", () => {
  const routes = { [`repos/${REPO}/git/ref/tags/v0.2.0`]: { status: 1, stdout: '{"message":"Server Error","status":"500"}', stderr: "" } };
  assert.throws(() => run({ repoDir: checkout("0.2.0"), stableVersion: "0.2.0", gh: fakeGh(routes).gh }), /failed \(status 1\): Server Error/);
});

test("dry run prints the command and notes and creates nothing", () => {
  const { gh, calls } = fakeGh();
  const r = run({ repoDir: checkout("0.2.0"), stableVersion: "0.2.0", gh, dryRun: true });
  assert.equal(r.action, "dry-run");
  assert.ok(!calls.some((c) => c[0] === "release"));
  assert.ok(r.logs.some((l) => l.startsWith("dry run; would run: gh release create v0.2.0")));
  assert.ok(r.logs.some((l) => l.includes("- new thing")));
});

// Tests for scripts/publish-release.mjs, with a fake npm. Run: node --test scripts/publish-release.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { after, test } from "node:test";
import { gzipSync } from "node:zlib";
import { publishRelease } from "./publish-release.mjs";

const root = mkdtempSync(join(tmpdir(), "publish-release-test-"));
after(() => rmSync(root, { recursive: true, force: true }));
const REGISTRY = "https://registry.npmjs.org/";

/** A one-file ustar .tgz holding package/package.json. */
function tgz(name, version) {
  const body = Buffer.from(JSON.stringify({ name, version }));
  const h = Buffer.alloc(512);
  h.write("package/package.json", 0);
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
  h.write("00000000000\0", 136);
  h.write("0", 156);
  h.write("ustar\u000000", 257, "latin1");
  h.fill(0x20, 148, 156);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return gzipSync(Buffer.concat([h, body, Buffer.alloc((512 - (body.length % 512)) % 512), Buffer.alloc(1024)]));
}
function artifact(pkgs) {
  const d = mkdtempSync(join(root, "a-"));
  let sums = "";
  for (const [name, version] of pkgs) {
    const file = `${name.replace("@", "").replace("/", "-")}-${version}.tgz`;
    const buf = tgz(name, version);
    writeFileSync(join(d, file), buf);
    sums += `${createHash("sha256").update(buf).digest("hex")}  ${file}\n`;
  }
  writeFileSync(join(d, "SHA256SUMS"), sums);
  return d;
}
/** A fake npm: `published` specs answer `npm view`; publish succeeds unless `failPublish`. Records every call. */
function fakeNpm({ published = [], version = "11.6.0", failPublish = false } = {}) {
  const calls = [];
  const npm = (a) => {
    calls.push(a);
    if (a[0] === "--version") return { status: 0, stdout: `${version}\n`, stderr: "" };
    if (a[0] === "view") {
      const spec = a[1];
      return published.includes(spec) ? { status: 0, stdout: `${spec.slice(spec.lastIndexOf("@") + 1)}\n`, stderr: "" } : { status: 1, stdout: "", stderr: "E404" };
    }
    if (a[0] === "publish") return failPublish ? { status: 1, stdout: "", stderr: "E403" } : { status: 0, stdout: "", stderr: "" };
    throw new Error(`unexpected npm call: ${a.join(" ")}`);
  };
  return { npm, calls };
}
const run = (o) => publishRelease({ dryRun: false, log: () => {}, ...o });
const publishes = (calls) => calls.filter((c) => c[0] === "publish");

test("every package already on npm: nothing uploaded, so no stable_version (no tag for a later commit)", () => {
  const dir = artifact([["@threegpu/fiber", "0.2.0"], ["@threegpu/d3", "0.2.0"]]);
  const { npm, calls } = fakeNpm({ published: ["@threegpu/fiber@0.2.0", "@threegpu/d3@0.2.0"] });
  const r = run({ artifactDir: dir, tag: "latest", stableVersion: "0.2.0", npm });
  assert.equal(r.uploaded, 0);
  assert.equal(r.stableVersion, "");
  assert.equal(publishes(calls).length, 0);
});

test("one package uploaded: stable_version is the verified version", () => {
  const dir = artifact([["@threegpu/fiber", "0.2.0"], ["@threegpu/d3", "0.2.0"]]);
  const { npm, calls } = fakeNpm({ published: ["@threegpu/fiber@0.2.0"] });
  const r = run({ artifactDir: dir, tag: "latest", stableVersion: "0.2.0", npm });
  assert.equal(r.uploaded, 1);
  assert.equal(r.stableVersion, "0.2.0");
  const [p] = publishes(calls);
  assert.ok(isAbsolute(p[1]) && p[1].endsWith("threegpu-d3-0.2.0.tgz"));
  assert.deepEqual(p.slice(2), ["--access", "public", "--tag", "latest", "--registry", REGISTRY, "--ignore-scripts", "--provenance"]);
  assert.deepEqual(calls.find((c) => c[0] === "view"), ["view", "@threegpu/fiber@0.2.0", "version", "--registry", REGISTRY]);
});

test("dry run: a --dry-run publish that ran counts, so the dry-run tag print path still runs", () => {
  const dir = artifact([["@threegpu/fiber", "0.2.0"]]);
  const { npm, calls } = fakeNpm();
  const r = run({ artifactDir: dir, tag: "latest", stableVersion: "0.2.0", npm, dryRun: true });
  assert.equal(r.stableVersion, "0.2.0");
  assert.equal(publishes(calls)[0].at(-1), "--dry-run");
});

test("canary: stable_version stays empty even when packages upload", () => {
  const v = "0.0.0-canary-20261211040622-27aab6c";
  const { npm } = fakeNpm();
  const r = run({ artifactDir: artifact([["@threegpu/fiber", v]]), tag: "canary", stableVersion: "", npm });
  assert.equal(r.uploaded, 1);
  assert.equal(r.stableVersion, "");
});

test("a failed publish fails the run", () => {
  const { npm } = fakeNpm({ failPublish: true });
  assert.throws(() => run({ artifactDir: artifact([["@threegpu/fiber", "0.2.0"]]), tag: "latest", stableVersion: "0.2.0", npm }), /npm publish .* failed \(status 1\)/);
});

test("npm older than 11.5.1 fails before any npm view or publish", () => {
  const { npm, calls } = fakeNpm({ version: "11.5.0" });
  assert.throws(() => run({ artifactDir: artifact([["@threegpu/fiber", "0.2.0"]]), tag: "latest", stableVersion: "0.2.0", npm }), /older than 11\.5\.1/);
  assert.equal(calls.length, 1);
});

test("a dist-tag outside latest/next/canary fails", () => {
  const { npm } = fakeNpm();
  assert.throws(() => run({ artifactDir: artifact([["@threegpu/fiber", "0.2.0"]]), tag: "beta", stableVersion: "0.2.0", npm }), /dist-tag "beta"/);
});

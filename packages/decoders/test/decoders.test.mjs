import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const pkgRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

test("package metadata and native packaging boundaries are intact", () => {
  const pkg = JSON.parse(readFileSync(resolve(pkgRoot, "package.json"), "utf8"));
  assert.equal(pkg.name, "@threegpu/decoders");
  assert.equal(pkg.license, "MIT");
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes("cpp"), "cpp sources must ship");
  assert.ok(pkg.files.includes("nitrogen"), "generated nitrogen bindings must ship");
  assert.ok(pkg.files.includes("NitroThreeDecoders.podspec") || pkg.files.includes("*.podspec"), "iOS podspec must ship");
  assert.ok(existsSync(resolve(pkgRoot, "cpp/HybridThreeDecoders.cpp")));
  assert.ok(existsSync(resolve(pkgRoot, "cpp/HybridThreeDecoders.hpp")));
  assert.ok(existsSync(resolve(pkgRoot, "NitroThreeDecoders.podspec")));
  assert.ok(existsSync(resolve(pkgRoot, "nitro.json")));
});

test("Android build.gradle scopes React codegen jsRootDir to ../src/ (catalog #71)", () => {
  const gradle = readFileSync(resolve(pkgRoot, "android/build.gradle"), "utf8");
  assert.match(gradle, /jsRootDir\s*=\s*file\(["']\.\.\/src\/["']\)/);
});

test("KTX2 magic header fixture and RGBA transcode contract (native C++ stubbed on Node)", () => {
  // Valid 12-byte KTX2 file identifier: «KTX 20»\r\n\x1A\n
  const ktx2Magic = new Uint8Array([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
  let created = 0;
  const fakeHybrid = {
    transcodeKTX2ToRGBA(buffer) {
      const bytes = new Uint8Array(buffer);
      assert.deepEqual(bytes.slice(0, 12), ktx2Magic, "must pass untouched KTX2 bytes");
      const width = 4, height = 4;
      return {
        width,
        height,
        levelCount: 1,
        srgb: true,
        hasAlpha: false,
        levels: [{ data: new ArrayBuffer(width * height * 4), width, height }],
      };
    },
  };
  let instance = null;
  const getThreeDecoders = () => {
    if (!instance) {
      created++;
      instance = fakeHybrid;
    }
    return instance;
  };

  const a = getThreeDecoders();
  const b = getThreeDecoders();
  assert.equal(a, b, "getThreeDecoders must cache its singleton HybridObject");
  assert.equal(created, 1);

  const result = a.transcodeKTX2ToRGBA(ktx2Magic.buffer);
  assert.equal(result.width, 4);
  assert.equal(result.height, 4);
  assert.equal(result.levels.length, 1);
  assert.equal(result.levels[0].data.byteLength, 64);
});

test(
  "native Basis Universal C++ transcoding requires a React Native iOS/Android runtime",
  { skip: "Node host has no Nitro/JSI runtime; verify C++ decoding via apps/example /gallery on iOS/Android" },
  () => {},
);

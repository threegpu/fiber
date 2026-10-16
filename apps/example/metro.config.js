// The library's own one-liner, eating its own dog food: if `withThreeFiber` does
// not make this app build, it does not make anyone's app build.
const { execFileSync } = require("node:child_process");
const { join } = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { withHelperStubs } = require("../../packages/d3/compat/corpus/metro-helper-stubs.cjs");
const { withThreeFiber } = require("@react-native-three/fiber/metro");

// The d3 gallery bundle is generated, not committed (packages/d3/compat/README.md). Make it before Metro resolves
// it, on every entry point: expo start, export, run:ios, run:android. It throws, so Metro never starts, when the
// corpus fails its hash pins.
execFileSync(process.execPath, [join(__dirname, "../../packages/d3/compat/corpus/bundle.mjs")], { stdio: "inherit" });

module.exports = withHelperStubs(withThreeFiber(getDefaultConfig(__dirname)), {
  corpusDir: join(__dirname, "../../packages/d3/compat/corpus"),
});

// The library's own one-liner, eating its own dog food: if `withThreeFiber` does
// not make this app build, it does not make anyone's app build.
const { execFileSync } = require("node:child_process");
const { join } = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { withHelperStubs } = require("../../packages/d3/compat/corpus/metro-helper-stubs.cjs");
const { withThreeFiber } = require("@threegpu/fiber/metro");

// The d3 gallery bundle is generated, not committed (packages/d3/compat/README.md). Make it before Metro resolves
// it, on every entry point: expo start, export, run:ios, run:android. It throws, so Metro never starts, when the
// corpus fails its hash pins.
execFileSync(process.execPath, [join(__dirname, "../../packages/d3/compat/corpus/bundle.mjs")], { stdio: "inherit" });

// Compile the selected repository docs and snapshot the running example source before bundling.
execFileSync(process.execPath, [join(__dirname, "scripts/site-content.mjs")], { stdio: "inherit" });

// docs/brand holds the 3D mark (ThreeGPU_Mark.glb, built by build_mark.py): one source for the site's hero.
const config = getDefaultConfig(__dirname);
config.watchFolders = [...config.watchFolders, join(__dirname, "../../docs/brand")];

module.exports = withHelperStubs(withThreeFiber(config), {
  corpusDir: join(__dirname, "../../packages/d3/compat/corpus"),
});

if (process.env.EXPO_PUBLIC_THREEGPU_BUNDLE_MODE === "1") {
  // Apply last, as Worklets' Expo setup specifies: it wraps the existing resolver,
  // delegates non-shim imports to helper stubs -> three, and sets module IDs + inlineRequires.
  const { getBundleModeMetroConfig } = require("react-native-worklets/bundleMode");
  module.exports = getBundleModeMetroConfig(module.exports);
}

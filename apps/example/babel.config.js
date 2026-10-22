// Expo's default preset, plus one override for d3 notebook modules: Babel inlines its helpers there instead of
// importing @babel/runtime/helpers/*. The helper resolver refuses every unmapped import from a notebook module;
// only the bundler's async-import runtime passes, so a Babel-added import would fail the native build.
const { realpathSync } = require("node:fs");
const { join, sep } = require("node:path");

const preset = require.resolve("expo/internal/babel-preset");
// The same corpus directory metro.config.js passes to withHelperStubs.
const corpusDir = join(__dirname, "../../packages/d3/compat/corpus");
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const notebookPaths = [...new Set([corpusDir, realpathSync(corpusDir)])]
  .map((dir) => new RegExp(`^${escape(dir + sep)}(?:verified|notebooks)${escape(sep)}`));
// A function, not RegExps: Expo's transform cache key loads this config with no filename, and Babel refuses
// string/RegExp patterns then.
const isNotebookFile = (filename) => typeof filename === "string" && notebookPaths.some((re) => re.test(filename));

const defaultConfig = {
  presets: [preset],
  // Same preset file in an override: Babel merges it by identity and replaces its options, it does not run it twice.
  overrides: [{ test: isNotebookFile, presets: [[preset, { enableBabelRuntime: false }]] }],
};

module.exports = function (api) {
  const bundleMode = api.cache.using(() => process.env.EXPO_PUBLIC_THREEGPU_BUNDLE_MODE === "1");
  if (!bundleMode) return defaultConfig;
  // Expo normally adds Worklets itself, or falls back to Reanimated (also Worklets
  // in v4). Disable both copies, including the notebook
  // preset override, before adding the one configured plugin. Default override is unchanged.
  return {
    ...defaultConfig,
    presets: [[preset, { worklets: false, reanimated: false }]],
    overrides: defaultConfig.overrides.map((override) => ({
      ...override,
      presets: [[preset, { enableBabelRuntime: false, worklets: false, reanimated: false }]],
    })),
    plugins: [[require.resolve("react-native-worklets/plugin"), {
      bundleMode: true,
    }]],
  };
};

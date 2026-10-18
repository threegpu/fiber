/**
 * Metro configuration for three.js + @react-three/fiber on React Native.
 *
 *   // metro.config.js
 *   const { getDefaultConfig } = require("expo/metro-config");
 *   const { withThreeFiber } = require("@threegpu/fiber/metro");
 *   module.exports = withThreeFiber(getDefaultConfig(__dirname));
 *
 * What it does, and why:
 * - Adds 3D asset extensions (glb, gltf, bin, hdr, exr, ktx2) to assetExts
 *   so require("./model.glb") resolves.
 * - Resolves `three` to the WebGPU build augmented with WebGL-era statics
 *   (three-compat.js) so three-stdlib/drei module-scope references survive;
 *   `three/webgpu` to three's WebGPU build directly. The alias is
 *   exact-match: `three/addons/*` and third-party packages like `three-stdlib`
 *   resolve normally (a bare startsWith("three") rewrite silently breaks them).
 * - Maps `three/addons/*` to `three/examples/jsm/*` (three's own export map
 *   handles it on web; Metro needs the hint).
 * - On native, resolves @react-three/fiber through its `module` entry instead
 *   of the `react-native` field, which still points at the legacy OpenGL
 *   (expo-gl) bundle. WebGPU provides a spec-compliant runtime, so the web
 *   bundle is the correct one.
 */
function withThreeFiber(config) {
  // Optional peers (cannon-es) are require()d inside try/catch; Metro only
  // tolerates the unresolved module when this flag is on. Expo's config
  // already sets it — this covers bare React Native consumers.
  config.transformer = config.transformer || {};
  config.transformer.allowOptionalDependencies = true;

  const assetExts = new Set([
    ...config.resolver.assetExts,
    "glb",
    "gltf",
    "bin",
    "hdr",
    "exr",
    "ktx2",
  ]);
  config.resolver.assetExts = [...assetExts];

  const previous = config.resolver.resolveRequest;
  config.resolver.resolveRequest = (context, moduleName, platform) => {
    const resolve = (ctx, name) =>
      previous
        ? previous(ctx, name, platform)
        : ctx.resolveRequest(ctx, name, platform);

    if (moduleName === "three") {
      // The WebGPU build plus the WebGL-era statics (UniformsUtils) that
      // three-stdlib/drei reference at module scope — see three-compat.js.
      // By path, not package name: an app that installs only `threegpu` cannot
      // see the nested @threegpu/fiber under an isolated (pnpm) install.
      return resolve(context, require.resolve("./three-compat.js"));
    }
    if (moduleName === "three/webgpu") {
      return resolve(context, "three/webgpu");
    }
    if (moduleName.startsWith("three/addons/")) {
      return resolve(
        context,
        moduleName.replace("three/addons/", "three/examples/jsm/"),
      );
    }
    if (
      platform !== "web" &&
      (moduleName === "@react-three/fiber" ||
        moduleName.startsWith("@react-three/fiber/"))
    ) {
      return resolve(
        {
          ...context,
          unstable_conditionNames: ["module"],
          mainFields: ["module"],
        },
        moduleName,
      );
    }
    return resolve(context, moduleName);
  };

  return config;
}

module.exports = { withThreeFiber };

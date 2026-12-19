/**
 * Vite plugin for @threegpu/fiber on the web.
 *
 *   // vite.config.js
 *   import { defineConfig } from "vite";
 *   import react from "@vitejs/plugin-react";
 *   import { threeFiber } from "@threegpu/fiber/vite";
 *   export default defineConfig({ plugins: [react(), threeFiber()] });
 *
 * What it does, and why:
 * - Resolves `.web.tsx`, `.web.ts` and `.web.js` before the plain files, so the web Canvas is used and
 *   react-native-webgpu's native modules are never loaded.
 * - Gives the dependency optimizer (the step `vite dev` runs before it serves) the same order. It does not read
 *   `resolve.extensions`, so with that option alone `vite build` works and `vite dev` crashes.
 * - Resolves `react-native` to `react-native-web`, which the app must install.
 * - Before Vite 8, converts the library's require() calls in `vite build`. The library loads Draco, KTX2 and its
 *   optional peers that way because Metro needs it. Left alone they reach the browser as `require` and throw, so
 *   every useGLTF fails in production. Vite 8 converts them itself.
 *
 * The package stays pre-bundled. `optimizeDeps.exclude` also avoids the crash, but then the page loads two copies
 * of three in dev.
 */
const WEB = [".web.tsx", ".web.ts", ".web.js"];
// Vite's own default order.
const PLAIN = [".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"];
// What the library require()s inside a try block, which Vite leaves alone by default.
const REQUIRED = new Set([
  "three/addons/loaders/DRACOLoader.js",
  "three/addons/loaders/KTX2Loader.js",
  "cannon-es",
  "expo-asset",
  "fast-text-encoding",
]);

export function threeFiber() {
  return {
    name: "threegpu:fiber",
    config(config) {
      // Set in place, not returned: Vite appends a returned array to the app's own, which would put the web files
      // last, and appends a returned function to an array.
      const webFirst = (extensions) => [...new Set([...WEB, ...extensions])];
      const resolve = (config.resolve ??= {});
      const extensions = (resolve.extensions = webFirst(resolve.extensions ?? PLAIN));
      const optimize = (config.optimizeDeps ??= {});
      const alias = { "react-native": "react-native-web" };
      // Vite 8 bundles with Rolldown; earlier versions use esbuild for dev and Rollup for the build.
      if (this?.meta?.rolldownVersion) {
        const rolldown = ((optimize.rolldownOptions ??= {}).resolve ??= {});
        rolldown.extensions = webFirst(rolldown.extensions ?? extensions);
        return { resolve: { alias } };
      }
      const esbuild = (optimize.esbuildOptions ??= {});
      esbuild.resolveExtensions = webFirst(esbuild.resolveExtensions ?? extensions);
      // The app's own answer for every require() but the library's. Vite's default is to leave them alone.
      const commonjs = ((config.build ??= {}).commonjsOptions ??= {});
      const own = commonjs.ignoreTryCatch ?? true;
      const ignore = (id) => (typeof own === "function" ? own(id) : Array.isArray(own) ? own.includes(id) : own);
      commonjs.ignoreTryCatch = (id) => (REQUIRED.has(id) ? false : ignore(id));
      return {
        resolve: { alias },
        build: { commonjsOptions: { transformMixedEsModules: true, extensions: [".js", ".cjs", ".ts", ".tsx"] } },
      };
    },
  };
}

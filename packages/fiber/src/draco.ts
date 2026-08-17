import type { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";

/**
 * Web entry: three's stock DRACOLoader with Google's hosted WASM decoder.
 *
 * three r185 computes default decoder URLs at module scope from
 * import.meta.url. Expo's Metro transforms import.meta into
 * globalThis.__ExpoImportMetaRegistry, whose url is null on web, so merely
 * importing DRACOLoader throws ("cannot be parsed as a URL against 'null'").
 * The defaults are never used (we set the decoder path), so: require lazily
 * and lend the registry a real base URL for the duration of module init.
 */
let loader: DRACOLoader | null = null;

export function getDRACOLoader(): DRACOLoader {
  if (!loader) {
    // Expo's registry exposes url as a getter that is hardcoded null on web
    // (expo/src/utils/getBundleUrl.ts), so swap the whole (writable) global
    // for the duration of module init.
    const g = globalThis as any;
    const previousRegistry = g.__ExpoImportMetaRegistry;
    const needsShim = previousRegistry?.url == null;
    if (needsShim) {
      g.__ExpoImportMetaRegistry = {
        url:
          typeof location !== "undefined" && location.href
            ? location.href
            : "https://localhost/",
      };
    }
    try {
      const {
        DRACOLoader: DRACOLoaderImpl,
      } = require("three/addons/loaders/DRACOLoader.js");
      loader = new DRACOLoaderImpl() as DRACOLoader;
      loader.setDecoderPath(
        "https://www.gstatic.com/draco/versioned/decoders/1.5.7/",
      );
    } finally {
      if (needsShim) {
        g.__ExpoImportMetaRegistry = previousRegistry;
      }
    }
  }
  return loader;
}

import "./polyfills";

import { Image } from "react-native";
import { useLoader } from "@react-three/fiber";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";

import { getDRACOLoader } from "./draco";
import { getKTX2Loader } from "./ktx2";

function configureGLTFLoader(loader: GLTFLoader) {
  // GLTFLoader only touches these when the model actually uses the
  // KHR_draco_mesh_compression / KHR_texture_basisu extensions; attaching
  // is free for uncompressed models.
  loader.setDRACOLoader(getDRACOLoader() as any);
  const ktx2 = getKTX2Loader();
  if (ktx2) loader.setKTX2Loader(ktx2 as any);
}

/** A URL string, a Metro require() id, an explicit `{ uri }` object, or the module object Vite gives for
 * require() of an asset, whose default export is the URL. */
export type AssetSource = string | number | { uri: string } | { default: string | number };

/**
 * Resolve a Metro asset (require("./model.glb")) or URL to a loadable URI.
 * three's loaders fetch() this; on native, react-native-webgpu's global
 * createImageBitmap decodes embedded images natively, so stock GLTFLoader
 * works end to end.
 *
 * Metro is inconsistent across platforms: custom assetExts (glb/hdr) arrive
 * as URL strings on web but registry ids on native, while image types (jpg/
 * png) are registry ids on BOTH — and react-native-web's Image has no
 * resolveAssetSource. expo-asset knows how to build the URL from the web
 * asset registry, so it's the web fallback.
 */
export function resolveAsset(source: AssetSource): string {
  if (typeof source === "string") return source;
  if (typeof source === "object") {
    if (source && "uri" in source && source.uri) return source.uri;
    if (source && "default" in source && source.default != null) return resolveAsset(source.default);
    throw new Error("[@threegpu/fiber] Asset object has no uri.");
  }

  const resolveAssetSource = (Image as unknown as {
    resolveAssetSource?: (source: number) => { uri?: string } | null;
  }).resolveAssetSource;
  if (typeof resolveAssetSource === "function") {
    const resolved = resolveAssetSource(source);
    if (resolved?.uri) return resolved.uri;
  } else {
    const { Asset } = require("expo-asset") as typeof import("expo-asset");
    const asset = Asset.fromModule(source);
    if (asset?.uri) return asset.uri;
  }
  throw new Error(
    "[@threegpu/fiber] Could not resolve asset. Did you add the " +
      "extension to Metro assetExts? (use withThreeFiber in metro.config.js)",
  );
}

/**
 * Suspense-based GLTF loading that works with Metro assets on iOS, Android,
 * and web:
 *
 *   const { scene } = useGLTF(require("../assets/model.glb"));
 *
 * DRACO-compressed geometry decodes natively via the optional
 * @callstack/react-native-draco peer (web uses the stock WASM decoder).
 * KTX2/Basis textures are not yet supported on native.
 */
export function useGLTF(source: AssetSource): GLTF {
  return useLoader(GLTFLoader, resolveAsset(source), configureGLTFLoader);
}

useGLTF.preload = (source: AssetSource) =>
  useLoader.preload(GLTFLoader, resolveAsset(source), configureGLTFLoader);

useGLTF.clear = (source: AssetSource) =>
  useLoader.clear(GLTFLoader, resolveAsset(source));

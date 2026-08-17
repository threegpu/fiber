import type { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";

import { getLastRenderer } from "./renderer-registry";

/**
 * Web entry: three's stock KTX2Loader with the CDN-hosted Basis transcoder.
 * Same lazy-require + import.meta registry shim as draco.ts (three r185
 * addon loaders crash Metro web at import otherwise). detectSupport uses the
 * renderer our Canvas registered; on WebGPU it picks a block format the
 * backend can upload (e.g. BC7 on desktop).
 */
let loader: KTX2Loader | null = null;
let warned = false;

export function getKTX2Loader(): KTX2Loader | null {
  const renderer = getLastRenderer();
  if (!renderer) {
    if (!warned) {
      warned = true;
      console.warn(
        "[@react-native-three/fiber] KTX2 texture requested before a Canvas " +
          "renderer exists; call useGLTF inside <Canvas>.",
      );
    }
    return null;
  }
  if (!loader) {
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
        KTX2Loader: KTX2LoaderImpl,
      } = require("three/addons/loaders/KTX2Loader.js");
      loader = new KTX2LoaderImpl() as KTX2Loader;
      loader.setTranscoderPath(
        "https://cdn.jsdelivr.net/npm/three@0.185.1/examples/jsm/libs/basis/",
      );
    } finally {
      if (needsShim) {
        g.__ExpoImportMetaRegistry = previousRegistry;
      }
    }
  }
  loader.detectSupport(renderer as any);
  return loader;
}

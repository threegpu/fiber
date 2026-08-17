import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  LinearSRGBColorSpace,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
} from "three/webgpu";
import { toByteArray } from "base64-js";

/**
 * Native KTX2/Basis Universal transcoding via @react-native-three/decoders
 * (optional peer, Nitro/JSI wrapping the basis_universal C++ transcoder).
 *
 * Implements the one method GLTFLoader calls on setKTX2Loader:
 * load(url, onLoad, onProgress, onError) — three r185 GLTFLoader.js:3331-3344.
 * Embedded bufferViews arrive as data: URIs thanks to our Blob patch.
 * v1 transcodes to uncompressed RGBA8 (correctness first; ASTC later).
 */

let decoders: any = null;

function getDecoders() {
  if (decoders) return decoders;
  let getThreeDecoders;
  try {
    ({ getThreeDecoders } = require("@react-native-three/decoders"));
  } catch (cause) {
    throw new Error(
      "[@react-native-three/fiber] This model uses KTX2/Basis textures. " +
        "Install @react-native-three/decoders and rebuild the app. " +
        `(require failed: ${(cause as Error)?.message})`,
    );
  }
  decoders = getThreeDecoders();
  return decoders;
}

async function loadBytes(url: string): Promise<Uint8Array> {
  if (url.startsWith("data:")) {
    const base64 = url.slice(url.indexOf(";base64,") + ";base64,".length);
    return toByteArray(base64);
  }
  const response = await fetch(url);
  return new Uint8Array(await response.arrayBuffer());
}

class NativeKTX2Loader {
  load(
    url: string,
    onLoad?: (texture: DataTexture) => void,
    _onProgress?: (event: ProgressEvent) => void,
    onError?: (err: unknown) => void,
  ) {
    loadBytes(url)
      .then((bytes) => {
        const result = getDecoders().transcodeKTX2ToRGBA(
          bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          ),
        );
        // three's WebGPU backend can't upload a CompressedTexture with a
        // non-block format (its block-info table lookup returns undefined),
        // so hand over level 0 as a DataTexture and let the GPU generate
        // mipmaps. The native API still returns all levels for later use.
        const level0 = result.levels[0];
        const texture = new DataTexture(
          new Uint8Array(level0.data),
          level0.width,
          level0.height,
          RGBAFormat,
          UnsignedByteType,
        );
        texture.minFilter = LinearMipmapLinearFilter;
        texture.magFilter = LinearFilter;
        texture.generateMipmaps = true;
        texture.colorSpace = result.srgb
          ? SRGBColorSpace
          : LinearSRGBColorSpace;
        texture.needsUpdate = true;
        onLoad?.(texture);
      })
      .catch((error) => {
        console.error("[ktx2] transcode failed:", error?.message ?? error);
        onError?.(error);
      });
  }

  // Parity no-ops so user code written against three's KTX2Loader works.
  detectSupport() {
    return this;
  }
  setTranscoderPath() {
    return this;
  }
  dispose() {}
}

let loader: NativeKTX2Loader | null = null;

export function getKTX2Loader(): NativeKTX2Loader {
  if (!loader) loader = new NativeKTX2Loader();
  return loader;
}

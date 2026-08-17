import { BufferAttribute, BufferGeometry } from "three/webgpu";

/**
 * Native DRACO decoding via @callstack/react-native-draco (optional peer).
 * Implements the exact surface GLTFLoader requires from setDRACOLoader:
 * preload() and decodeDracoFile(buffer, callback, attributeIDs,
 * attributeTypes, vertexColorSpace, onError) -> BufferGeometry via callback.
 * (three r185 GLTFLoader.js:1924-1984 — no Workers, no WASM.)
 *
 * outSize arguments are byte lengths — verified against
 * callstack/react-native-draco cpp/draco-helpers.h.
 */

// draco::DataType values (NativeDraco.ts DataType enum)
const DATA_TYPES: Record<string, { dt: number; ctor: any }> = {
  Float32Array: { dt: 9, ctor: Float32Array },
  Int8Array: { dt: 1, ctor: Int8Array },
  Uint8Array: { dt: 2, ctor: Uint8Array },
  Int16Array: { dt: 3, ctor: Int16Array },
  Uint16Array: { dt: 4, ctor: Uint16Array },
  Int32Array: { dt: 5, ctor: Int32Array },
  Uint32Array: { dt: 6, ctor: Uint32Array },
};

let dracoModule: any = null;

function getDraco() {
  if (dracoModule) return dracoModule;
  let DracoDecoderModule;
  try {
    ({ DracoDecoderModule } = require("@callstack/react-native-draco"));
  } catch {
    throw new Error(
      "[@react-native-three/fiber] This model is DRACO-compressed. Install " +
        "@callstack/react-native-draco and rebuild the app to decode it.",
    );
  }
  dracoModule = DracoDecoderModule();
  return dracoModule;
}

class NativeDRACOLoader {
  preload() {
    getDraco();
    return this;
  }

  dispose() {
    return this;
  }

  decodeDracoFile(
    buffer: ArrayBuffer,
    callback: (geometry: BufferGeometry) => void,
    attributeIDs: Record<string, number>,
    attributeTypes: Record<string, string>,
    _vertexColorSpace?: unknown,
    onError?: (error: unknown) => void,
  ) {
    try {
      const draco = getDraco();
      const decoder = new draco.Decoder();
      const decoderBuffer = new draco.DecoderBuffer();
      decoderBuffer.Init(new Uint8Array(buffer), buffer.byteLength);

      const geometryType = decoder.GetEncodedGeometryType(decoderBuffer);
      let handle;
      let status;
      if (geometryType === draco.TRIANGULAR_MESH) {
        handle = new draco.Mesh();
        status = decoder.DecodeBufferToMesh(decoderBuffer, handle);
      } else if (geometryType === draco.POINT_CLOUD) {
        handle = new draco.PointCloud();
        status = decoder.DecodeBufferToPointCloud(decoderBuffer, handle);
      } else {
        throw new Error("[draco] Invalid encoded geometry type");
      }
      if (status !== 0) {
        throw new Error(`[draco] Decode failed with status ${status}`);
      }

      const geometry = new BufferGeometry();
      const numPoints = handle.num_points();

      for (const name of Object.keys(attributeIDs)) {
        const typeName = attributeTypes[name] ?? "Float32Array";
        const mapping = DATA_TYPES[typeName];
        if (!mapping) throw new Error(`[draco] Unsupported type ${typeName}`);

        const attribute = decoder.GetAttributeByUniqueId(
          handle,
          attributeIDs[name],
        );
        const itemSize = attribute.num_components();
        const array = new mapping.ctor(numPoints * itemSize);
        const ok = decoder.GetAttributeDataArrayForAllPoints(
          handle,
          attribute,
          mapping.dt,
          array.byteLength,
          array,
        );
        if (!ok) {
          throw new Error(
            `[draco] Failed to extract attribute ${name} (${typeName})`,
          );
        }
        const bufferAttribute = new BufferAttribute(array, itemSize);
        if (name === "color") {
          bufferAttribute.normalized = !(array instanceof Float32Array);
        }
        geometry.setAttribute(name, bufferAttribute);
      }

      if (geometryType === draco.TRIANGULAR_MESH) {
        const indices = new Uint32Array(handle.num_faces() * 3);
        const ok = decoder.GetTrianglesUInt32Array(
          handle,
          indices.byteLength,
          indices,
        );
        if (!ok) throw new Error("[draco] Failed to extract indices");
        geometry.setIndex(new BufferAttribute(indices, 1));
      }

      callback(geometry);
    } catch (error) {
      if (onError) onError(error);
      else throw error;
    }
  }
}

let loader: NativeDRACOLoader | null = null;

export function getDRACOLoader(): NativeDRACOLoader {
  if (!loader) loader = new NativeDRACOLoader();
  return loader;
}

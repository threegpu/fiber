import * as THREE from "three/webgpu";
import {
  cubeTexture,
  float,
  positionLocal,
  transformNormalToView,
  varying,
} from "three/tsl";
import type { PlanetCubeField } from "./planet";

export interface PlanetGpuMaterialOptions {
  color?: THREE.ColorRepresentation;
  roughness?: number;
  metalness?: number;
  /** R32F exists only for the diagnostic route; production defaults to R16F. */
  heightFormat?: "r16f" | "r32f";
}

/** One owner for every WebGPU resource derived from a pure planet bake. */
export interface PlanetGpuResources {
  heightTexture: THREE.CubeTexture;
  normalTexture: THREE.CubeTexture;
  colorTexture?: THREE.CubeTexture;
  material: THREE.MeshStandardNodeMaterial;
  /** Idempotently releases the material, cube textures, and their face images. */
  dispose(): void;
}

function cubeTextureFromFaces(
  arrays: readonly (Uint16Array | Uint8Array | Float32Array)[],
  size: number,
  format: THREE.PixelFormat,
  type: THREE.TextureDataType,
): THREE.CubeTexture {
  const faces = arrays.map((data) => {
    const face = new THREE.DataTexture(data, size, size, format, type);
    face.minFilter = THREE.NearestFilter;
    face.magFilter = THREE.NearestFilter;
    face.generateMipmaps = false;
    face.colorSpace = THREE.NoColorSpace;
    return face;
  });
  const texture = new THREE.CubeTexture(faces);
  texture.format = format;
  texture.type = type;
  // One texel corresponds to one shipped globe vertex. Nearest fetches keep
  // that exact contract; the triangle rasterizer interpolates the result.
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function disposeCube(texture: THREE.CubeTexture): void {
  texture.dispose();
  for (const face of texture.images as THREE.DataTexture[]) face.dispose();
}

/**
 * Turn a pure deterministic cube field into the Three resources that draw it.
 *
 * Height, normal, and colour reads all use explicit level 0 and are evaluated
 * per vertex. Height stays in world units. Normals are decoded in object space,
 * transformed to the view-space contract of `normalNode`, then interpolated.
 */
export function createPlanetGpuResources(
  field: PlanetCubeField,
  options: PlanetGpuMaterialOptions = {},
): PlanetGpuResources {
  if (field.faces.length !== 6) throw new Error("planet cube field must contain six faces");
  const hasColors = field.faces.every((face) => face.colors !== undefined);
  if (!hasColors && field.faces.some((face) => face.colors !== undefined)) {
    throw new Error("planet cube field colors must be present on every face or none");
  }

  const heightTexture = cubeTextureFromFaces(
    field.faces.map((face) =>
      options.heightFormat === "r32f" ? face.heightValues : face.heights),
    field.size,
    THREE.RedFormat,
    options.heightFormat === "r32f" ? THREE.FloatType : THREE.HalfFloatType,
  );
  const normalTexture = cubeTextureFromFaces(
    field.faces.map((face) => face.normals),
    field.size,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  const colorTexture = hasColors
    ? cubeTextureFromFaces(
        field.faces.map((face) => face.colors as Uint8Array),
        field.size,
        THREE.RGBAFormat,
        THREE.UnsignedByteType,
      )
    : undefined;

  const material = new THREE.MeshStandardNodeMaterial({
    color: options.color ?? 0xffffff,
    roughness: options.roughness ?? 0.95,
    metalness: options.metalness ?? 0,
  });
  const direction = positionLocal.normalize();
  const height = cubeTexture(heightTexture, direction).level(float(0)).r;
  material.positionNode = positionLocal.add(direction.mul(height));

  const packedNormal = cubeTexture(normalTexture, direction).level(float(0)).rgb;
  const objectNormal = packedNormal.mul(float(2)).sub(float(1)).normalize();
  material.normalNode = varying(
    transformNormalToView(objectNormal),
    "vPlanetNormalView",
  ).normalize();

  if (colorTexture) {
    material.colorNode = varying(
      cubeTexture(colorTexture, direction).level(float(0)).rgb,
      "vPlanetColor",
    );
  }

  let disposed = false;
  return {
    heightTexture,
    normalTexture,
    colorTexture,
    material,
    dispose() {
      if (disposed) return;
      disposed = true;
      material.dispose();
      disposeCube(heightTexture);
      disposeCube(normalTexture);
      if (colorTexture) disposeCube(colorTexture);
    },
  };
}

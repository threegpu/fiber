import "./polyfills";

import React, { useEffect, useMemo } from "react";
import * as THREE from "three/webgpu";
import { clone as cloneWithSkeleton } from "three/addons/utils/SkeletonUtils.js";
import type { ThreeElements } from "@react-three/fiber";

import { useGLTF, type AssetSource } from "./loaders";
import { useAnimations } from "./animations";

// <Model>: a GLTF as a placeable thing. Catalog models arrive at wild
// scales and origins (a 0.04m avocado, a fox pivoted at the nose); this
// component normalizes so authorship — human or AI — never fights units:
// `size` sets the largest dimension in meters, the model centers on its
// local origin in XZ, and `grounded` puts its lowest point at y=0 so
// position=[x,0,z] means "standing on the floor at x,z".

/** Props for the `<Model>` component. */
export type ModelProps = ThreeElements["group"] & {
  /** URL, Metro asset (require("./thing.glb")), or { uri }. */
  src: AssetSource;
  /** Largest dimension in meters after normalization. Omit = author scale. */
  size?: number;
  /** Lowest point at local y=0 (feet on the floor). Default true. */
  grounded?: boolean;
  /** Play a clip: a name, or `true` for the model's first clip. */
  animation?: string | boolean;
};

/** A GLTF model with auto-normalization: `size` sets the largest dimension,
 * `grounded` puts feet on the floor, and `animation` plays a clip by name. */
export function Model({ src, size, grounded = true, animation, ...groupProps }: ModelProps) {
  const gltf = useGLTF(src);

  // Clone per instance so one URL can populate a whole world. SkeletonUtils
  // keeps skinned meshes rebindable where scene.clone() silently breaks them.
  const object = useMemo(() => {
    const root = cloneWithSkeleton(gltf.scene);
    // Stylized CC0 models (Kenney, Quaternius, and anything from Blender's
    // glTF exporter) are frequently written metallicFactor=1 with no
    // metalness map. A fully-metallic surface with no environment reflects
    // nothing and renders colorless — the baseColorFactor never shows. Flatten
    // to diffuse so the model looks the way its author drew it. Genuine
    // metalness (with a map) is left alone.
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of materials) {
        const std = mat as THREE.MeshStandardMaterial;
        if (std && "metalness" in std && std.metalness > 0 && !std.metalnessMap) {
          std.metalness = 0;
        }
      }
    });
    return root;
  }, [gltf.scene]);

  const { scale, offset } = useMemo(() => {
    const box = new THREE.Box3().setFromObject(object);
    const dims = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(dims.x, dims.y, dims.z) || 1;
    const s = size !== undefined ? size / maxDim : 1;
    const y = grounded ? -box.min.y * s : -center.y * s;
    return { scale: s, offset: [-center.x * s, y, -center.z * s] as [number, number, number] };
  }, [object, size, grounded]);

  const { actions, names } = useAnimations(gltf.animations, object);
  useEffect(() => {
    if (!animation || names.length === 0) return;
    const name = animation === true ? names[0] : animation;
    const action = actions[name];
    if (!action) {
      console.warn(`[@react-native-three/fiber] <Model> has no clip "${name}"; available: ${names.join(", ")}`);
      return;
    }
    action.reset().play();
    return () => {
      action.stop();
    };
  }, [animation, actions, names]);

  return (
    <group {...groupProps}>
      <primitive object={object} scale={scale} position={offset} />
    </group>
  );
}

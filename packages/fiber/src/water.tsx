import { useEffect, useMemo } from "react";
import * as THREE from "three/webgpu";
// Type-only: cannon-es is an optional peer, require()d in a try/catch only
// when a physics world is passed (catalog #48 — a value import here would
// make Metro demand the package even for render-only apps, and Metro only
// treats a require as optional inside a try block).
import type * as CANNON from "cannon-es";
import { WaterMesh } from "three/addons/objects/WaterMesh.js";
import { useTexture } from "./texture";
import type { AssetSource } from "./loaders";
import { GROUND_GROUP } from "./terrain";

// Reflective water plane (TSL WaterMesh). The reflector() inside renders the
// scene into an offscreen target each frame — the same offscreen-pass class
// that bloom exercises, riding the present()-only-on-swapchain fix. The
// library ships no texture assets: pass your app's water-normals image
// (e.g. three's waternormals.jpg) via `waterNormals`.
export interface WaterProps {
  /** Normal map for the surface ripples, e.g. require("./waternormals.jpg"). */
  waterNormals: AssetSource;
  /**
   * Physics world. When given, an infinite static plane joins GROUND_GROUP at
   * the water level, so hover-craft rays ride the water surface over
   * submerged terrain (closest hit wins: terrain when it's higher, water
   * when the terrain is drowned).
   */
  world?: CANNON.World;
  /** World Y of the water surface. Derive it via quantileHeight(provider). */
  level?: number;
  /** Plane extent in meters — match the terrain size. */
  size?: number;
  /** Sun direction; pass the scene's SUN so the specular streak agrees. */
  sunPosition?: [number, number, number];
  waterColor?: THREE.ColorRepresentation;
  distortionScale?: number;
}

export function Water({
  waterNormals,
  world,
  level = -2.5,
  size = 220,
  sunPosition = [1, 1, 0],
  waterColor = 0x001e0f,
  distortionScale = 3.7,
}: WaterProps) {
  const normals = useTexture(waterNormals, (t) => {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
  });

  useEffect(() => {
    if (!world) return;
    let cannon: typeof import("cannon-es");
    try {
      cannon = require("cannon-es");
    } catch {
      throw new Error(
        "[@react-native-three/fiber] a physics `world` was passed but cannon-es is not installed — npm install cannon-es",
      );
    }
    const body = new cannon.Body({ mass: 0, collisionFilterGroup: GROUND_GROUP });
    body.addShape(new cannon.Plane()); // faces local +Z
    body.quaternion.setFromEuler(-Math.PI / 2, 0, 0); // face world +Y
    body.position.set(0, level, 0);
    world.addBody(body);
    return () => {
      world.removeBody(body);
    };
  }, [world, level]);

  const water = useMemo(() => {
    const mesh = new WaterMesh(new THREE.PlaneGeometry(size, size), {
      waterNormals: normals,
      sunDirection: new THREE.Vector3(...sunPosition).normalize(),
      sunColor: 0xffffff,
      waterColor: new THREE.Color(waterColor).getHex(),
      distortionScale,
    });
    mesh.rotation.x = -Math.PI / 2; // plane is authored XY; lay it into XZ
    return mesh;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normals, size, waterColor, distortionScale, ...sunPosition]);

  return <primitive object={water} position={[0, level, 0]} />;
}

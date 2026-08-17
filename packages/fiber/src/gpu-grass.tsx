// GPU compute, culling, visible-index indirection, and indirect-draw layout are
// based on momentchan/false-earth@468a0cfd71698400103198a8eb91d5176fe4f59e
// (MIT, Copyright (c) 2024). Reimplemented for @react-native-three/fiber; the
// full license ships in THIRD_PARTY_NOTICES.md.

import { useFrame, useThree } from "@react-three/fiber";
import {
  forwardRef,
  useImperativeHandle,
  useLayoutEffect,
  useState,
} from "react";
import * as THREE from "three/webgpu";
import {
  Fn,
  If,
  atomicAdd,
  atomicStore,
  cameraViewMatrix,
  float,
  instanceIndex,
  instancedArray,
  length,
  mix,
  modelNormalMatrix,
  positionLocal,
  storage,
  struct,
  uint,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import {
  bladeColorNode,
  bladeHash21,
  GrassLightingModel,
} from "./grass-shading";
import { windSwayNode, type WindBus, type WindNode } from "./wind";
import { gpuGrassGridAxis } from "./gpu-grass-layout";

export const GPU_GRASS_DEFAULT_BLADES = 724 * 724;
export const GPU_GRASS_STRIDE_BYTES = 64;
export const GPU_GRASS_LOD_SEGMENTS = [12, 4, 2] as const;

const DEFAULT_AREA_SIZE = 80;
const DEFAULT_LOD_DISTANCES = [12, 30] as const;

const grassStructure = struct({
  // Position xyz + placement seed.
  data0: "vec4",
  // Width + height + reserved bend + reserved wind strength.
  data1: "vec4",
  // Rotation sin/cos + reserved clump seed + blade seed.
  data2: "vec4",
  // Compressed terrain normal x/z + reserved push vector x/z.
  data3: "vec4",
});

// WebGPU's indexed indirect layout: indexCount, instanceCount, firstIndex,
// baseVertex, firstInstance. baseVertex is zero, so its signedness is inert.
const drawIndirectStructure = struct({
  indexCount: "uint",
  instanceCount: { type: "uint", atomic: true },
  firstIndex: "uint",
  baseVertex: "uint",
  firstInstance: "uint",
});

type GrassStructElement = {
  get(name: "data0" | "data1" | "data2" | "data3"): THREE.Node<"vec4">;
};

type DrawStructElement = {
  get(
    name: "indexCount" | "instanceCount" | "firstIndex" | "baseVertex" | "firstInstance",
  ): THREE.Node<"uint">;
};

type StructStorage<T> = THREE.Node & {
  element(index: THREE.Node | number): T;
  value: THREE.BufferAttribute;
};

type DrawStorage = THREE.Node & DrawStructElement;

type IndexStorage = THREE.Node & {
  element(index: THREE.Node | number): THREE.Node<"uint">;
  value: THREE.BufferAttribute;
};

type UniformNode<TNodeType, TValue> = THREE.Node<TNodeType> & {
  value: TValue;
};

interface LODResources {
  segments: number;
  maxDistance: number;
  visibleIndices: IndexStorage;
  drawBuffer: THREE.IndirectStorageBufferAttribute;
  drawStorage: DrawStorage;
  geometry: THREE.PlaneGeometry;
  materials: readonly [
    THREE.MeshStandardNodeMaterial,
    THREE.MeshStandardNodeMaterial,
  ];
  mesh: THREE.Mesh;
  renderSubmissions: number;
}

interface GPUGrassResources {
  group: THREE.Group;
  grassData: StructStorage<GrassStructElement>;
  lods: LODResources[];
  resetCompute: THREE.ComputeNode;
  updateComputes: readonly [THREE.ComputeNode, THREE.ComputeNode];
  rootReadbackCompute: THREE.ComputeNode;
  uniforms: {
    cameraPosition: UniformNode<"vec3", THREE.Vector3>;
    gridCenter: UniformNode<"vec2", THREE.Vector2>;
    gridIndex: UniformNode<"vec2", THREE.Vector2>;
    viewProjection: UniformNode<"mat4", THREE.Matrix4>;
    localToWorld: UniformNode<"mat4", THREE.Matrix4>;
    worldToLocal: UniformNode<"mat4", THREE.Matrix4>;
    clipMargin: UniformNode<"float", number>;
  };
  gridAxis: number;
  spacing: number;
  bladeCount: number;
  areaSize: number;
  groundY: number;
  bladeHalfHeight: number;
  bladeHalfWidth: number;
}

export interface GPUGrassLODCounts {
  near: number;
  mid: number;
  far: number;
  total: number;
}

export interface GPUGrassRenderState {
  gridCenter: readonly [number, number];
  gridIndex: readonly [number, number];
  localToWorld: readonly number[];
  viewProjection: readonly number[];
  cameraPosition: readonly [number, number, number];
  lodDistances: readonly [number, number];
  clipMargin: number;
  bladeHalfHeight: number;
  spacing: number;
  lods: readonly GPUGrassRenderTierState[];
}

export interface GPUGrassRenderTierState {
  segments: number;
  indexCount: number;
  indirectLinked: boolean;
  renderSubmissions: number;
}

/** Read-only diagnostics for rendered indirect-instance counts. */
export interface GPUGrassHandle {
  readLODCounts(): Promise<GPUGrassLODCounts>;
  /** Synchronous render-path state for diagnostics and regression gates. */
  readRenderState(): GPUGrassRenderState;
  /** GPU-written XYZ roots in local-grid index order. */
  readRootPositions(): Promise<Float64Array>;
}

export interface GPUGrassProps {
  /** Perfect-square blade count. Defaults to 724²; hard-capped at 1024². */
  blades?: number;
  /** Width and depth of the camera-following square, in local units. */
  areaSize?: number;
  /** Flat Phase 1 ground height. Terrain sampling lands in Phase 2. */
  groundY?: number;
  /** [near-to-mid, mid-to-far] distances in metres. */
  lodDistances?: readonly [number, number];
  /** Full blade-width range in metres. */
  width?: readonly [number, number];
  /** Blade-height range in metres. */
  height?: readonly [number, number];
  color?: THREE.ColorRepresentation;
  glaucousness?: number;
  veining?: number;
  roughness?: number;
  /** Shared wind uniforms. Omit for still grass. */
  wind?: WindBus;
  cullCamera?: THREE.Camera;
  visible?: boolean;
}

function finiteNumber(value: number, label: string): number {
  if (!Number.isFinite(value)) {
    throw new Error(`[@react-native-three/fiber] GPUGrass ${label} must be finite`);
  }
  return value;
}

function validateRange(
  range: readonly [number, number],
  label: string,
  minimum: number,
): readonly [number, number] {
  const low = finiteNumber(range[0], `${label}[0]`);
  const high = finiteNumber(range[1], `${label}[1]`);
  if (low < minimum || high < low) {
    throw new Error(
      `[@react-native-three/fiber] GPUGrass ${label} must be ordered and >= ${minimum}`,
    );
  }
  return [low, high];
}

function createBladeGeometry(segments: number): THREE.PlaneGeometry {
  const geometry = new THREE.PlaneGeometry(1, 1, 1, segments);
  geometry.translate(0, 0.5, 0);

  // Match bladeClump's brown-root-to-white-tip vertex gradient. The shared
  // color node depends on this exact input when it applies procedural dryness.
  const uvAttribute = geometry.attributes.uv;
  const colors = new Float32Array(uvAttribute.count * 3);
  for (let vertex = 0; vertex < uvAttribute.count; vertex++) {
    const t = uvAttribute.getY(vertex);
    colors[vertex * 3] = 0.15 + 0.85 * t;
    colors[vertex * 3 + 1] = 0.12 + 0.88 * t;
    colors[vertex * 3 + 2] = 0.08 + 0.92 * t;
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return geometry;
}

function createGrassMaterial(
  grassData: StructStorage<GrassStructElement>,
  visibleIndices: IndexStorage,
  color: THREE.ColorRepresentation,
  glaucousness: number,
  veining: number,
  roughness: number,
  wind: WindBus | undefined,
  localToWorld: UniformNode<"mat4", THREE.Matrix4>,
  worldToLocal: UniformNode<"mat4", THREE.Matrix4>,
  transformed: boolean,
): THREE.MeshStandardNodeMaterial {
  const trueIndex = visibleIndices.element(instanceIndex);
  const data = grassData.element(trueIndex);
  const bladeU = varying(uv().x, "vBladeU");
  const swayFactor = varying(uv().y, "vSwayFactor");

  const material = new THREE.MeshStandardNodeMaterial({
    color,
    roughness,
    metalness: 0,
    side: THREE.DoubleSide,
    vertexColors: true,
  });

  material.positionNode = Fn(() => {
    const position = data.get("data0").xyz;
    const shape = data.get("data1");
    const rotation = data.get("data2");
    const flex = uv().y;
    // Keep a two-percent tip instead of collapsing both top vertices onto the
    // same point. A zero-width PlaneGeometry row leaves one zero-area triangle
    // per blade; this retains the sharp read without paying for dead faces.
    const taper = float(1).sub(flex).mul(0.98).add(0.02);
    const bladeX = positionLocal.x.mul(shape.x).mul(taper);
    const bladeY = positionLocal.y.mul(shape.y);
    const rotatedX = bladeX.mul(rotation.y);
    const rotatedZ = bladeX.mul(rotation.x).negate();
    const bladePosition = position.add(vec3(rotatedX, bladeY, rotatedZ));
    if (!wind) return bladePosition;
    const worldRoot = transformed
      ? localToWorld.mul(vec4(position, 1)).xyz
      : position;
    const sway = windSwayNode(
      wind,
      worldRoot as unknown as WindNode,
      flex as unknown as WindNode,
    );
    const localSway = transformed
      ? worldToLocal.mul(vec4(sway as THREE.Node<"vec3">, 0)).xyz
      : sway as THREE.Node<"vec3">;
    return bladePosition.add(localSway);
  })();

  // PlaneGeometry's normal does not know about storage-driven yaw. Rotate its
  // +Z normal per blade, carry it into view space, then apply the same up-bias
  // that bladeClump uses. Three separate LOD materials share this function.
  const bladeNormalView = varying(
    Fn(() => {
      const rotation = data.get("data2");
      const localNormal = vec3(rotation.x, 0, rotation.y);
      const worldNormal = transformed
        ? modelNormalMatrix.mul(localNormal)
        : localNormal;
      return cameraViewMatrix.mul(vec4(worldNormal, 0)).xyz.normalize();
    })(),
    "vGPUGrassNormalView",
  );
  const upView = varying(
    Fn(() => {
      const worldUp = transformed
        ? modelNormalMatrix.mul(vec3(0, 1, 0))
        : vec3(0, 1, 0);
      return cameraViewMatrix.mul(vec4(worldUp, 0)).xyz.normalize();
    })(),
    "vGPUGrassUpView",
  );
  material.normalNode = mix(bladeNormalView, upView, 0.65).normalize();

  const glaucousnessUniform = uniform(glaucousness).setName("uGlaucousness");
  const veiningUniform = uniform(veining).setName("uVeining");
  material.colorNode = bladeColorNode(bladeU, swayFactor, veiningUniform);
  material.setupLightingModel = () => new GrassLightingModel(
    swayFactor,
    glaucousnessUniform,
  );
  return material;
}

function buildResources(options: {
  blades: number;
  areaSize: number;
  groundY: number;
  lodDistances: readonly [number, number];
  width: readonly [number, number];
  height: readonly [number, number];
  color: THREE.ColorRepresentation;
  glaucousness: number;
  veining: number;
  roughness: number;
  wind: WindBus | undefined;
}): GPUGrassResources {
  const gridAxis = gpuGrassGridAxis(options.blades);
  const bladeCount = gridAxis * gridAxis;
  const areaSize = finiteNumber(options.areaSize, "areaSize");
  if (areaSize <= 0) {
    throw new Error("[@react-native-three/fiber] GPUGrass areaSize must be > 0");
  }
  const groundY = finiteNumber(options.groundY, "groundY");
  const [nearDistance, midDistance] = validateRange(
    options.lodDistances,
    "lodDistances",
    0,
  );
  if (nearDistance === midDistance) {
    throw new Error("[@react-native-three/fiber] GPUGrass LOD distances must increase");
  }
  const [widthMin, widthMax] = validateRange(options.width, "width", 1e-4);
  const [heightMin, heightMax] = validateRange(options.height, "height", 1e-3);
  const glaucousness = finiteNumber(options.glaucousness, "glaucousness");
  const veining = finiteNumber(options.veining, "veining");
  const roughness = finiteNumber(options.roughness, "roughness");

  const spacing = areaSize / gridAxis;
  const grassData = instancedArray(
    new Float32Array(bladeCount * (GPU_GRASS_STRIDE_BYTES / 4)),
    grassStructure as never,
  ) as unknown as StructStorage<GrassStructElement>;

  const group = new THREE.Group();
  group.name = "GPUGrass";

  const uniforms = {
    cameraPosition: uniform(new THREE.Vector3()) as unknown as UniformNode<
      "vec3",
      THREE.Vector3
    >,
    gridCenter: uniform(new THREE.Vector2()) as unknown as UniformNode<
      "vec2",
      THREE.Vector2
    >,
    gridIndex: uniform(new THREE.Vector2()) as unknown as UniformNode<
      "vec2",
      THREE.Vector2
    >,
    viewProjection: uniform(new THREE.Matrix4()) as unknown as UniformNode<
      "mat4",
      THREE.Matrix4
    >,
    localToWorld: uniform(new THREE.Matrix4()) as unknown as UniformNode<
      "mat4",
      THREE.Matrix4
    >,
    worldToLocal: uniform(new THREE.Matrix4()) as unknown as UniformNode<
      "mat4",
      THREE.Matrix4
    >,
    clipMargin: uniform(0) as unknown as UniformNode<"float", number>,
  };

  const lodMaxDistances = [nearDistance, midDistance, Infinity];
  const lods = GPU_GRASS_LOD_SEGMENTS.map((segments, index): LODResources => {
    const geometry = createBladeGeometry(segments);
    const indexCount = geometry.index?.count ?? geometry.attributes.position.count;
    const drawBuffer = new THREE.IndirectStorageBufferAttribute(
      new Uint32Array([indexCount, 0, 0, 0, 0]),
      5,
    );
    geometry.setIndirect(drawBuffer);
    const drawStorage = storage(
      drawBuffer,
      drawIndirectStructure,
      1,
    ) as unknown as DrawStorage;
    const visibleIndices = instancedArray(
      new Uint32Array(bladeCount),
      "uint",
    ) as unknown as IndexStorage;
    const identityMaterial = createGrassMaterial(
      grassData,
      visibleIndices,
      options.color,
      glaucousness,
      veining,
      roughness,
      options.wind,
      uniforms.localToWorld,
      uniforms.worldToLocal,
      false,
    );
    const transformedMaterial = createGrassMaterial(
      grassData,
      visibleIndices,
      options.color,
      glaucousness,
      veining,
      roughness,
      options.wind,
      uniforms.localToWorld,
      uniforms.worldToLocal,
      true,
    );
    const mesh = new THREE.Mesh(geometry, identityMaterial);
    mesh.name = `GPUGrassLOD${index}`;
    mesh.count = bladeCount;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    const resource: LODResources = {
      segments,
      maxDistance: lodMaxDistances[index],
      visibleIndices,
      drawBuffer,
      drawStorage,
      geometry,
      materials: [identityMaterial, transformedMaterial],
      mesh,
      renderSubmissions: 0,
    };
    mesh.onBeforeRender = () => {
      resource.renderSubmissions++;
    };
    group.add(mesh);
    return resource;
  });

  const routeToLOD = (lod: LODResources) => {
    const visibleIndex = atomicAdd(
      lod.drawStorage.get("instanceCount"),
      uint(1),
    );
    lod.visibleIndices.element(visibleIndex).assign(uint(instanceIndex));
  };

  const placementFor = (index: THREE.Node<"uint">) => {
    const gridX = index.mod(uint(gridAxis));
    const gridZ = index.div(uint(gridAxis));
    const globalGrid = vec2(
      float(gridX).add(uniforms.gridIndex.x),
      float(gridZ).add(uniforms.gridIndex.y),
    );
    const jitterX = bladeHash21(globalGrid).sub(0.5).mul(spacing);
    const jitterZ = bladeHash21(globalGrid.add(vec2(71.3, 19.7)))
      .sub(0.5)
      .mul(spacing);
    const localX = float(gridX).add(0.5).div(gridAxis).sub(0.5).mul(areaSize);
    const localZ = float(gridZ).add(0.5).div(gridAxis).sub(0.5).mul(areaSize);
    return {
      globalGrid,
      localPosition: vec3(
        localX.add(uniforms.gridCenter.x).add(jitterX),
        groundY,
        localZ.add(uniforms.gridCenter.y).add(jitterZ),
      ),
    };
  };

  const createUpdateCompute = (transformed: boolean) => Fn(() => {
    const { globalGrid, localPosition } = placementFor(uint(instanceIndex));
    const worldPosition = transformed
      ? uniforms.localToWorld.mul(vec4(localPosition, 1)).xyz
      : localPosition;

    // Cull a sphere around the whole blade, not its root. clipMargin is the
    // conservative world-sphere projection against all six clip planes. A
    // tall or wind-bent blade therefore stays visible while any part crosses
    // the frustum, including when its root is below the screen.
    const localCullCenter = localPosition.add(vec3(0, heightMax * 0.5, 0));
    const cullCenter = transformed
      ? uniforms.localToWorld.mul(vec4(localCullCenter, 1)).xyz
      : localCullCenter;
    const clip = uniforms.viewProjection.mul(vec4(cullCenter, 1));
    const margin = uniforms.clipMargin;
    const inFrustum = clip.x
      .abs()
      .lessThanEqual(clip.w.add(margin))
      .and(clip.y.abs().lessThanEqual(clip.w.add(margin)))
      .and(clip.z.greaterThanEqual(margin.negate()))
      .and(clip.z.lessThanEqual(clip.w.add(margin)));

    If(inFrustum, () => {
      const seed = bladeHash21(globalGrid.add(vec2(13.1, 97.7)));
      const seed2 = bladeHash21(globalGrid.add(vec2(43.7, 37.9)));
      const width = mix(widthMin, widthMax, seed);
      const height = mix(heightMin, heightMax, seed2);
      const angle = seed.mul(Math.PI * 2);
      const data = grassData.element(instanceIndex);
      data.get("data0").assign(vec4(localPosition, seed));
      data.get("data1").assign(vec4(width, height, 0, 0));
      data.get("data2").assign(vec4(angle.sin(), angle.cos(), 0, seed2));
      data.get("data3").assign(vec4(0, 0, 0, 0));

      const distanceToCamera = length(worldPosition.sub(uniforms.cameraPosition));
      If(distanceToCamera.lessThan(nearDistance), () => {
        routeToLOD(lods[0]);
      }).ElseIf(distanceToCamera.lessThan(midDistance), () => {
        routeToLOD(lods[1]);
      }).Else(() => {
        routeToLOD(lods[2]);
      });
    });
  })().compute(bladeCount).setName(
    transformed ? "GPUGrassUpdateTransformed" : "GPUGrassUpdateIdentity",
  );
  const updateComputes = [
    createUpdateCompute(false),
    createUpdateCompute(true),
  ] as const;

  // Diagnostics run this pass only when a caller requests root readback. It
  // shares placementFor() with the render compute, so the proof covers the
  // production algorithm without adding a 32 MiB write to every frame.
  const rootReadbackCompute = Fn(() => {
    const { localPosition } = placementFor(uint(instanceIndex));
    grassData.element(instanceIndex).get("data0").assign(vec4(localPosition, 0));
  })().compute(bladeCount).setName("GPUGrassRootReadback");

  const resetCompute = Fn(() => {
    for (const lod of lods) {
      const draw = lod.drawStorage;
      draw.get("indexCount").assign(uint(lod.geometry.index?.count ?? 0));
      atomicStore(draw.get("instanceCount"), uint(0));
      draw.get("firstIndex").assign(uint(0));
      draw.get("baseVertex").assign(uint(0));
      draw.get("firstInstance").assign(uint(0));
    }
  })().compute(1).setName("GPUGrassReset");

  return {
    group,
    grassData,
    lods,
    resetCompute,
    updateComputes,
    rootReadbackCompute,
    uniforms,
    gridAxis,
    spacing,
    bladeCount,
    areaSize,
    groundY,
    bladeHalfHeight: heightMax * 0.5,
    bladeHalfWidth: widthMax * 0.5,
  };
}

function maxClipPlaneNormalLength(matrix: THREE.Matrix4): number {
  const e = matrix.elements;
  const rowX = [e[0], e[4], e[8]] as const;
  const rowY = [e[1], e[5], e[9]] as const;
  const rowZ = [e[2], e[6], e[10]] as const;
  const rowW = [e[3], e[7], e[11]] as const;
  const lengthOf = (
    a: readonly [number, number, number],
    b: readonly [number, number, number] | undefined,
    sign: number,
  ) => Math.hypot(
    a[0] + (b?.[0] ?? 0) * sign,
    a[1] + (b?.[1] ?? 0) * sign,
    a[2] + (b?.[2] ?? 0) * sign,
  );
  return Math.max(
    lengthOf(rowW, rowX, 1),
    lengthOf(rowW, rowX, -1),
    lengthOf(rowW, rowY, 1),
    lengthOf(rowW, rowY, -1),
    lengthOf(rowZ, undefined, 0),
    lengthOf(rowW, rowZ, -1),
  );
}

function matrixHasTransform(matrix: THREE.Matrix4): boolean {
  const e = matrix.elements;
  return e[0] !== 1 || e[1] !== 0 || e[2] !== 0 || e[3] !== 0 ||
    e[4] !== 0 || e[5] !== 1 || e[6] !== 0 || e[7] !== 0 ||
    e[8] !== 0 || e[9] !== 0 || e[10] !== 1 || e[11] !== 0 ||
    e[12] !== 0 || e[13] !== 0 || e[14] !== 0 || e[15] !== 1;
}

function disposeResources(resources: GPUGrassResources): void {
  resources.group.clear();
  for (const lod of resources.lods) {
    lod.geometry.dispose();
    for (const material of lod.materials) material.dispose();
    lod.visibleIndices.dispose();
    lod.drawStorage.dispose();
  }
  resources.grassData.dispose();
  resources.resetCompute.dispose();
  for (const compute of resources.updateComputes) compute.dispose();
  resources.rootReadbackCompute.dispose();
}

type AttributeRegistryRenderer = THREE.WebGPURenderer & {
  _attributes: {
    delete(attribute: THREE.BufferAttribute): unknown;
  } | null;
};

function releaseStorageBuffers(
  renderer: THREE.WebGPURenderer,
  resources: GPUGrassResources,
): void {
  // Three has no public per-attribute release API. Its own geometry cleanup
  // uses this registry: delete() destroys the GPUBuffer, removes backend state,
  // and decrements renderer.info.memory. Keep the narrow adapter here so a
  // Three change fails loudly instead of retaining 38-76 MiB per rebuild.
  const attributes = (renderer as AttributeRegistryRenderer)._attributes;
  if (!attributes || typeof attributes.delete !== "function") {
    throw new Error(
      "[@react-native-three/fiber] GPUGrass cannot release WebGPU storage buffers",
    );
  }
  attributes.delete(resources.grassData.value);
  for (const lod of resources.lods) {
    attributes.delete(lod.visibleIndices.value);
    attributes.delete(lod.drawBuffer);
  }
}

/**
 * WebGPU-only grass field. Phase 1 proves GPU placement, culling, LOD routing,
 * and indirect drawing with flat blades. The 64-byte blade record already
 * reserves Phase 2's bend, clump, terrain-normal, and character-push fields.
 */
export const GPUGrass = forwardRef<GPUGrassHandle, GPUGrassProps>(function GPUGrass({
  blades = GPU_GRASS_DEFAULT_BLADES,
  areaSize = DEFAULT_AREA_SIZE,
  groundY = 0,
  lodDistances = DEFAULT_LOD_DISTANCES,
  width = [0.025, 0.06],
  height = [0.5, 1],
  color = "#4f8a3a",
  glaucousness = 0.3,
  veining = 0.75,
  roughness = 0.85,
  wind,
  cullCamera,
  visible = true,
}: GPUGrassProps, ref) {
  const gl = useThree((state) => state.gl);
  const defaultCamera = useThree((state) => state.camera);
  const [resources, setResources] = useState<GPUGrassResources | null>(null);
  const [cameraPosition] = useState(() => new THREE.Vector3());
  const [localCameraPosition] = useState(() => new THREE.Vector3());
  const [worldToLocalMatrix] = useState(() => new THREE.Matrix4());

  useImperativeHandle(ref, () => ({
    async readLODCounts() {
      if (!resources) {
        throw new Error("[@react-native-three/fiber] GPUGrass is not ready");
      }
      const renderer = gl as unknown as THREE.WebGPURenderer;
      const buffers = await Promise.all(resources.lods.map((lod) =>
        renderer.getArrayBufferAsync(lod.drawBuffer, null, 0, 20)
      ));
      const [near, mid, far] = buffers.map((buffer) => new Uint32Array(buffer)[1]);
      return { near, mid, far, total: near + mid + far };
    },
    readRenderState() {
      if (!resources) {
        throw new Error("[@react-native-three/fiber] GPUGrass is not ready");
      }
      return {
        gridCenter: [
          resources.uniforms.gridCenter.value.x,
          resources.uniforms.gridCenter.value.y,
        ],
        gridIndex: [
          resources.uniforms.gridIndex.value.x,
          resources.uniforms.gridIndex.value.y,
        ],
        localToWorld: resources.uniforms.localToWorld.value.elements.slice(),
        viewProjection: resources.uniforms.viewProjection.value.elements.slice(),
        cameraPosition: [
          resources.uniforms.cameraPosition.value.x,
          resources.uniforms.cameraPosition.value.y,
          resources.uniforms.cameraPosition.value.z,
        ],
        lodDistances: [resources.lods[0].maxDistance, resources.lods[1].maxDistance],
        clipMargin: resources.uniforms.clipMargin.value,
        bladeHalfHeight: resources.bladeHalfHeight,
        spacing: resources.spacing,
        lods: resources.lods.map((lod) => ({
          segments: lod.segments,
          indexCount: lod.geometry.index?.count ?? 0,
          indirectLinked: lod.geometry.getIndirect() === lod.drawBuffer,
          renderSubmissions: lod.renderSubmissions,
        })),
      };
    },
    async readRootPositions() {
      if (!resources) {
        throw new Error("[@react-native-three/fiber] GPUGrass is not ready");
      }
      const renderer = gl as unknown as THREE.WebGPURenderer;
      await renderer.computeAsync(resources.rootReadbackCompute);
      const buffer = await renderer.getArrayBufferAsync(resources.grassData.value);
      const records = new Float32Array(buffer);
      const roots = new Float64Array(resources.bladeCount * 3);
      const stride = GPU_GRASS_STRIDE_BYTES / 4;
      for (let index = 0; index < resources.bladeCount; index++) {
        const source = index * stride;
        const target = index * 3;
        roots[target] = records[source];
        roots[target + 1] = records[source + 1];
        roots[target + 2] = records[source + 2];
      }
      return roots;
    },
  }), [gl, resources]);

  useLayoutEffect(() => {
    if (typeof (gl as { compute?: unknown }).compute !== "function") {
      throw new Error("[@react-native-three/fiber] GPUGrass requires WebGPU");
    }
    const built = buildResources({
      blades,
      areaSize,
      groundY,
      lodDistances,
      width,
      height,
      color,
      glaucousness,
      veining,
      roughness,
      wind,
    });
    setResources(built);
    return () => {
      disposeResources(built);
      releaseStorageBuffers(gl as unknown as THREE.WebGPURenderer, built);
    };
  }, [
    gl,
    blades,
    areaSize,
    groundY,
    lodDistances[0],
    lodDistances[1],
    width[0],
    width[1],
    height[0],
    height[1],
    color,
    glaucousness,
    veining,
    roughness,
    wind,
  ]);

  useFrame(() => {
    if (!resources || !visible) return;
    const camera = cullCamera ?? defaultCamera;
    camera.updateMatrixWorld();
    resources.group.updateWorldMatrix(true, false);
    camera.getWorldPosition(cameraPosition);
    resources.uniforms.cameraPosition.value.copy(cameraPosition);
    resources.uniforms.localToWorld.value.copy(resources.group.matrixWorld);
    const transformed = matrixHasTransform(resources.group.matrixWorld);
    const transformIndex = transformed ? 1 : 0;
    for (const lod of resources.lods) {
      const material = lod.materials[transformIndex];
      if (lod.mesh.material !== material) lod.mesh.material = material;
    }
    worldToLocalMatrix.copy(resources.group.matrixWorld).invert();
    resources.uniforms.worldToLocal.value.copy(worldToLocalMatrix);
    resources.uniforms.viewProjection.value.multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    );
    const windDisplacement = Math.abs(Number(wind?.strength.value ?? 0));
    finiteNumber(windDisplacement, "wind strength");
    const localBladeRadius = Math.hypot(
      resources.bladeHalfHeight,
      resources.bladeHalfWidth,
    );
    const bladeRadius = localBladeRadius * resources.group.matrixWorld.getMaxScaleOnAxis() +
      windDisplacement;
    resources.uniforms.clipMargin.value = bladeRadius *
      maxClipPlaneNormalLength(resources.uniforms.viewProjection.value);

    localCameraPosition.copy(cameraPosition).applyMatrix4(worldToLocalMatrix);
    const gridX = Math.round(localCameraPosition.x / resources.spacing);
    const gridZ = Math.round(localCameraPosition.z / resources.spacing);
    resources.uniforms.gridIndex.value.set(gridX, gridZ);
    resources.uniforms.gridCenter.value.set(
      gridX * resources.spacing,
      gridZ * resources.spacing,
    );

    const renderer = gl as unknown as THREE.WebGPURenderer;
    renderer.compute(resources.resetCompute);
    renderer.compute(resources.updateComputes[transformIndex]);
  });

  return resources ? <primitive object={resources.group} visible={visible} /> : null;
});

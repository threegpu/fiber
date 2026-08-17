import * as THREE from "three";
// Node material classes live on the webgpu entry; metro's withThreeFiber
// resolves "three" there too, so both specifiers are one module at runtime.
import {
  EventNode,
  PhysicalLightingModel,
  type Node,
} from "three/webgpu";
import {
  buffer,
  cameraViewMatrix,
  diffuseColor,
  Fn,
  If,
  instanceIndex,
  instancedBufferAttribute,
  instancedDynamicBufferAttribute,
  mat4,
  materialColor,
  mix,
  modelWorldMatrix,
  normalView,
  positionViewDirection,
  varying,
  vec2,
  vec3,
  vec4,
  vertexColor,
} from "three/tsl";

const instanceMatrixAttributeBuffers = new WeakMap<
  THREE.InstancedBufferAttribute,
  THREE.InstancedInterleavedBuffer
>();

/** Mirror Three's own size-aware instance matrix node. Small batches fit in a
 * uniform buffer; production grass does not, so it must use four attributes. */
export function currentInstanceMatrixNode(
  object: THREE.InstancedMesh,
  builder: unknown,
): Node<"mat4"> {
  const matrices = object.instanceMatrix;
  const matrixCount = Math.max(matrices.count, 1);
  // NodeBuilder implements this at runtime; @types/three omits it.
  const uniformBufferLimit = (builder as { getUniformBufferLimit(): number })
    .getUniformBufferLimit();
  if (matrixCount * 16 * 4 <= uniformBufferLimit) {
    return (buffer(matrices.array, "mat4", matrixCount) as unknown as {
      element(index: Node<"uint">): Node<"mat4">;
    }).element(instanceIndex);
  }

  let interleaved = instanceMatrixAttributeBuffers.get(matrices);
  if (!interleaved) {
    interleaved = new THREE.InstancedInterleavedBuffer(matrices.array, 16, 1);
    instanceMatrixAttributeBuffers.set(matrices, interleaved);
  }
  const attribute = matrices.usage === THREE.DynamicDrawUsage
    ? instancedDynamicBufferAttribute
    : instancedBufferAttribute;
  const matrix = mat4(
    attribute(interleaved, "vec4", 16, 0),
    attribute(interleaved, "vec4", 16, 4),
    attribute(interleaved, "vec4", 16, 8),
    attribute(interleaved, "vec4", 16, 12),
  ) as Node<"mat4">;

  // The fallback attributes share the source array but carry their own upload
  // version, so mirror Three's per-frame synchronization for moving instances.
  const sync = new EventNode(EventNode.FRAME as typeof EventNode.OBJECT, () => {
    interleaved.clearUpdateRanges();
    interleaved.updateRanges.push(...matrices.updateRanges);
    if (matrices.version !== interleaved.version) interleaved.version = matrices.version;
  }) as unknown as { toStack(): void };
  sync.toStack();
  return matrix;
}

/** The current object's local up direction in view space. SphereScatter rotates
 * every instance independently, so global Y is not a meaningful grass normal. */
export function grassUpViewNode(): Node<"vec3"> {
  return varying(
    Fn((builder) => {
      const object = builder.object as THREE.InstancedMesh;
      const up = vec4(0, 1, 0, 0);
      if (object.isInstancedMesh && object.instanceMatrix) {
        const instanceMatrix = currentInstanceMatrixNode(object, builder);
        return cameraViewMatrix
          .mul(modelWorldMatrix)
          .mul(instanceMatrix)
          .mul(up)
          .xyz
          .normalize();
      }
      return cameraViewMatrix.mul(modelWorldMatrix).mul(up).xyz.normalize();
    })(),
    "vGrassUpView",
  ) as Node<"vec3">;
}

/** The MaterialX helper uses 3D Perlin math for a vec2 input. On the measured
 * field, even two octaves cost 23.4% of frame rate. These two-dimensional value
 * noise blocks are the brief's allowed fallback and match the Gaia reference
 * math. Gaia's MIT notice ships in THIRD_PARTY_NOTICES.md. */
export const bladeHash21 = Fn(([point]: [Node<"vec2">]) => {
  const p = point.mul(vec2(123.34, 456.21)).fract().toVar();
  p.addAssign(p.dot(p.add(45.32)));
  return p.x.mul(p.y).fract();
});

export const bladeNoise = Fn(([point]: [Node<"vec2">]) => {
  const cell = point.floor();
  const f = point.fract();
  const eased = f.mul(f).mul(f.mul(-2).add(3));
  const a = bladeHash21(cell);
  const b = bladeHash21(cell.add(vec2(1, 0)));
  const c = bladeHash21(cell.add(vec2(0, 1)));
  const d = bladeHash21(cell.add(vec2(1, 1)));
  return mix(mix(a, b, eased.x), mix(c, d, eased.x), eased.y);
});

/** Two octaves, normalized by their 0.5 + 0.25 amplitude sum. */
export function bladeFbm01(x: Node<"float">, y: Node<"float">): Node<"float"> {
  const p = vec2(x, y);
  return bladeNoise(p)
    .mul(0.5)
    .add(bladeNoise(p.mul(2)).mul(0.25))
    .div(0.75)
    .clamp(0, 1) as Node<"float">;
}

/**
 * Per-fragment blade albedo. NodeMaterial applies the geometry's vertex colour
 * after colorNode, so the straw target is divided by that same non-zero blade
 * gradient here. The outer multiply restores it exactly and leaves dryness
 * mixed after the brown-root-to-white-tip gradient, as the reference requires.
 */
export function bladeColorNode(
  bladeU: Node<"float">,
  swayFactor: Node<"float">,
  veining: Node<"float">,
): Node<"vec3"> {
  return Fn(() => {
    const output = materialColor.rgb.toVar();
    const amount = veining.clamp(0, 1);
    If(amount.greaterThan(0), () => {
      const warp = bladeFbm01(bladeU.mul(4), swayFactor.mul(6));
      const veinCount = amount.mul(10).add(7);
      const tipFrequency = veinCount.mul(swayFactor.mul(-0.3).add(1));
      const stripeWave = bladeU
        .mul(tipFrequency)
        .mul(Math.PI * 2)
        .add(warp.mul(1.5))
        .sin()
        .mul(0.5)
        .add(0.5)
        .clamp(0, 1)
        .pow(2);
      const stripeContrast = mix(
        1,
        amount.mul(-0.16).add(1),
        stripeWave,
      );
      const stripe = mix(
        1,
        stripeContrast,
        swayFactor.smoothstep(0.04, 0.18),
      );

      const midribWidth = swayFactor.oneMinus().mul(0.05).add(0.06);
      const midribDistance = bladeU.sub(0.5).abs().div(midribWidth).clamp(0, 1);
      const midrib = midribDistance
        .mul(midribDistance)
        .mul(midribDistance.mul(-2).add(3))
        .oneMinus();
      const midribMul = mix(1, 0.78, midrib.mul(amount));

      const fibre = bladeFbm01(bladeU.mul(3), swayFactor.mul(22));
      const fibreMul = mix(1, mix(0.92, 1.08, fibre), amount.mul(0.5));
      const textured = materialColor.rgb.mul(stripe).mul(midribMul).mul(fibreMul);

      const edge = bladeU.sub(0.5).abs().mul(2).smoothstep(0.78, 1);
      const tip = swayFactor.smoothstep(0.8, 1);
      const drynessNoise = bladeFbm01(bladeU.mul(2), swayFactor.mul(8));
      const dry = edge
        .max(tip)
        .mul(amount)
        .mul(drynessNoise.mul(0.4).add(0.6))
        .mul(0.5)
        .clamp(0, 0.55);

      const bladeGradient = vertexColor().rgb.max(1e-4);
      const strawBeforeVertexColor = vec3(0.34, 0.27, 0.1).div(bladeGradient);
      output.assign(mix(textured, strawBeforeVertexColor, dry));
    });
    return output;
  })() as Node<"vec3">;
}

type DirectLight = Parameters<PhysicalLightingModel["direct"]>[0];
type LightingBuilder = Parameters<PhysicalLightingModel["direct"]>[1];

/**
 * Grass keeps the standard physical model and adds three small direct-light
 * terms. Keeping them in one model is the TSL equivalent of one
 * `lights_fragment_end` injection: each term sees the same light direction,
 * colour, final shading normal and reflected-light accumulator.
 */
export class GrassLightingModel extends PhysicalLightingModel {
  constructor(
    private readonly swayFactor: Node<"float">,
    private readonly glaucousness: Node<"float">,
  ) {
    super();
  }

  override direct(light: DirectLight, builder: LightingBuilder): void {
    super.direct(light, builder);

    // The reference treatment belongs to the sun. Point and spot lights keep
    // the standard physical response instead of gaining an artificial halo.
    const source = light.lightNode as unknown as {
      light?: { isDirectionalLight?: boolean };
    };
    if (source.light?.isDirectionalLight !== true) return;

    const lightDirection = light.lightDirection as Node<"vec3">;
    const lightColor = light.lightColor as Node<"vec3">;
    const directDiffuse = light.reflectedLight.directDiffuse as Node<"vec3">;
    const dotNL = normalView.dot(lightDirection);
    const wrapDot = dotNL.add(0.5).div(1.5);
    const wrapDiffuse = wrapDot.max(0).pow(2);
    const standardDiffuse = dotNL.max(0).pow(2);
    const wrapExtra = wrapDiffuse.sub(standardDiffuse).mul(0.6).max(0);
    directDiffuse.addAssign(
      lightColor.mul(diffuseColor.rgb).mul(wrapExtra),
    );

    const backDot = positionViewDirection.dot(lightDirection.negate()).max(0);
    const translucency = backDot.pow(4).mul(0.5);
    directDiffuse.addAssign(
      lightColor
        .mul(vec3(0.55, 0.75, 0.3))
        .mul(translucency)
        .mul(this.swayFactor),
    );
  }

  override indirect(builder: LightingBuilder): void {
    super.indirect(builder);

    // This is intentionally added once, after direct lights have accumulated.
    // Adding it in direct() would multiply the rim by the scene's light count.
    const fresnel = normalView
      .dot(positionViewDirection)
      .max(0)
      .oneMinus()
      .pow(3);
    const context = builder.context as {
      reflectedLight: { directSpecular: Node<"vec3"> };
    };
    context.reflectedLight.directSpecular.addAssign(
      this.glaucousness.mul(0.04).mul(fresnel).mul(vec3(0.85, 0.92, 1)),
    );
  }
}

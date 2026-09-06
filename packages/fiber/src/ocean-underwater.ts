// Underwater view: surface height probe + full-frame fog + Snell's window.
// When the camera is below the water surface (NdotV < 0), the fragment
// shows either the sky refracted through the surface (Snell's window)
// or scattered underwater light (total internal reflection at steep angles).
// Ported from vendor/abyssal-ocean (MIT, squall01337).

import { ReadbackBuffer, Vector2 } from "three/webgpu";
import type { BufferAttribute, WebGPURenderer } from "three/webgpu";
import {
  Fn,
  float,
  vec3,
  vec4,
  uniform,
  texture,
  length,
  attributeArray,
  normalize,
  refract,
  dot,
  mix,
  clamp,
  step,
  If,
  abs,
  exp,
  screenUV,
  getViewPosition,
} from "three/tsl";
import type { CascadeOutput } from "./ocean-fft";

// ── Surface height probe ──────────────────────────────────────────────

/**
 * Reads the displaced ocean height without waiting in the frame loop.
 * Call update() after OceanFFT.evolve(); height() is the last completed
 * readback, usually 1–2 frames old (longer when the GPU is busy).
 *
 * FFT displacement is Lagrangian: horizontal motion moves a grid vertex
 * away from its sampling point. Four fixed-point steps recover that point
 * before reading height. A poor solve returns NaN instead of a false surface.
 * This probes the continuous displacement field, not the mesh's triangles;
 * coarse geometry, extra mesh transforms, and folded waves can differ.
 */
export class HeightProbe {
  private target: any = uniform(new Vector2());
  private output = attributeArray(1, "vec4");
  private readback = new ReadbackBuffer(16);
  private compute: any;
  private computeGroup: any[];
  private attributes: { delete(attribute: BufferAttribute): unknown };
  private pending = false;
  private disposed = false;
  private generation = 0;
  private submittedGeneration = 0;
  private surfaceY = NaN;

  /**
   * Use an initialized WebGPURenderer and the same cascades and level as
   * the ocean material. Tolerance is horizontal error in world units (0.1).
   * Recreate the probe if cascade textures, length scales, or level change.
   * The caller owns the renderer and cascade textures.
   */
  constructor(
    private renderer: WebGPURenderer,
    cascades: CascadeOutput[],
    level = 0,
    private tolerance = 0.1,
  ) {
    if (!renderer.hasInitialized()) {
      throw new Error("HeightProbe requires an initialized WebGPURenderer");
    }
    if (!Number.isFinite(level) || !Number.isFinite(tolerance) || tolerance < 0) {
      throw new RangeError("HeightProbe requires a finite level and nonnegative tolerance");
    }
    if (cascades.some((c) => !Number.isFinite(c.lengthScale) || c.lengthScale <= 0)) {
      throw new RangeError("HeightProbe requires positive finite cascade length scales");
    }

    // r185 does not release storage attributes through BufferAttribute.dispose().
    // Match GPUGrass's narrow cleanup adapter; readback uses only the public API.
    const attributes = (renderer as WebGPURenderer & {
      _attributes: { delete(attribute: BufferAttribute): unknown } | null;
    })._attributes;
    if (!attributes || typeof attributes.delete !== "function") {
      throw new Error("HeightProbe cannot release WebGPU storage buffers");
    }
    this.attributes = attributes;

    const inputs = cascades.map((c) => ({
      displacement: c.displacement,
      lengthScale: c.lengthScale,
    }));
    const displacementAt = (p: any) => {
      const displacement: any = vec3(0).toVar();
      for (const c of inputs) {
        displacement.addAssign(
          texture(c.displacement, p.div(c.lengthScale)).level(float(0)).xyz,
        );
      }
      return displacement;
    };

    this.compute = Fn(() => {
      const p: any = this.target.toVar();
      for (let i = 0; i < 4; i++) {
        const displacement = displacementAt(p);
        p.assign(this.target.sub(displacement.xz));
      }
      const displacement = displacementAt(p);
      const residual = length(p.add(displacement.xz).sub(this.target));
      this.output.element(0).assign(
        vec4(displacement.y.add(level), residual, p.x, p.y),
      );
    })().compute(1, [1]);
    this.computeGroup = [this.compute];
  }

  /**
   * Submits one sample synchronously. Calls during a pending readback are
   * skipped; the next frame supplies a fresh position. No request queue grows.
   */
  update(cameraXZ: { x: number; z: number }): void {
    if (this.disposed) return;
    if (!Number.isFinite(cameraXZ.x) || !Number.isFinite(cameraXZ.z)) {
      this.reset();
      return;
    }
    if (this.pending) return;

    this.target.value.set(cameraXZ.x, cameraXZ.z);
    this.submittedGeneration = this.generation;
    this.pending = true;
    try {
      this.renderer.compute(this.computeGroup);
      this.renderer.getArrayBufferAsync(this.output.value, this.readback)
        .then(this.complete, this.fail);
    } catch (error) {
      this.fail(error);
    }
  }

  /** Returns NaN before the first result, after reset/dispose, or on failure. */
  height(): number {
    return this.surfaceY;
  }

  /**
   * Invalidates the cached height and any pending result after a teleport.
   * The old readback still drains before another update can reuse its buffer.
   */
  reset(): void {
    this.generation++;
    this.surfaceY = NaN;
  }

  /** Stops sampling; releases owned resources once any readback has settled. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.reset();
    if (!this.pending) this.releaseResources();
  }

  // Reuse the callbacks and GPU staging buffer. Mapping supplies a new range
  // each time, so its typed view must be created and consumed before release.
  private complete = (result: ReadbackBuffer): void => {
    if (!this.disposed && this.submittedGeneration === this.generation) {
      const values = result.buffer === null ? null : new Float32Array(result.buffer);
      this.surfaceY = values !== null && values.length === 4 &&
        Number.isFinite(values[0]) && Number.isFinite(values[1]) &&
        Number.isFinite(values[2]) && Number.isFinite(values[3]) &&
        values[1] >= 0 && values[1] <= this.tolerance ? values[0] : NaN;
    }
    this.readback.release();
    this.pending = false;
    if (this.disposed) this.releaseResources();
  };

  private fail = (error: unknown): void => {
    this.surfaceY = NaN;
    // A rejected map can leave the staging buffer reserved. Destroy it so
    // the next update can retry with the same ReadbackBuffer descriptor.
    this.readback.dispose();
    this.pending = false;
    if (this.disposed) this.releaseResources();
    else console.warn("HeightProbe readback failed", error);
  };

  private releaseResources(): void {
    this.compute.dispose();
    this.attributes.delete(this.output.value);
    this.readback.dispose();
  }
}

// ── Underwater fog ────────────────────────────────────────────────────

/**
 * Composites underwater fog over scene color, raw depth, and view-space Z.
 * The caller owns the scene pass; this function only builds color nodes.
 * Submerged is a 0–1 amount: zero leaves the scene unchanged, one applies
 * full fog. Intermediate amounts fade the fog contribution at the waterline.
 *
 * Perspective depth measures distance along the camera axis. Correct it
 * to distance along each pixel's ray so fog stays consistent at wide angles.
 * Fully submerged background pixels receive full tint with either depth mode.
 * Alpha passes through unchanged, including for the background.
 *
 * Supply viewZ from scenePass.getViewZNode() and the matching perspective
 * camera's inverse projection. View Z is negative in front of the camera.
 * Raw depth is used only to identify the background, in the renderer's depth
 * convention (not logarithmic).
 * Color and tint are linear; absorption and density must be nonnegative.
 * Absorption is per channel (blue absorbs least), in inverse world units;
 * density scales it. The default depth clear value must be in use.
 */
export function underwaterFog(
  sceneColor: any,
  depth: any,
  viewZ: any,
  inverseProjection: any,
  absorption: any,
  tintColor: any,
  density: any,
  submerged: any,
): any {
  return Fn((builder) => {
    const color: any = vec4(sceneColor).toVar();
    const amount: any = clamp(submerged, 0, 1).toVar();
    If(amount.greaterThan(0), () => {
      const background = builder.renderer.reversedDepthBuffer === true
        ? depth.lessThanEqual(0)
        : depth.greaterThanEqual(1);
      If(background, () => {
        color.assign(vec4(tintColor, sceneColor.a));
      }).Else(() => {
        const rayPoint: any = getViewPosition(screenUV, float(0.5), inverseProjection);
        const distance: any = viewZ.negate()
          .mul(length(rayPoint).div(abs(rayPoint.z))).toVar();

        // Scalar channels avoid @types/three's vector exp/mix overloads.
        const fogAmount = (coefficient: any) => float(1).sub(
          exp(coefficient.mul(density).mul(distance).negate()),
        );
        color.assign(vec4(
          mix(sceneColor.r, tintColor.r, fogAmount(absorption.r)),
          mix(sceneColor.g, tintColor.g, fogAmount(absorption.g)),
          mix(sceneColor.b, tintColor.b, fogAmount(absorption.b)),
          sceneColor.a,
        ));
      });
      color.assign(vec4(
        mix(sceneColor.r, color.r, amount),
        mix(sceneColor.g, color.g, amount),
        mix(sceneColor.b, color.b, amount),
        sceneColor.a,
      ));
    });
    return color;
  })();
}

// ── Underwater color ──────────────────────────────────────────────────

// Returns the underwater color for a fragment viewed from below the surface.
// Call this in the ocean material's colorNode when dot(N, V) < 0.
export function underwaterColor(
  N: any,
  V: any,
  skyColorFn: (dir: any) => any,
  scatterColor: any,
  foamShaded: any,
  foamCoverage: any,
) {
  return Fn(() => {
    const Nb = N.negate();
    const rr = refract(V.negate(), Nb, float(1.333));

    const notTIR = step(float(1e-6), dot(rr, rr));
    const tirCol = scatterColor.mul(0.85);
    const refractedCol = skyColorFn(normalize(rr.add(vec3(0, 1e-6, 0))))
      .mul(0.92)
      .add(scatterColor.mul(0.1));

    const base = mix(tirCol, refractedCol, notTIR);
    return mix(base, foamShaded.mul(0.8), foamCoverage.mul(0.6));
  })();
}

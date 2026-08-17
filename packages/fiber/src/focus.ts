// Focus — shared lens state for post-processing and progressive LOD.
//
// Like WindBus, this owns ONE set of uniform node objects. A camera tick writes
// them once; every effect or material that holds those nodes sees the update by
// identity, without rebuilding its TSL graph.

import { uniform } from "three/tsl";
import * as THREE from "three";

export interface FocusConfig {
  /** Focus mode: "auto" tracks camera gaze, a number pins focus distance. */
  mode: "auto" | number;
  /** Lens aperture — controls blur strength. Higher = more blur at distance. */
  aperture: number;
  /** Maximum blur radius in pixels. Caps the bokeh size. */
  maxBlur: number;
  /** Spring damping time in seconds for the focus point (0 = instant). */
  smoothing: number;
}

export const FOCUS_DEFAULTS: FocusConfig = {
  mode: 40,
  aperture: 0.008,
  maxBlur: 5,
  smoothing: 0.3,
};

const SENSOR_HEIGHT_M = 0.024;
const DEFAULT_FOV_DEGREES = 75;
const AUTO_FALLBACK_DISTANCE_M = 50;
const AUTO_MAX_DISTANCE_M = 500;
const AUTO_MARCH_SAMPLES = 20;
const AUTO_MARCH_STEP_M = AUTO_MAX_DISTANCE_M / AUTO_MARCH_SAMPLES;

// Pin uniform types by inference. Three's exported TSL generics are not stable
// enough to name at a strict public boundary (the same constraint as WindBus).
const numberUniform = (value: number) => uniform(value);
const vectorUniform = (value: THREE.Vector3) => uniform(value);
type NumberUniform = ReturnType<typeof numberUniform>;
type VectorUniform = ReturnType<typeof vectorUniform>;

export interface FocusBus {
  /** World-space focus point (where the camera is looking at). */
  focusPoint: VectorUniform;
  /** Camera-to-focus distance in world units. */
  focusDistance: NumberUniform;
  /** Aperture uniform. */
  aperture: NumberUniform;
  /** Max blur uniform. */
  maxBlur: NumberUniform;
  /** Focal length uniform (derived from camera fov). */
  focalLength: NumberUniform;
  /** Write config once. */
  set(cfg: FocusConfig): void;
  /** Update shared lens state from the current camera. */
  tick(camera: THREE.Camera, dt: number, heightAt?: (x: number, z: number) => number): void;
}

function focalLengthForFov(fovDegrees: number): number {
  return 0.5 * SENSOR_HEIGHT_M / Math.tan(THREE.MathUtils.degToRad(fovDegrees) / 2);
}

/** Make the shared focus uniform bus. */
export function createFocusBus(cfg: FocusConfig = FOCUS_DEFAULTS): FocusBus {
  let current: FocusConfig = { ...cfg };
  const origin = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const sample = new THREE.Vector3();
  const initialDistance = typeof cfg.mode === "number" && Number.isFinite(cfg.mode)
    ? Math.max(0, cfg.mode)
    : AUTO_FALLBACK_DISTANCE_M;

  const bus: FocusBus = {
    focusPoint: uniform(new THREE.Vector3(0, 0, -initialDistance)),
    focusDistance: uniform(initialDistance),
    aperture: uniform(cfg.aperture),
    maxBlur: uniform(cfg.maxBlur),
    focalLength: uniform(focalLengthForFov(DEFAULT_FOV_DEGREES)),
    set(next: FocusConfig) {
      current = { ...next };
      bus.aperture.value = next.aperture;
      bus.maxBlur.value = next.maxBlur;
    },
    tick(camera: THREE.Camera, dt: number, heightAt?: (x: number, z: number) => number) {
      camera.getWorldPosition(origin);
      camera.getWorldDirection(direction);

      let targetDistance: number;
      if (typeof current.mode === "number") {
        targetDistance = Number.isFinite(current.mode) ? Math.max(0, current.mode) : AUTO_FALLBACK_DISTANCE_M;
      } else if (!heightAt) {
        targetDistance = AUTO_FALLBACK_DISTANCE_M;
      } else {
        targetDistance = AUTO_MAX_DISTANCE_M;
        for (let i = 1; i <= AUTO_MARCH_SAMPLES; i++) {
          const distance = i * AUTO_MARCH_STEP_M;
          sample.copy(origin).addScaledVector(direction, distance);
          if (sample.y < heightAt(sample.x, sample.z)) {
            targetDistance = distance;
            break;
          }
        }
      }

      const smoothing = current.smoothing;
      if (!(smoothing > 0)) {
        bus.focusDistance.value = targetDistance;
      } else {
        const elapsed = Number.isFinite(dt) ? Math.max(0, dt) : 0;
        const alpha = 1 - Math.exp(-elapsed / smoothing);
        bus.focusDistance.value += (targetDistance - bus.focusDistance.value) * alpha;
      }

      bus.focusPoint.value.copy(origin).addScaledVector(direction, bus.focusDistance.value);

      const perspective = camera as THREE.PerspectiveCamera;
      if (perspective.isPerspectiveCamera && Number.isFinite(perspective.fov) && perspective.fov > 0 && perspective.fov < 180) {
        bus.focalLength.value = focalLengthForFov(perspective.fov);
      }
    },
  };
  return bus;
}

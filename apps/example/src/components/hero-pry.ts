// How the hero mark is pried open (plan:site X1.4), kept apart from the scene so a test can drive it
// without a GPU. The magician's rule (Ty, 2026-10-18): the mark only shows how it is built when
// someone pries it. At rest and under hover it never turns in depth. A drag turns it and pulls its
// four pieces apart; letting go springs it back to the exact front pose.
import * as THREE from "three";

/** The most the mark turns, in radians, however far the pointer is dragged. */
export const MAX_TURN = 1;
/** How far a piece travels from its place at full pull, in scene units (the mark spans about 3.6). */
export const SPREAD = 1;

const TURN_PER_UNIT = 2.5; // radians per drag distance, with distance in shorter-screen-side units
const PULL_PER_UNIT = 3; // full pull at a third of the shorter side
const FOLLOW_FREQ = 22; // rad/s: how fast the mark follows a finger
const RETURN_FREQ = 12; // rad/s: the spring that brings it home
const MAX_STEP = 0.1; // a longer frame (a hitch) is simulated as this long
const SUBSTEP = 1 / 240;

interface Axis {
  x: number;
  v: number;
  to: number;
  /** Damping ratio once let go: below 1 it overshoots a little, 1 does not. */
  bounce: number;
}

export interface Pry {
  /** The pointer that holds the mark, or null. One pointer at a time: a second finger is ignored. */
  pointer: number | null;
  grabbed: boolean;
  yaw: Axis;
  pitch: Axis;
  pull: Axis;
}

const axis = (bounce: number): Axis => ({ x: 0, v: 0, to: 0, bounce });
const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));

export function createPry(): Pry {
  // The pieces never pass through each other on the way home: pull has no bounce.
  return { pointer: null, grabbed: false, yaw: axis(0.4), pitch: axis(0.4), pull: axis(1) };
}

/** Pointer `id` took hold of the mark. False when another pointer already holds it. */
export function grab(p: Pry, id: number): boolean {
  if (p.pointer !== null) return false;
  p.pointer = id;
  p.grabbed = true;
  return true;
}

/** Pointer `id` moved (ox, oy) from where it grabbed the mark, in shorter-screen-side units, y up. */
export function drag(p: Pry, id: number, ox: number, oy: number) {
  if (p.pointer !== id) return; // hover, or a second finger, must not turn the mark
  if (!Number.isFinite(ox) || !Number.isFinite(oy)) return;
  p.yaw.to = clamp(ox * TURN_PER_UNIT, MAX_TURN);
  p.pitch.to = clamp((0 - oy) * TURN_PER_UNIT, MAX_TURN);
  p.pull.to = Math.min(1, Math.hypot(ox, oy) * PULL_PER_UNIT);
}

/** Pointer `id` let go (or was cancelled). Any other pointer's release is ignored. */
export function release(p: Pry, id: number) {
  if (p.pointer !== id) return;
  p.pointer = null;
  p.grabbed = false;
  p.yaw.to = 0;
  p.pitch.to = 0;
  p.pull.to = 0;
}

/**
 * Let go if the pointer that holds the mark no longer holds R3F's capture. A cancelled touch, a lost
 * capture: R3F drops the capture and never calls the object's handlers, so the mark would stay
 * held, and refuse every later grab. `holds` asks R3F. (A window that loses focus is covered only
 * when the browser then fires lostpointercapture.)
 */
export function dropIfLost(p: Pry, holds: (id: number) => boolean) {
  if (p.pointer !== null && !holds(p.pointer)) release(p, p.pointer);
}

export const atFront = (p: Pry) => [p.yaw, p.pitch, p.pull].every((a) => a.x === 0 && a.v === 0);

function spring(a: Axis, freq: number, ratio: number, dt: number) {
  const accel = freq * freq * (a.to - a.x) - 2 * ratio * freq * a.v;
  a.v += accel * dt;
  a.x += a.v * dt;
}

/** Advance the spring by dt seconds. Landing on the front pose is exact, not approached forever. */
export function step(p: Pry, dt: number) {
  let left = Math.min(dt, MAX_STEP);
  while (left > 1e-9) {
    const h = Math.min(SUBSTEP, left);
    left -= h;
    for (const a of [p.yaw, p.pitch, p.pull]) spring(a, p.grabbed ? FOLLOW_FREQ : RETURN_FREQ, p.grabbed ? 1 : a.bounce, h);
  }
  if (p.grabbed) return;
  for (const a of [p.yaw, p.pitch, p.pull]) {
    if (a.to === 0 && Math.abs(a.x) < 1e-4 && Math.abs(a.v) < 1e-3) {
      a.x = 0;
      a.v = 0;
    }
  }
}

export interface Piece {
  object: THREE.Object3D;
  /** Where the piece sits in the assembled mark. */
  rest: THREE.Vector3;
  /** The unit direction it moves when pulled, away from the middle of the mark. */
  dir: THREE.Vector3;
}

/** Each mesh under `root` is a piece. `root` must not be in a scene with a moved parent yet. */
export function piecesOf(root: THREE.Object3D): Piece[] {
  root.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  const middle = new THREE.Box3().setFromObject(root).getCenter(new THREE.Vector3());
  return meshes.map((object) => {
    const dir = new THREE.Box3().setFromObject(object).getCenter(new THREE.Vector3()).sub(middle);
    return { object, rest: object.position.clone(), dir: dir.lengthSq() > 0 ? dir.normalize() : new THREE.Vector3(0, 0, 1) };
  });
}

/**
 * One frame of the mark's pose. In the picture plane it floats and sways on its own; turning in
 * depth (rotation.x, rotation.y) and spreading the pieces come only from `pry`.
 */
export function poseMark(group: THREE.Object3D, pieces: Piece[], pry: Pry, t: number) {
  group.position.y = Math.sin(t * 0.6) * 0.06;
  group.rotation.z = Math.sin(t * 0.25) * 0.03;
  group.rotation.x = pry.pitch.x;
  group.rotation.y = pry.yaw.x;
  for (const piece of pieces) piece.object.position.copy(piece.rest).addScaledVector(piece.dir, pry.pull.x * SPREAD);
}

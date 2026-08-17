import * as CANNON from "cannon-es";

// The hover-craft force model, shared by the player and the AI pilots — one
// physics, so races are fair and collisions are honest. Height and attitude
// are decoupled: a central spring at the COM holds ride height (sensing the
// ground under AND ahead of the craft), an attitude controller keeps it
// level, yaw is rate-steered, lateral grip fakes rails, damping caps speed.
//
// This is a subpath entry (@react-native-three/fiber/hover-physics): cannon-es
// is an optional peer dependency and never touches the package barrel. Drive
// it from useFrame with a fixed-timestep world.step and any ground function —
// a HeightProvider's heightAt is the natural fit.
export const RIDE_HEIGHT = 1.4; // target gap from craft center to the ground
export const LOOKAHEAD: [number, number] = [0.25, 0.5]; // sensing horizons (s)
export const LOOKAHEAD_MAX = 50; // clamp sensing distance (m)
export const STIFFNESS = 300; // height spring k
export const DAMPING = 45; // height spring damping
export const MASS = 6;
export const ATT_K = 80; // attitude righting strength (toward world-up)
export const ATT_C = 20; // attitude angular damping (pitch/roll only)
// Speed is the risk: full lever (~33 m/s) is more than the steering wants —
// racing pace is ~half to two-thirds throttle; the lever is the skill.
// (275 was Ty-tested and ruled overboard: "I just tap A and fly by the ring.")
export const THRUST = 140; // forward force per unit throttle
export const BOOST_MULT = 2.4; // boost thrust multiplier
export const VERT_THRUST = 75; // climb/dive force per unit vertical input
export const YAW_RATE = 2.0; // target yaw rate at full steer (rad/s)
export const YAW_RESPONSE = 20; // how hard we drive toward that yaw rate
export const LATERAL_GRIP = 26; // sideways friction — the arcade "on rails" feel
export const LINEAR_DAMPING = 0.5; // coast-down + implicit top speed
export const CRAFT_GROUP = 1; // craft collision group (player and AI alike)
export const CHASSIS: [number, number, number] = [1.6, 0.4, 2.4];

export interface CraftInput {
  throttle: number; // -0.6..1
  steer: number; // -1..1
  vertical: number; // -1..1 climb/dive
  boost: number; // 0|1, forward only
}

// Reused scratch objects so the per-frame loop allocates nothing. Calls are
// sequential on the JS thread, so sharing across craft is safe.
const WORLD_UP = new CANNON.Vec3(0, 1, 0);
const FORWARD = new CANNON.Vec3(0, 0, -1); // craft-local forward
const _force = new CANNON.Vec3();
const _up = new CANNON.Vec3();
const _axis = new CANNON.Vec3();
const _fwd = new CANNON.Vec3();

export function applyHoverForces(
  craft: CANNON.Body,
  input: CraftInput,
  groundAt: (x: number, z: number) => number,
): void {
  // Height: sense the ground under the craft AND ahead along its horizontal
  // velocity, and spring against the highest sample — rising terrain ahead
  // reads as compression early, so the craft climbs faces instead of hitting
  // them.
  const { x: px, y: py, z: pz } = craft.position;
  let ground = groundAt(px, pz);
  const speed = Math.hypot(craft.velocity.x, craft.velocity.z);
  if (speed > 1) {
    const dx = craft.velocity.x / speed;
    const dz = craft.velocity.z / speed;
    for (const horizon of LOOKAHEAD) {
      const d = Math.min(speed * horizon, LOOKAHEAD_MAX);
      const g = groundAt(px + dx * d, pz + dz * d);
      if (g > ground) ground = g;
    }
  }
  const compression = RIDE_HEIGHT - (py - ground);
  if (compression > -0.5) {
    const lift = STIFFNESS * compression - DAMPING * craft.velocity.y;
    if (lift > 0) craft.applyForce(_force.set(0, lift, 0)); // at COM: pure lift
  }

  // Vertical flight: climb pulls away from the spring; dive pushes toward
  // it — the spring wins near the ground, so full-down can't slam terrain.
  if (input.vertical !== 0) {
    craft.applyForce(_force.set(0, VERT_THRUST * input.vertical, 0));
  }

  // Attitude: pitch/roll torque toward world-up (axis = up x worldUp).
  craft.quaternion.vmult(WORLD_UP, _up);
  _up.cross(WORLD_UP, _axis);
  craft.torque.x += ATT_K * _axis.x - ATT_C * craft.angularVelocity.x;
  craft.torque.z += ATT_K * _axis.z - ATT_C * craft.angularVelocity.z;
  // Yaw is steered, not damped: drive the yaw rate toward steer * YAW_RATE.
  craft.torque.y += (input.steer * YAW_RATE - craft.angularVelocity.y) * YAW_RESPONSE;

  // Thrust along forward (local -Z), flattened to horizontal.
  craft.quaternion.vmult(FORWARD, _fwd);
  _fwd.y = 0;
  _fwd.normalize();
  if (input.throttle !== 0) {
    const boost = input.boost && input.throttle > 0 ? BOOST_MULT : 1;
    _fwd.scale(THRUST * input.throttle * boost, _force);
    craft.applyForce(_force);
  }
  // Lateral grip: oppose the sideways part of horizontal velocity.
  const fwdSpeed = craft.velocity.x * _fwd.x + craft.velocity.z * _fwd.z;
  _force.set(
    (craft.velocity.x - _fwd.x * fwdSpeed) * -LATERAL_GRIP,
    0,
    (craft.velocity.z - _fwd.z * fwdSpeed) * -LATERAL_GRIP,
  );
  craft.applyForce(_force);
}

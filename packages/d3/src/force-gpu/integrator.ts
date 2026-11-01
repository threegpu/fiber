import type { ForceState } from "./state";
import { Fn, If, instanceIndex, storage, uniform, vec4 } from "three/tsl";
import { Vector2, type ComputeNode } from "three/webgpu";
import type { ForceInteractionState } from "./interaction-state";

export interface ForceControls {
  alphaTarget?: number; alphaDecay?: number; retention?: number;
  targetX?: number; targetY?: number; strengthX?: number; strengthY?: number; paused?: boolean;
  /** 3D only. */
  targetZ?: number; strengthZ?: number;
}
export function createForceIntegrator(state: ForceState, controls: ForceControls = {}, forcePasses: readonly ComputeNode[] = [], interaction?: ForceInteractionState): {
  step(): void; setControls(patch: ForceControls): void;
  setPin(index: number, pin: { fx?: number; fy?: number; fz?: number }): void;
  reheat(alpha?: number): void; dispose(): void;
} {
  let disposed = false;
  function alive() { if (disposed || state.disposed || interaction?.disposed) throw new Error("GPU force integrator is disposed"); }
  if (interaction && interaction.state !== state) throw new Error("GPU drag constraints must use their owning state");
  alive();
  const defaults = { alphaTarget: 0, alphaDecay: Math.fround(1 - 0.001 ** (1 / 300)),
    retention: 0.6, targetX: 0, targetY: 0, strengthX: 0.1, strengthY: 0.1, targetZ: 0, strengthZ: 0.1, paused: false };
  let config = { ...defaults };
  function validated(patch: ForceControls) {
    const result = { ...config, ...patch };
    for (const key of ["alphaTarget", "alphaDecay", "retention", "strengthX", "strengthY", "targetX", "targetY", "strengthZ", "targetZ"] as const) {
      const value = result[key]; const coordinate = key === "targetX" || key === "targetY" || key === "targetZ";
      if (!Number.isFinite(value) || value < (coordinate ? -10000 : 0) || value > (coordinate ? 10000 : 1)) {
        throw new RangeError(`GPU force invalid ${key}`);
      }
    }
    if (typeof result.paused !== "boolean") throw new TypeError("GPU force paused must be boolean");
    return result;
  }
  config = validated(controls);
  const u = {
    alphaTarget: uniform(config.alphaTarget), alphaDecay: uniform(config.alphaDecay),
    retention: uniform(config.retention), targetX: uniform(config.targetX), targetY: uniform(config.targetY),
    strengthX: uniform(config.strengthX), strengthY: uniform(config.strengthY),
    targetZ: uniform(config.targetZ), strengthZ: uniform(config.strengthZ),
  };
  const nodes = storage(state.buffers.nodes, "vec4", Math.max(1, state.count));
  const pins = storage(state.buffers.pins, "vec4", Math.max(1, state.count));
  const forces = storage(state.buffers.forces, "vec4", Math.max(1, state.count));
  const depth = state.dimensions === 3 ? storage(state.buffers.depth!, "vec4", Math.max(1, state.count)) : null;
  const alpha = storage(state.buffers.alpha, "float", 1);
  const selected = interaction ? storage(interaction.buffers.selection, "uvec4", 1).toReadOnly() : null;
  const drag = interaction ? storage(interaction.buffers.drag, "vec4", 1).toReadOnly() : null;
  const cooling = Fn(() => {
    const a = alpha.element(0);
    a.addAssign(u.alphaTarget.sub(a).mul(u.alphaDecay));
  })().compute(1, [1]).setName("ForceCooling");
  const integrate = Fn(() => {
    const node = nodes.element(instanceIndex).toVar();
    const pin = pins.element(instanceIndex);
    const a = alpha.element(0);
    const vx = node.z.add(forces.element(instanceIndex).x)
      .add(u.targetX.sub(node.x).mul(u.strengthX).mul(a)).mul(u.retention).toVar();
    const vy = node.w.add(forces.element(instanceIndex).y)
      .add(u.targetY.sub(node.y).mul(u.strengthY).mul(a)).mul(u.retention).toVar();
    const x = node.x.add(vx).toVar(), y = node.y.add(vy).toVar();
    If(pin.z.greaterThan(0), () => { x.assign(pin.x); vx.assign(0); });
    If(pin.w.greaterThan(0), () => { y.assign(pin.y); vy.assign(0); });
    const held = selected ? selected.element(0).x.equal(instanceIndex).and(selected.element(0).y.equal(1)) : null;
    if (held && drag) If(held, () => {
      x.assign(drag.element(0).z); y.assign(drag.element(0).w); vx.assign(0); vy.assign(0);
    });
    nodes.element(instanceIndex).assign(vec4(x, y, vx, vy));
    // 3D: (z, vz, fz, pinned). A held node keeps its depth.
    if (depth) {
      const deep = depth.element(instanceIndex).toVar();
      const vz = deep.y.add(forces.element(instanceIndex).z)
        .add(u.targetZ.sub(deep.x).mul(u.strengthZ).mul(a)).mul(u.retention).toVar();
      const z = deep.x.add(vz).toVar();
      If(deep.w.greaterThan(0), () => { z.assign(deep.z); vz.assign(0); });
      if (held) If(held, () => { z.assign(deep.x); vz.assign(0); });
      depth.element(instanceIndex).assign(vec4(z, vz, deep.z, deep.w));
    }
    forces.element(instanceIndex).assign(vec4(0));
  })().compute(Math.max(1, state.count), [64]).setName("ForceIntegrate");
  const passes = [cooling, ...forcePasses, integrate];
  // A z pin lives beside the live depth, so a small kernel writes it: no CPU upload into the depth buffer.
  const pinTarget = uniform(0, "uint"), pinDepth = uniform(new Vector2());
  const pinZ = depth ? Fn(() => { depth.element(pinTarget).zw.assign(pinDepth); })().compute(1, [1]).setName("ForcePinDepth") : null;
  return {
    step() { alive(); if (state.count && !config.paused) state.renderer.compute(passes); },
    setControls(patch) {
      alive(); const next = validated(patch);
      for (const key of Object.keys(u) as (keyof typeof u)[]) u[key].value = next[key];
      config = next;
    },
    setPin(index, pin) {
      alive();
      if (!Number.isInteger(index) || index < 0 || index >= state.count) throw new RangeError("GPU force pin index out of range");
      const { fx, fy, fz } = pin;
      if (fz !== undefined && !pinZ) throw new RangeError("GPU force z pin needs a 3D state");
      for (const value of [fx, fy, fz]) if (value !== undefined && (!Number.isFinite(value) || Math.abs(value) > 10000)) {
        throw new RangeError("GPU force pin must be finite within +/-10000");
      }
      state.buffers.pins.array.set([fx ?? 0, fy ?? 0, Number(fx !== undefined), Number(fy !== undefined)], index * 4);
      state.buffers.pins.addUpdateRange(index * 4, 4);
      state.buffers.pins.needsUpdate = true;
      if (pinZ) { pinTarget.value = index; pinDepth.value.set(fz ?? 0, Number(fz !== undefined)); state.renderer.compute(pinZ); }
    },
    reheat(alpha = 1) {
      alive();
      if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) throw new RangeError("GPU force alpha must be within [0,1]");
      state.buffers.alpha.array[0] = alpha; state.buffers.alpha.needsUpdate = true;
    },
    dispose() { if (!disposed) { disposed = true; cooling.dispose(); integrate.dispose(); pinZ?.dispose(); } },
  };
}

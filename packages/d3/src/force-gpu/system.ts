import { Group, type Camera, type WebGPURenderer } from "three/webgpu";
import { createForceState, type ForceDimensions, type ForceGraph } from "./state";
import { createForceIntegrator } from "./integrator";
import { createRepulsion } from "./repulsion";
import { createLinkForce } from "./links";
import { createForceNodeMesh } from "./node-renderer";
import { createForceEdgeMesh } from "./edge-renderer";
import { createForceInteraction } from "./interaction";
import { createForceInput } from "./input";

type LossRecord = { listeners: Set<(message: string) => void>; message: string | null };
const deviceLosses = new WeakMap<GPUDevice, LossRecord>();

/** Internal lifecycle diagnostic, sampled outside the frame path. */
export function forceLossSubscriberCount(renderer: WebGPURenderer) {
  const device = (renderer.backend as unknown as { device: GPUDevice }).device;
  return deviceLosses.get(device)?.listeners.size ?? 0;
}

function watchDeviceLoss(renderer: WebGPURenderer, listener: (message: string) => void) {
  const device = (renderer.backend as unknown as { device: GPUDevice }).device;
  if (!device.lost || typeof device.lost.then !== "function") throw new Error("GPU force requires device loss monitoring");
  let record = deviceLosses.get(device);
  if (!record) {
    const next: LossRecord = { listeners: new Set(), message: null };
    record = next; deviceLosses.set(device, next);
    // One promise callback per device; disposed graph generations unsubscribe.
    device.lost.then((info) => {
      next.message = `GPU device lost: ${info.message || info.reason}`;
      for (const notify of next.listeners) notify(next.message);
    });
  }
  record.listeners.add(listener);
  if (record.message !== null) listener(record.message);
  return () => { record.listeners.delete(listener); };
}

/** Private pipeline owner. No device, renderer or CPU simulation is created. */
export function createForceSystem(renderer: WebGPURenderer, graph: ForceGraph, onLost?: (message: string) => void,
  options: { interactive?: boolean; dimensions?: ForceDimensions } = {}) {
  const owned: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(resource: T): T => { owned.push(resource); return resource; };
  function release() {
    const errors: unknown[] = [];
    while (owned.length) {
      try { owned.pop()!.dispose(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, "GPU force system release failed");
  }
  try {
    const deep = options.dimensions === 3, state = own(createForceState(renderer, graph, { dimensions: options.dimensions }));
    const interaction = options.interactive ? own(createForceInteraction(state, { radius: 2.5 })) : undefined;
    const input = interaction ? own(createForceInput(interaction)) : undefined;
    const repulsion = own(createRepulsion(state)), links = own(createLinkForce(state));
    // 3D keeps the cloud centred on the origin, which orbit and fly-in pivot on.
    const centring = deep ? { strengthX: 0.05, strengthY: 0.05, strengthZ: 0.05 } : { strengthX: 0, strengthY: 0 };
    const integrator = own(createForceIntegrator(state, { retention: 0.6, ...centring }, [repulsion, links], interaction?.resources));
    const nodes = own(createForceNodeMesh(state, { radius: 2.5, color: "#66ddff", interaction }));
    const edges = own(createForceEdgeMesh(state, "#668899", interaction));
    const group = new Group(); group.name = "Experimental GPU force graph";
    group.add(edges.mesh, nodes.mesh);
    let disposed = false, lost = false, paused = false;
    function alive() { if (disposed) throw new Error("GPU force system is disposed"); }
    const unsubscribe = watchDeviceLoss(renderer, (message) => {
      if (disposed) return;
      lost = true; paused = true; input?.dispose(false); integrator.setControls({ paused: true }); onLost?.(message);
    });
    own({ dispose: unsubscribe });
    return {
      group, state, interaction, input,
      configure(camera: Camera, width: number, height: number) {
        alive(); if (!lost) interaction?.configure(camera, width, height);
      },
      setForeground(value: boolean) { alive(); if (!lost) input?.setForeground(value); },
      get disposed() { return disposed; }, get lost() { return lost; }, get paused() { return paused; },
      tick() { alive(); if (!lost) integrator.step(); },
      setPaused(value: boolean) {
        alive(); const next = value || lost;
        if (next !== paused) { paused = next; integrator.setControls({ paused }); }
      },
      reheat(alpha = 1) { alive(); if (lost) throw new Error("GPU force device is lost"); integrator.reheat(alpha); },
      setPin(index: number, pin: { fx?: number; fy?: number }) {
        alive(); if (lost) throw new Error("GPU force device is lost"); integrator.setPin(index, pin);
      },
      dispose() {
        if (disposed) return;
        disposed = true; group.removeFromParent(); group.clear(); release();
      },
    };
  } catch (error) {
    try { release(); } catch (cleanup) { throw new AggregateError([error, cleanup], "GPU force initialization and release failed"); }
    throw error;
  }
}

export type ForceSystem = ReturnType<typeof createForceSystem>;

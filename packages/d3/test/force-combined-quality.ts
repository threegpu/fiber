import type { WebGPURenderer } from "three/webgpu";
import { createForceState, type ForceNode, type ForceLink } from "../src/force-gpu/state";
import { createForceIntegrator } from "../src/force-gpu/integrator";
import { createRepulsion } from "../src/force-gpu/repulsion";
import { createLinkForce } from "../src/force-gpu/links";
import { referenceRepulsion, referenceLinks } from "./force-reference";
import { assertQualityNodes, compareQuality, qualityInput, qualityMetrics, sensitivityInput } from "./force-quality-contract";

export function stepCombinedReference(nodes: readonly ForceNode[], links: readonly ForceLink[], alpha: number) {
  const repulsion = referenceRepulsion(nodes, alpha), link = referenceLinks(nodes, links, alpha);
  return nodes.map((n, i) => {
    const vx = ((n.vx ?? 0) + (repulsion[i].x + link[i].x)) * 0.6;
    const vy = ((n.vy ?? 0) + (repulsion[i].y + link[i].y)) * 0.6;
    return { ...n, x: n.x + vx, y: n.y + vy, vx, vy };
  });
}

/** Frozen G8 comparison only. Explicit snapshots are not a production frame path. */
export async function observeCombinedQuality(renderer: WebGPURenderer, signal: AbortSignal) {
  signal.throwIfAborted();
  const backend = renderer.backend as unknown as { isWebGPUBackend?: boolean; device: GPUDevice };
  if (!backend.isWebGPUBackend) throw new Error("Combined quality requires the WebGPU backend");
  const info = backend.device.adapterInfo;
  console.log("FORCE_QUALITY_META " + JSON.stringify({ backend: "webgpu", adapter: { vendor: info.vendor,
    architecture: info.architecture, device: info.device, description: info.description, isFallbackAdapter: info.isFallbackAdapter } }));
  if (info.isFallbackAdapter) throw new Error("Combined quality requires a nonfallback adapter");
  const rows = [], decay = Math.fround(1 - 0.001 ** (1 / 300));
  const memory = () => ({ storage: renderer.info.memory.storageAttributes, bytes: renderer.info.memory.storageAttributesSize });
  for (const topology of ["dense32", "chain1024"] as const) for (let seed = 0; seed < 20; seed++) {
    signal.throwIfAborted();
    const { nodes, links } = qualityInput(topology, seed), baseline = memory();
    const owned: { dispose(): void }[] = [];
    const own = <T extends { dispose(): void }>(value: T): T => { owned.push(value); return value; };
    try {
      const state = own(createForceState(renderer, { nodes, links }));
      const repulsion = own(createRepulsion(state)), link = own(createLinkForce(state));
      const integrator = own(createForceIntegrator(state, { retention: 0.6, strengthX: 0, strengthY: 0 }, [repulsion, link]));
      const initial = [...state.buffers.nodes.array], beforeCalls = renderer.info.compute.calls;
      let cpu = nodes.map((n) => ({ ...n })), sensitivity = sensitivityInput(nodes), gpu: ForceNode[] = [];
      let alpha = 1, finiteBounded = true, maxCoordinateError = 0, sensitivityCoordinateError = 0;
      const snapshots = [], violations: string[] = [];
      for (let step = 1; step <= 300; step++) {
        signal.throwIfAborted(); alpha += (0 - alpha) * decay;
        cpu = stepCombinedReference(cpu, links, alpha); sensitivity = stepCombinedReference(sensitivity, links, alpha);
        integrator.step();
        if (step === 1 || step === 100 || step === 300) {
          const actual = new Float32Array(await renderer.getArrayBufferAsync(state.buffers.nodes));
          if (actual.length !== nodes.length * 4) throw new Error("Missing GPU quality snapshot");
          gpu = nodes.map((_, i) => ({ x: actual[i * 4], y: actual[i * 4 + 1], vx: actual[i * 4 + 2], vy: actual[i * 4 + 3] }));
          const flat = (values: readonly ForceNode[]) => values.flatMap((n) => [n.x, n.y, n.vx ?? 0, n.vy ?? 0]);
          const cpuValues = flat(cpu), sensitivityValues = flat(sensitivity);
          const valid: Record<string, boolean> = {};
          for (const [name, values] of [["gpu", gpu], ["cpu", cpu], ["sensitivity", sensitivity]] as const) {
            try { assertQualityNodes(values); valid[name] = true; }
            catch (error) { valid[name] = false; finiteBounded = false; violations.push(`${step}/${name}: ${error}`); }
          }
          if (step === 1 && !actual.some((value, i) => Math.abs(value - initial[i]) > 1e-5)) throw new Error("Combined GPU output did not move");
          for (let i = 0; i < actual.length; i++) {
            maxCoordinateError = Math.max(maxCoordinateError, Math.abs(actual[i] - cpuValues[i]));
            sensitivityCoordinateError = Math.max(sensitivityCoordinateError, Math.abs(sensitivityValues[i] - cpuValues[i]));
          }
          if (state.buffers.nodes.version !== 0 || !initial.every((v, i) => v === state.buffers.nodes.array[i])) throw new Error("CPU position seed changed or uploaded");
          snapshots.push({ step, gpu: [...actual], cpu: cpuValues, sensitivity: sensitivityValues, valid });
        }
      }
      if (renderer.info.compute.calls - beforeCalls !== 300) throw new Error("Combined quality skipped compute steps");
      const actual = finiteBounded ? qualityMetrics(gpu, links) : null;
      const expected = finiteBounded ? qualityMetrics(cpu, links) : null;
      const perturbed = finiteBounded ? qualityMetrics(sensitivity, links) : null;
      const comparison = actual && expected ? compareQuality(actual, expected) : null;
      rows.push({ topology, seed, count: nodes.length, links: links.length, gpu: actual, cpu: expected, sensitivity: perturbed,
        comparison, finiteBounded, pass: finiteBounded && comparison?.pass === true,
        maxCoordinateError, sensitivityCoordinateError, violations, snapshots });
    } finally {
      const errors: unknown[] = [];
      for (const value of owned.reverse()) { try { value.dispose(); } catch (error) { errors.push(error); } }
      if (errors.length) throw new AggregateError(errors, "Combined quality cleanup failed");
    }
    const released = memory();
    if (released.storage !== baseline.storage || released.bytes !== baseline.bytes) throw new Error("Combined quality retained GPU storage");
    console.log("FORCE_QUALITY_ROW " + JSON.stringify({ ...rows.at(-1), baseline, released }, (_, value) =>
      typeof value === "number" && !Number.isFinite(value) ? String(value) : value));
  }
  return { kind: "frozen-combined-force-comparison", rows, complete: rows.length === 40,
    pass: rows.length === 40 && rows.every((r) => r.pass), absoluteUsefulnessSupported: false, speedClaim: false,
    controls: { steps: 300, checkpoints: [1, 100, 300], initializationSeeds: "0..19", kernelSeed: 0,
      charge: -30, distanceMin: 1, distanceMax: 10000, retention: 0.6, alphaDecay: decay, attraction: false } };
}

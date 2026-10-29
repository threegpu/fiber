import { WebGPURenderer } from "three/webgpu";
import { createForceState, type ForceNode } from "../src/force-gpu/state";
import { createForceIntegrator } from "../src/force-gpu/integrator";
import { referenceStep } from "./force-reference";
import { proveRepulsion } from "./force-repulsion-proof";
import { proveDeep } from "./force-deep-proof";
import { proveLinks } from "./force-links-proof";
import { observeLinkStability } from "./force-links-stability";
import { observeCombinedQuality } from "./force-combined-quality";

function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const renderer = new WebGPURenderer({ canvas: document.querySelector("canvas")!, antialias: false });
await renderer.init();
const backend = renderer.backend as unknown as { device: GPUDevice };
const device = backend.device;
const errors: string[] = [];
device.addEventListener("uncapturederror", (e: GPUUncapturedErrorEvent) => errors.push(e.error.message));

async function runCase(count: number, retention: number) {
  const input: ForceNode[] = Array.from({ length: count }, (_, i) => ({
    x: i % 13 - 6, y: i * 7 % 19 - 9, vx: (i % 3 + 1) * 0.25, vy: -(i % 5 + 1) * 0.125,
    ...(i > 0 && i % 7 === 0 ? { fx: 0 } : {}), ...(i > 0 && i % 11 === 0 ? { fy: 0 } : {}),
  }));
  const state = createForceState(renderer, { nodes: input });
  const initial = [...state.buffers.nodes.array];
  const control = { retention, alphaTarget: 0.1, alphaDecay: 0.02,
    targetX: 10, targetY: -5, strengthX: 0.07, strengthY: 0.03 };
  const integrator = createForceIntegrator(state, control);
  let reference: ReturnType<typeof referenceStep> = { alpha: 1, nodes: input.map((n) => ({ ...n,
    x: n.fx ?? n.x, y: n.fy ?? n.y, vx: n.fx === undefined ? n.vx : 0, vy: n.fy === undefined ? n.vy : 0,
  })) };
  const checkpoints: { step: number; maxError: number; alpha: number }[] = [];
  const before = renderer.info.compute.calls;
  try {
    integrator.setControls({ paused: true }); integrator.step();
    check(renderer.info.compute.calls === before, "paused simulation dispatched work");
    integrator.setControls({ paused: false });
    if (count === 0) {
      integrator.step(); check(renderer.info.compute.calls === before, "empty simulation dispatched work");
      return { count, retention, checkpoints, emptySkipped: true };
    }
    for (let step = 1; step <= 100; step++) {
      if (step === 2) {
        integrator.setControls({ targetX: -3 }); control.targetX = -3;
        integrator.setPin(0, { fx: 2, fy: -2 }); reference.nodes[0] = { ...reference.nodes[0], fx: 2, fy: -2 };
        integrator.reheat(0.75); reference.alpha = 0.75;
      }
      integrator.step(); reference = referenceStep(reference.nodes, reference.alpha, control);
      if (step === 1 || step === 100) {
        // Explicit verification snapshots, never the production frame path.
        const actual = new Float32Array(await renderer.getArrayBufferAsync(state.buffers.nodes));
        const alpha = new Float32Array(await renderer.getArrayBufferAsync(state.buffers.alpha))[0];
        let maxError = 0;
        reference.nodes.forEach((node, i) => {
          for (const [component, key] of ["x", "y", "vx", "vy"].entries()) {
            const expected = node[key as "x" | "y" | "vx" | "vy"]!;
            const observed = actual[i * 4 + component];
            check(Number.isFinite(observed), `nonfinite node ${i}/${key}`);
            const error = Math.abs(observed - expected); maxError = Math.max(maxError, error);
            check(error <= 0.001 + 0.0001 * Math.abs(expected), `numeric mismatch ${count}/${step}/${i}/${key}: ${observed} != ${expected}`);
          }
        });
        check(Math.abs(alpha - reference.alpha) <= 0.001 + 0.0001 * Math.abs(reference.alpha), "GPU cooling mismatch");
        check([...state.buffers.nodes.array].every((v, i) => v === initial[i]), "CPU position mirror changed");
        check(state.buffers.nodes.version === 0, "CPU position upload after initialization");
        checkpoints.push({ step, maxError, alpha });
      }
    }
    check(renderer.info.compute.calls - before === 100, "expected 100 ordered two-kernel steps");
    return { count, retention, checkpoints, emptySkipped: false };
  } finally { integrator.dispose(); state.dispose(); }
}

async function proof(includeLinks = false, includeStability = false, linkKernelOnly = false, includeCombined = false) {
  const results = [];
  const cancellation = new AbortController();
  const controls = window as unknown as { cancelForceQuality?: () => void };
  const cancel = () => cancellation.abort();
  if (includeCombined) controls.cancelForceQuality = cancel;
  device.pushErrorScope("validation");
  try {
    for (const count of includeCombined ? [] : [0, 1, 63, 64, 65, 1024]) for (const retention of [0, 0.6, 1]) {
      results.push(await runCase(count, retention));
    }
    const repulsion = includeCombined ? [] : await proveRepulsion(renderer);
    const deep = includeCombined ? [] : await proveDeep(renderer);
    const links = includeLinks ? await proveLinks(renderer, linkKernelOnly) : [];
    const stability = includeStability ? await observeLinkStability(renderer) : null;
    const combined = includeCombined ? await observeCombinedQuality(renderer, cancellation.signal) : null;
    await device.queue.onSubmittedWorkDone();
    const validation = await device.popErrorScope();
    check(!validation, validation?.message ?? "validation failure");
    check(errors.length === 0, errors.join("; "));
    const info = device.adapterInfo;
    return { kind: includeCombined ? "force-combined-quality-comparison" : linkKernelOnly ? "force-link-kernel-correctness" : "force-integrator-correctness", backend: "webgpu", adapter: {
      vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description,
      isFallbackAdapter: info.isFallbackAdapter,
    }, results, repulsion, deep, links, stability, combined, linksRequested: includeLinks, linkKernelOnly,
      trajectoryAgreementSupported: false, errors, speedClaim: false };
  } finally { if (controls.cancelForceQuality === cancel) delete controls.cancelForceQuality; renderer.dispose(); }
}
(window as unknown as { forceIntegratorProof: typeof proof }).forceIntegratorProof = proof;

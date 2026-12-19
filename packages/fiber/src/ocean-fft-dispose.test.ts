import { describe, it, expect, vi } from "vitest";
import { OceanFFT, FFT_DEFAULTS } from "./ocean-fft";

// OceanFFT.dispose must release EVERY storage buffer and compute node it
// allocates, not just the two output textures per cascade. The whole instance is
// recreated on a resolution or cascade-count change (a keyed useMemo remount), so
// anything left undisposed leaks on every tier switch.
//
// The constructor allocates all the node/buffer objects but never touches the
// renderer (compute only runs in evolve/initSpectrum), so we can build one with a
// stub renderer, wrap every tracked resource's dispose with a counter, and assert
// the exact inventory is released once each. The counts below are derived from the
// allocation, and match an independent instrumented measurement (38 storage
// attributes + 216 compute nodes at 256x3).

function expected(N: number, cascadeCount: number) {
  const logN = Math.log2(N);
  const fields = 4; // FIELD_NAMES: DxDz, DyDxz, DyxDyz, DxxDzz
  const buffers =
    2 + // noise + butterfly
    cascadeCount * fields + // one scratch per built field
    cascadeCount * 1 + // turbulence
    cascadeCount * 7; // h0k, h0, wavesData, DxDz, DyDxz, DyxDyz, DxxDzz
  const nodes =
    cascadeCount * 3 + // kInitial, kConjugate, kTimeDependent
    cascadeCount * fields * (2 * logN + 1) + // logN h + logN v + 1 permute
    cascadeCount * 1; // assemble
  const textures = cascadeCount * 2; // displacement + derivatives
  return { buffers, nodes, textures };
}

// Wrap dispose on an object with a call counter (still calls through — a node's
// dispose only dispatches an event, safe with no renderer).
function instrument(objs: any[], counts: Map<object, number>) {
  for (const o of objs) {
    const orig = o.dispose.bind(o);
    o.dispose = () => {
      counts.set(o, (counts.get(o) ?? 0) + 1);
      orig();
    };
  }
}

function build(N: number, cascadeCount: number) {
  const ocean = new OceanFFT({} as any, {
    ...FFT_DEFAULTS,
    resolution: N,
    cascadeCount,
  }) as any;
  const counts = new Map<object, number>();
  const textures = ocean.cascadeOutputs.flatMap((o: any) => [
    o.displacement,
    o.derivatives,
  ]);
  instrument(ocean.disposables, counts);
  instrument(textures, counts);
  return { ocean, counts, textures };
}

describe("OceanFFT.dispose releases all GPU resources", () => {
  it("disposes every buffer, node, and texture exactly once (256x3)", () => {
    const { ocean, counts, textures } = build(256, 3);
    const e = expected(256, 3);

    // The tracked set is exactly the allocation — not just the textures.
    expect(ocean.disposables.length).toBe(e.buffers + e.nodes);
    expect(textures.length).toBe(e.textures);
    expect(e.buffers + e.nodes).toBe(38 + 216); // independent measurement

    ocean.dispose();

    // Every tracked resource disposed exactly once, none missed, none doubled.
    expect(counts.size).toBe(e.buffers + e.nodes + e.textures);
    for (const [, n] of counts) expect(n).toBe(1);
  });

  it("is idempotent — a second dispose releases nothing more", () => {
    const { ocean, counts } = build(64, 2);
    ocean.dispose();
    const afterFirst = counts.size;
    ocean.dispose();
    for (const [, n] of counts) expect(n).toBe(1);
    expect(counts.size).toBe(afterFirst);
  });

  it("releases far more than the textures (the leak this fixes)", () => {
    const { ocean, textures } = build(64, 1);
    // Before this fix dispose freed only the textures; now it frees the buffers
    // and compute nodes too, which are the bulk of the memory.
    expect(ocean.disposables.length).toBeGreaterThan(textures.length * 10);
  });
});

describe("OceanFFT disposed while its GPU work is pending", () => {
  // A renderer whose computeAsync resolves only when told to, so dispose can land between two passes.
  const slow = () => {
    const pending: (() => void)[] = [];
    const computeAsync = vi.fn(() => new Promise<void>((done) => pending.push(done)));
    return { computeAsync, step: async () => { pending.shift()?.(); await new Promise((done) => setTimeout(done)); } };
  };

  const calls = {
    initSpectrum: (ocean: OceanFFT) => ocean.initSpectrum(),
    updateSpectrum: (ocean: OceanFFT) => ocean.updateSpectrum({}),
  };
  for (const [method, call] of Object.entries(calls)) {
    it(`${method} sends nothing more to the GPU`, async () => {
      const renderer = slow();
      const ocean = new OceanFFT(renderer, { ...FFT_DEFAULTS, resolution: 64 });
      const run = call(ocean);
      expect(renderer.computeAsync).toHaveBeenCalledTimes(1);
      await renderer.step();
      expect(renderer.computeAsync).toHaveBeenCalledTimes(2);
      ocean.dispose();
      for (let i = 0; i < 8; i++) await renderer.step();
      await run;
      expect(renderer.computeAsync).toHaveBeenCalledTimes(2);
    });
  }

  it("evolve() after dispose() sends nothing", () => {
    const compute = vi.fn();
    const ocean = new OceanFFT({ compute }, { ...FFT_DEFAULTS, resolution: 64 });
    ocean.evolve(1);
    const before = compute.mock.calls.length;
    expect(before).toBeGreaterThan(0);
    ocean.dispose();
    ocean.evolve(2);
    expect(compute).toHaveBeenCalledTimes(before);
  });
});

import type { Node } from "three/webgpu";
import { float, select, uint } from "three/tsl";

/** Frozen symmetric index seed; distinct from stock D3's sequential RNG. */
export function pairJitterNode(a: Node<"uint">, b: Node<"uint">, axis: 0 | 1 | 2, seed: number) {
  const ordered = a.lessThan(b);
  const lo = select(ordered, a, b), hi = select(ordered, b, a);
  const hash = lo.add(uint(1)).mul(uint(1664525)).add(hi.add(uint(1)).mul(uint(1013904223)))
    .add(uint(seed)).add(uint(axis * 374761393));
  return float(hash.bitAnd(uint(65535))).add(0.5).div(65536).sub(0.5).mul(1e-6)
    .mul(select(ordered, 1, -1));
}

import { GPU_GRASS_DEFAULT_BLADES } from "../src/gpu-grass";
import { gpuGrassGridAxis, gpuGrassRootPositions } from "../src/gpu-grass-layout";
import * as publicGPUGrass from "../gpu-grass.js";

let failures = 0;
function check(label: string, ok: boolean): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) failures++;
}

function throws(blades: number): boolean {
  try {
    gpuGrassGridAxis(blades);
    return false;
  } catch {
    return true;
  }
}

check("default blade count is the complete 724² grid",
  GPU_GRASS_DEFAULT_BLADES === 524_176 &&
  gpuGrassGridAxis(GPU_GRASS_DEFAULT_BLADES) === 724);
check("minimum and maximum square grids pass",
  gpuGrassGridAxis(1) === 1 && gpuGrassGridAxis(1024 * 1024) === 1024);
check("non-square counts fail",
  throws(2) && throws(5) && throws(524_288));
check("fractional counts fail", throws(4.4));
check("CPU layout helpers stay out of the public subpath",
  !("gpuGrassGridAxis" in publicGPUGrass) &&
  !("gpuGrassRootPositions" in publicGPUGrass));

const roots = gpuGrassRootPositions({
  blades: 16,
  areaSize: 8,
  groundY: 3,
  gridIndex: [0, 0],
});
check("root diagnostics return one finite XYZ tuple per blade",
  roots.length === 48 &&
  Array.from(roots).every(Number.isFinite) &&
  Array.from({ length: 16 }, (_, index) => roots[index * 3 + 1])
    .every((y) => y === 3));

if (failures > 0) process.exit(1);

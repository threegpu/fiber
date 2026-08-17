const MAX_GPU_GRASS_BLADES = 1024 * 1024;

function finiteNumber(value: number, label: string): number {
  if (!Number.isFinite(value)) {
    throw new Error(`[@react-native-three/fiber] GPUGrass ${label} must be finite`);
  }
  return value;
}

/** Internal CPU mirror used only by validation and deterministic fixtures. */
export function gpuGrassGridAxis(blades: number): number {
  const bladeCount = finiteNumber(blades, "blades");
  if (
    !Number.isInteger(bladeCount) ||
    bladeCount < 1 ||
    bladeCount > MAX_GPU_GRASS_BLADES
  ) {
    throw new Error(
      `[@react-native-three/fiber] GPUGrass blades must be an integer in 1..${MAX_GPU_GRASS_BLADES}`,
    );
  }
  const axis = Math.sqrt(bladeCount);
  if (!Number.isInteger(axis)) {
    throw new Error(
      "[@react-native-three/fiber] GPUGrass blades must be a perfect square",
    );
  }
  return axis;
}

function cpuBladeHash21(x: number, z: number): number {
  let px = x * 123.34;
  let pz = z * 456.21;
  px -= Math.floor(px);
  pz -= Math.floor(pz);
  const offset = px * (px + 45.32) + pz * (pz + 45.32);
  px += offset;
  pz += offset;
  const product = px * pz;
  return product - Math.floor(product);
}

export function gpuGrassRootPositions(options: {
  blades: number;
  areaSize: number;
  groundY?: number;
  gridIndex: readonly [number, number];
}): Float64Array {
  const gridAxis = gpuGrassGridAxis(options.blades);
  const bladeCount = gridAxis * gridAxis;
  const areaSize = finiteNumber(options.areaSize, "areaSize");
  if (areaSize <= 0) {
    throw new Error("[@react-native-three/fiber] GPUGrass areaSize must be > 0");
  }
  const groundY = finiteNumber(options.groundY ?? 0, "groundY");
  const spacing = areaSize / gridAxis;
  const roots = new Float64Array(bladeCount * 3);
  for (let index = 0; index < bladeCount; index++) {
    const localX = index % gridAxis;
    const localZ = Math.floor(index / gridAxis);
    const globalX = localX + options.gridIndex[0];
    const globalZ = localZ + options.gridIndex[1];
    const jitterX = (cpuBladeHash21(globalX, globalZ) - 0.5) * spacing;
    const jitterZ = (cpuBladeHash21(globalX + 71.3, globalZ + 19.7) - 0.5) *
      spacing;
    roots[index * 3] = (localX + 0.5) / gridAxis * areaSize -
      areaSize * 0.5 + options.gridIndex[0] * spacing + jitterX;
    roots[index * 3 + 1] = groundY;
    roots[index * 3 + 2] = (localZ + 0.5) / gridAxis * areaSize -
      areaSize * 0.5 + options.gridIndex[1] * spacing + jitterZ;
  }
  return roots;
}

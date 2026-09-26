import type { GpuElement } from "@react-native-three/d3";

export type GpuCircleInstance = { id: string; x: number; y: number; r: number; fill: string };

/** Reads GPU document circles into the data an instanced mesh consumes. */
export function readGpuCircleInstances(root: GpuElement): GpuCircleInstance[] {
  return root.children.map((child) => {
    if (child.tagName !== "circle") {
      throw new Error(`readGpuCircleInstances expected circle, got ${child.tagName}`);
    }
    return {
      id: readStringAttribute(child, "id"),
      x: readNumberAttribute(child, "cx"),
      y: readNumberAttribute(child, "cy"),
      r: readNumberAttribute(child, "r"),
      fill: child.getAttribute("fill") ?? "#ffffff",
    };
  });
}

function readStringAttribute(element: GpuElement, name: string): string {
  const value = element.getAttribute(name);
  if (value === null) throw new Error(`GpuElement ${name} attribute is not implemented in @react-native-three/d3`);
  return value;
}

function readNumberAttribute(element: GpuElement, name: string): number {
  const value = Number(readStringAttribute(element, name));
  if (!Number.isFinite(value)) throw new Error(`GpuElement ${name} attribute is not a finite number`);
  return value;
}

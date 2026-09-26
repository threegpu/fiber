import { GpuElement } from "./gpu-document";
import { type DirtyRange, InstanceBuffer } from "./instance-buffer";

type CircleChannel = "cx" | "cy" | "r" | "fillR" | "fillG" | "fillB" | "fillA";
const CIRCLE_CHANNELS: CircleChannel[] = ["cx", "cy", "r", "fillR", "fillG", "fillB", "fillA"];

export type CircleBatchSync = { ranges: DirtyRange[]; uploads: number };

/** Maps direct circle children to renderer-independent instance-buffer slots. */
export class CircleBatch {
  readonly buffer: InstanceBuffer<CircleChannel>;
  private slots = new Map<GpuElement, number>();

  constructor(private readonly root: GpuElement) {
    this.buffer = new InstanceBuffer(CIRCLE_CHANNELS, root.children.length);
  }

  sync(): CircleBatchSync {
    const structureChanged = this.root.childrenDirty || this.slots.size !== this.root.children.length;
    if (structureChanged) this.rebuildSlots();

    for (const element of this.root.children) {
      if (element.tagName !== "circle") throw new Error(`CircleBatch expected circle, got ${element.tagName}`);
      if (!structureChanged && !element.dirty) continue;
      this.buffer.write(this.slots.get(element)!, readCircle(element));
      element.clearDirty();
    }

    const ranges = this.buffer.takeDirtyRanges();
    return { ranges, uploads: this.buffer.uploads };
  }

  slotFor(element: GpuElement): number | undefined {
    return this.slots.get(element);
  }

  private rebuildSlots(): void {
    this.buffer.ensureCapacity(this.root.children.length);
    this.slots = new Map();
    this.root.children.forEach((element, index) => {
      this.slots.set(element, index);
      element.dirty = true;
    });
    this.root.clearChildrenDirty();
  }
}

function readCircle(element: GpuElement): Record<CircleChannel, number> {
  const [fillR, fillG, fillB, fillA] = parseFill(readAttribute(element, "fill"));
  return {
    cx: readNumber(element, "cx"),
    cy: readNumber(element, "cy"),
    r: readNumber(element, "r"),
    fillR,
    fillG,
    fillB,
    fillA,
  };
}

function readAttribute(element: GpuElement, name: string): string {
  const value = element.getAttribute(name);
  if (value === null) throw new Error(`CircleBatch requires a ${name} attribute`);
  return value;
}

function readNumber(element: GpuElement, name: string): number {
  const value = Number(readAttribute(element, name));
  if (!Number.isFinite(value)) throw new Error(`CircleBatch ${name} must be a finite number`);
  return value;
}

function parseFill(fill: string): [number, number, number, number] {
  const match = /^#([0-9a-f]{6})$/i.exec(fill);
  if (!match) throw new Error(`CircleBatch supports #rrggbb fill values, got ${fill}`);
  const rgb = Number.parseInt(match[1], 16);
  return [((rgb >> 16) & 0xff) / 255, ((rgb >> 8) & 0xff) / 255, (rgb & 0xff) / 255, 1];
}

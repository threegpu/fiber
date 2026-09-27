import { color } from "d3-color";
import { GpuElement } from "./gpu-document";
import { InstanceBuffer, type DirtyRange } from "./instance-buffer";
import { IDENTITY_TRANSFORM, multiplyTransforms, parseTransformList, type AffineTransform } from "./transform";

export type MarkType = "circle" | "ellipse" | "rect";
type MarkChannel =
  | "isRect" | "a" | "b" | "c" | "d" | "e" | "f"
  | "halfX" | "halfY" | "shapeX" | "shapeY" | "cornerX" | "cornerY" | "outerCornerX" | "outerCornerY"
  | "fillR" | "fillG" | "fillB" | "fillA"
  | "strokeR" | "strokeG" | "strokeB" | "strokeA" | "strokeWidth";

const MARK_CHANNELS: MarkChannel[] = [
  "isRect", "a", "b", "c", "d", "e", "f",
  "halfX", "halfY", "shapeX", "shapeY", "cornerX", "cornerY", "outerCornerX", "outerCornerY",
  "fillR", "fillG", "fillB", "fillA",
  "strokeR", "strokeG", "strokeB", "strokeA", "strokeWidth",
];

export type ShapeBatchSync = { ranges: DirtyRange[]; uploads: number; capacityChanged: boolean };

/** CPU-side mark batch. It intentionally knows SVG and d3 colors, but not Three. */
export class ShapeBatch {
  readonly buffer = new InstanceBuffer(MARK_CHANNELS, 1);
  private slots = new Map<GpuElement, number>();

  constructor(readonly root: GpuElement, readonly type?: MarkType) {}

  // SVG roots rotate and scale about the viewport center by default. Groups
  // and standalone CPU batches retain the SVG user-space origin.
  sync(rootTransformOrigin: readonly [number, number] = [0, 0]): ShapeBatchSync {
    const marks = collectMarks(this.root, this.type, rootTransformOrigin);
    const structureChanged = marks.length !== this.slots.size || marks.some((mark, index) => this.slots.get(mark.element) !== index);
    let capacityChanged = false;
    if (structureChanged) {
      const capacity = nextCapacity(marks.length);
      capacityChanged = capacity > this.buffer.capacity;
      this.buffer.ensureCapacity(capacity);
      this.slots = new Map(marks.map((mark, index) => [mark.element, index]));
    }

    for (let index = 0; index < marks.length; index++) {
      const values = readMark(marks[index]);
      if (structureChanged || differs(this.buffer, index, values)) this.buffer.write(index, values);
      marks[index].element.clearDirty();
    }
    return { ranges: this.buffer.takeDirtyRanges(), uploads: this.buffer.uploads, capacityChanged };
  }

  get count(): number {
    return this.slots.size;
  }
}

type Mark = { element: GpuElement; transform: AffineTransform };

function collectMarks(root: GpuElement, type: MarkType | undefined, [originX, originY]: readonly [number, number]): Mark[] {
  const marks: Mark[] = [];
  const visit = (element: GpuElement, inherited: AffineTransform) => {
    const transform = multiplyTransforms(inherited, parseTransformList(element.getAttribute("transform")));
    if ((type === undefined && ["circle", "ellipse", "rect"].includes(element.tagName)) || element.tagName === type) {
      marks.push({ element, transform });
    }
    for (const child of element.children) visit(child, transform);
  };
  const rootTransform = multiplyTransforms(
    multiplyTransforms({ ...IDENTITY_TRANSFORM, e: originX, f: originY }, parseTransformList(root.getAttribute("transform"))),
    { ...IDENTITY_TRANSFORM, e: -originX, f: -originY },
  );
  for (const child of root.children) visit(child, rootTransform);
  return marks;
}

function readMark(mark: Mark): Record<MarkChannel, number> {
  const { element } = mark;
  const strokeWidth = numberStyle(element, "stroke-width", 1);
  const opacity = numberStyle(element, "opacity", 1);
  const fillOpacity = numberStyle(element, "fill-opacity", 1) * opacity;
  const strokeOpacity = numberStyle(element, "stroke-opacity", 1) * opacity;
  const [fillR, fillG, fillB, fillA] = readColor(element, "fill", "black", fillOpacity);
  const [strokeR, strokeG, strokeB, strokeA] = readColor(element, "stroke", "none", strokeOpacity);
  const shape = readShape(element, strokeA > 0 ? strokeWidth / 2 : 0);
  const transform = multiplyTransforms(mark.transform, { ...IDENTITY_TRANSFORM, e: shape.cx, f: shape.cy });
  return {
    ...transform,
    isRect: element.tagName === "rect" ? 1 : 0,
    halfX: shape.halfX,
    halfY: shape.halfY,
    shapeX: shape.shapeX,
    shapeY: shape.shapeY,
    cornerX: shape.cornerX,
    cornerY: shape.cornerY,
    outerCornerX: shape.outerCornerX,
    outerCornerY: shape.outerCornerY,
    fillR, fillG, fillB, fillA,
    strokeR, strokeG, strokeB, strokeA,
    strokeWidth,
  };
}

function readShape(element: GpuElement, strokeInset: number): { cx: number; cy: number; halfX: number; halfY: number; shapeX: number; shapeY: number; cornerX: number; cornerY: number; outerCornerX: number; outerCornerY: number } {
  if (element.tagName === "circle") {
    const r = numberAttribute(element, "r", 0);
    const half = r + strokeInset;
    const inner = Math.max(0, r - strokeInset);
    return { cx: numberAttribute(element, "cx", 0), cy: numberAttribute(element, "cy", 0), halfX: half, halfY: half, shapeX: half === 0 ? 0 : inner / half, shapeY: half === 0 ? 0 : inner / half, cornerX: 1, cornerY: 1, outerCornerX: 1, outerCornerY: 1 };
  }
  if (element.tagName === "ellipse") {
    const rx = numberAttribute(element, "rx", 0);
    const ry = numberAttribute(element, "ry", 0);
    const halfX = rx + strokeInset;
    const halfY = ry + strokeInset;
    return {
      cx: numberAttribute(element, "cx", 0), cy: numberAttribute(element, "cy", 0),
      halfX, halfY,
      shapeX: halfX === 0 ? 0 : Math.max(0, rx - strokeInset) / halfX,
      shapeY: halfY === 0 ? 0 : Math.max(0, ry - strokeInset) / halfY,
      cornerX: 1, cornerY: 1, outerCornerX: 1, outerCornerY: 1,
    };
  }
  const width = numberAttribute(element, "width", 0);
  const height = numberAttribute(element, "height", 0);
  const halfX = width / 2 + strokeInset;
  const halfY = height / 2 + strokeInset;
  const rxAttribute = element.getAttribute("rx");
  const ryAttribute = element.getAttribute("ry");
  const rx = Math.min(numberAttribute(element, "rx", ryAttribute === null ? 0 : Number(ryAttribute)), width / 2);
  const ry = Math.min(numberAttribute(element, "ry", rxAttribute === null ? rx : Number(rxAttribute)), height / 2);
  return {
    cx: numberAttribute(element, "x", 0) + width / 2,
    cy: numberAttribute(element, "y", 0) + height / 2,
    halfX,
    halfY,
    shapeX: halfX === 0 ? 0 : Math.max(0, width / 2 - strokeInset) / halfX,
    shapeY: halfY === 0 ? 0 : Math.max(0, height / 2 - strokeInset) / halfY,
    cornerX: halfX === 0 ? 0 : Math.max(0, rx - strokeInset) / halfX,
    cornerY: halfY === 0 ? 0 : Math.max(0, ry - strokeInset) / halfY,
    outerCornerX: halfX === 0 ? 0 : Math.min(width / 2, rx + strokeInset) / halfX,
    outerCornerY: halfY === 0 ? 0 : Math.min(height / 2, ry + strokeInset) / halfY,
  };
}

function readColor(element: GpuElement, name: "fill" | "stroke", fallback: string, opacity: number): [number, number, number, number] {
  const value = computed(element, name) || fallback;
  if (value === "none") return [0, 0, 0, 0];
  const parsed = color(value);
  if (!parsed) throw new Error(`${name} ${value} is not a CSS color in @react-native-three/d3`);
  const rgb = parsed.rgb();
  return [toLinear(rgb.r / 255), toLinear(rgb.g / 255), toLinear(rgb.b / 255), rgb.opacity * opacity];
}

function toLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function numberStyle(element: GpuElement, name: string, fallback: number): number {
  const value = computed(element, name);
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`${name} must be a finite number in @react-native-three/d3`);
  return parsed;
}

function computed(element: GpuElement, name: string): string {
  return element.ownerDocument.defaultView.getComputedStyle(element).getPropertyValue(name);
}

function numberAttribute(element: GpuElement, name: string, fallback: number): number {
  const value = element.getAttribute(name);
  if (value === null) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`${element.tagName} ${name} must be a finite number in @react-native-three/d3`);
  return parsed;
}

function differs(buffer: InstanceBuffer<MarkChannel>, index: number, values: Record<MarkChannel, number>): boolean {
  return MARK_CHANNELS.some((channel) => buffer.channels[channel][index] !== Math.fround(values[channel]));
}

function nextCapacity(count: number): number {
  let capacity = 1;
  while (capacity < count) capacity *= 2;
  return capacity;
}

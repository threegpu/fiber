import { color } from "d3-color";
import { GpuElement } from "./gpu-document";
import { InstanceBuffer, type DirtyRange } from "./instance-buffer";
import { affineOf, IDENTITY_MATRIX4, IDENTITY_TRANSFORM, matrixOf, multiplyMatrix4, multiplyTransforms, parseTransform3D, type AffineTransform, type Matrix4 } from "./transform";
import { readPathMark, type PathMark } from "./path-mark";
import { readTextMark, type TextMark } from "./text-mark";
import { rootViewBoxTransform } from "./root-viewbox";
import { readMarkDepth, type MarkDepth } from "./mark-depth";

export type MarkType = "circle" | "ellipse" | "rect";
type MarkChannel =
  | "isRect" | "a" | "b" | "c" | "d" | "e" | "f"
  | "halfX" | "halfY" | "shapeX" | "shapeY" | "cornerX" | "cornerY" | "outerCornerX" | "outerCornerY"
  | "fillX" | "fillY" | "fillCornerX" | "fillCornerY" | "opacity"
  | "fillR" | "fillG" | "fillB" | "fillA"
  | "strokeR" | "strokeG" | "strokeB" | "strokeA" | "strokeWidth";

const MARK_CHANNELS: MarkChannel[] = [
  "isRect", "a", "b", "c", "d", "e", "f",
  "halfX", "halfY", "shapeX", "shapeY", "cornerX", "cornerY", "outerCornerX", "outerCornerY",
  "fillX", "fillY", "fillCornerX", "fillCornerY", "opacity",
  "fillR", "fillG", "fillB", "fillA",
  "strokeR", "strokeG", "strokeB", "strokeA", "strokeWidth",
];

export type ShapeBatchSync = { ranges: DirtyRange[]; uploads: number; capacityChanged: boolean };

export type ShapeOperation = { kind: "run"; start: number; count: number } | { kind: "opacity"; pass: ShapePass } | { kind: "path"; mark: PathMark } | { kind: "text"; mark: TextMark };
export type ShapePass = { element: GpuElement | null; opacity: number; operations: ShapeOperation[] };

/** CPU-side mark batch. It intentionally knows SVG and d3 colors, but not Three. */
export class ShapeBatch {
  readonly buffer = new InstanceBuffer(MARK_CHANNELS, 1);
  private slots = new Map<GpuElement, number>();
  private marks: RetainedMark[] = [];
  /** Matrix-only changes do not upload unchanged SVG instance channels. */
  matrixRanges: DirtyRange[] = [];
  pass: ShapePass = { element: null, opacity: 1, operations: [] };
  passRevision = 0;
  private readonly retained = new WeakMap<GpuElement, RetainedNode>();
  private syncedRevision = -1;
  private origin: readonly [number, number] = [0, 0];

  constructor(readonly root: GpuElement, readonly type?: MarkType) {}

  // SVG roots rotate and scale about the viewport center by default. Groups
  // and standalone CPU batches retain the SVG user-space origin.
  sync(rootTransformOrigin: readonly [number, number] = [0, 0]): ShapeBatchSync {
    this.matrixRanges = [];
    const originChanged = this.origin[0] !== rootTransformOrigin[0] || this.origin[1] !== rootTransformOrigin[1];
    if (!originChanged && this.syncedRevision === this.root.subtreeRevision) {
      return { ranges: this.buffer.takeDirtyRanges(), uploads: this.buffer.uploads, capacityChanged: false };
    }
    const { marks, pass } = collectMarks(this.root, this.type, rootTransformOrigin, this.retained, originChanged);
    if (!samePassStructure(this.pass, pass)) this.passRevision++;
    this.pass = pass;
    const structureChanged = marks.length !== this.slots.size || marks.some((mark, index) => this.slots.get(mark.element) !== index);
    let capacityChanged = false;
    if (structureChanged) {
      const capacity = nextCapacity(marks.length);
      capacityChanged = capacity > this.buffer.capacity;
      this.buffer.ensureCapacity(capacity);
    }

    for (let index = 0; index < marks.length; index++) {
      const values = marks[index].values;
      if (this.slots.get(marks[index].element) !== index || differs(this.buffer, index, values)) this.buffer.write(index, values);
      if (this.marks[index]?.depth.z !== marks[index].depth.z || this.marks[index]?.depth.depth !== marks[index].depth.depth ||
        this.marks[index]?.center[0] !== marks[index].center[0] || this.marks[index]?.center[1] !== marks[index].center[1] ||
        Object.keys(marks[index].transform3d).some((key) => this.marks[index]?.transform3d[key as keyof Matrix4] !== marks[index].transform3d[key as keyof Matrix4])) {
        const last = this.matrixRanges.at(-1);
        if (last && last.start + last.count === index) last.count++;
        else this.matrixRanges.push({ start: index, count: 1 });
      }
      marks[index].element.clearDirty();
    }
    if (structureChanged) this.slots = new Map(marks.map((mark, index) => [mark.element, index]));
    this.marks = marks;
    this.syncedRevision = this.root.subtreeRevision;
    this.origin = [rootTransformOrigin[0], rootTransformOrigin[1]];
    return { ranges: this.buffer.takeDirtyRanges(), uploads: this.buffer.uploads, capacityChanged };
  }

  /** Depth retained by the last sync, separate from GPU instance data. */
  depthFor(element: GpuElement): Readonly<MarkDepth> | undefined {
    return this.slots.has(element) ? this.retained.get(element)?.marks[0]?.depth : undefined;
  }

  /** Full transform retained by the last sync, separate from instance channels. */
  transform3dFor(element: GpuElement): Readonly<Matrix4> | undefined {
    return this.slots.has(element) ? this.retained.get(element)?.marks[0]?.transform3d : undefined;
  }

  /** Renderer-only geometry data, in instance order, from the last sync. */
  markAt(index: number) { return this.marks[index]; }

  get count(): number {
    return this.slots.size;
  }
}

type Mark = { element: GpuElement; transform: AffineTransform; transform3d: Matrix4 };
type RetainedMark = Mark & { values: Record<MarkChannel, number>; depth: MarkDepth; center: readonly [number, number] };
type RetainedNode = { parent: GpuElement | null; revision: number; subtreeRevision: number; transform: AffineTransform; transform3d: Matrix4; marks: RetainedMark[]; pass: ShapePass };

function collectMarks(root: GpuElement, type: MarkType | undefined, [originX, originY]: readonly [number, number], retained: WeakMap<GpuElement, RetainedNode>, originChanged: boolean): RetainedNode {
  // Inherited transform and visibility change only with an ancestor's own
  // revision, which forces its subtree to be revisited below.
  const visit = (element: GpuElement, inherited: Matrix4, inheritedVisible: boolean, force: boolean, isRoot = false): RetainedNode => {
    const previous = retained.get(element);
    force ||= previous !== undefined && previous.parent !== element.parentNode;
    if (!force && previous?.subtreeRevision === element.subtreeRevision) return previous;
    const localChanged = !previous || previous.revision !== element.revision;
    if (presentation(element, "display") === "none") {
      const result = { parent: element.parentNode, revision: element.revision, subtreeRevision: element.subtreeRevision, transform: IDENTITY_TRANSFORM, transform3d: IDENTITY_MATRIX4, marks: [], pass: { element: null, opacity: 1, operations: [] } };
      retained.set(element, result);
      return result;
    }
    assertSupported(element, isRoot);
    warnStyleAttribute(element);
    const visibility = presentation(element, "visibility");
    const visible = visibility === "hidden" || visibility === "collapse" ? false : visibility === "visible" ? true : inheritedVisible;
    let transform = previous?.transform;
    let transform3d = previous?.transform3d;
    if (!transform || !transform3d || force || localChanged) {
      const local = parseTransform3D(element.getAttribute("transform"));
      if (isRoot) {
        const origin = { ...IDENTITY_MATRIX4, m41: originX, m42: originY };
        const inverseOrigin = { ...IDENTITY_MATRIX4, m41: -originX, m42: -originY };
        const viewBox = rootViewBoxTransform(element.getAttribute("viewBox"), element.getAttribute("preserveAspectRatio"), originX * 2, originY * 2);
        transform3d = multiplyMatrix4(multiplyMatrix4(multiplyMatrix4(origin, local), inverseOrigin), matrixOf(viewBox));
      } else transform3d = multiplyMatrix4(inherited, local);
      transform = affineOf(transform3d);
    }
    if (["circle", "ellipse", "rect", "path", "line", "polyline", "text"].includes(element.tagName) &&
      (transform3d.m14 !== 0 || transform3d.m24 !== 0 || transform3d.m34 !== 0 || transform3d.m44 !== 1)) {
      throw new Error("SVG transform with a perspective row is not supported in @threegpu/d3: perspective is the camera's");
    }
    const marks: RetainedMark[] = [];
    const pass: ShapePass = { element: null, opacity: 1, operations: [] };
    if (["circle", "ellipse", "rect"].includes(element.tagName)) {
      if (visible && (type === undefined || element.tagName === type)) {
        const mark = { element, transform, transform3d };
        const { cx, cy } = readShape(element, 0);
        marks.push({ ...mark, values: readMark(mark), depth: readMarkDepth(element), center: [cx, cy] });
        pass.operations.push({ kind: "run", start: 0, count: 1 });
      }
    } else if (["path", "line", "polyline"].includes(element.tagName)) {
      if (visible && type === undefined) pass.operations.push({ kind: "path", mark: readPathMark(element, transform, transform3d) });
    } else if (element.tagName === "text") {
      if (visible && type === undefined) pass.operations.push({ kind: "text", mark: readTextMark(element, transform, transform3d) });
    } else {
      const opacity = localOpacity(element);
      const target: ShapePass = opacity === 1 ? pass : { element, opacity, operations: [] };
      if (target !== pass) pass.operations.push({ kind: "opacity", pass: target });
      for (const child of element.children) {
        // Ancestor attributes and styles can change inherited paint or transforms.
        // Structural changes alone do not invalidate unchanged child values.
        const result = visit(child, transform3d, visible, force || localChanged);
        const offset = marks.length;
        for (const mark of result.marks) marks.push(mark);
        appendOperations(target, result.pass, offset);
      }
    }
    const result = { parent: element.parentNode, revision: element.revision, subtreeRevision: element.subtreeRevision, transform, transform3d, marks, pass };
    retained.set(element, result);
    return result;
  };
  return visit(root, IDENTITY_MATRIX4, true, originChanged, true);
}

function presentation(element: GpuElement, name: string): string {
  return (element.style.getPropertyValue(name) || element.getAttribute(name) || "").trim();
}

// The style attribute string is stored for d3 round-trips but never parsed.
// Warn once per document; skipped when a React Native production build sets __DEV__ false.
const warnedDocuments = new WeakSet<GpuElement["ownerDocument"]>();
function warnStyleAttribute(element: GpuElement): void {
  if (warnedDocuments.has(element.ownerDocument) || !element.getAttribute("style")?.trim()) return;
  if ((globalThis as { __DEV__?: boolean }).__DEV__ === false) return;
  warnedDocuments.add(element.ownerDocument);
  console.warn(`[@threegpu/d3] The SVG style attribute ("${element.getAttribute("style")}" on ${element.tagName}) is not parsed. Use .style(name, value) or .attr(name, value) instead.`);
}

function appendOperations(target: ShapePass, source: ShapePass, offset: number): void {
  for (const operation of source.operations) {
    if (operation.kind === "run") {
      const previous = target.operations.at(-1);
      if (previous?.kind === "run") previous.count += operation.count;
      else target.operations.push({ kind: "run", start: operation.start + offset, count: operation.count });
    } else if (operation.kind === "path" || operation.kind === "text") {
      target.operations.push(operation);
    } else {
      const pass: ShapePass = { element: operation.pass.element, opacity: operation.pass.opacity, operations: [] };
      appendOperations(pass, operation.pass, offset);
      target.operations.push({ kind: "opacity", pass });
    }
  }
}

function samePassStructure(first: ShapePass, second: ShapePass): boolean {
  return first.element === second.element && first.operations.length === second.operations.length && first.operations.every((operation, index) => {
    const other = second.operations[index];
    return operation.kind === "run" ? other.kind === "run" && operation.start === other.start && operation.count === other.count
      : operation.kind === "path" ? other.kind === "path" && operation.mark === other.mark
      : operation.kind === "text" ? other.kind === "text" && operation.mark === other.mark
      : other.kind === "opacity" && samePassStructure(operation.pass, other.pass);
  });
}

function assertSupported(element: GpuElement, isRoot: boolean): void {
  if (!(isRoot ? element.tagName === "svg" : ["g", "circle", "ellipse", "rect", "path", "line", "polyline", "text"].includes(element.tagName))) {
    throw new Error(`SVG ${element.tagName} is not supported in @threegpu/d3. Use circle, ellipse, rect, path, line, or polyline marks inside g groups; see the package README for the supported surface.`);
  }
  // A <title> or <desc> child is a tooltip or description. Marks never walk their children, so it is ignored; text reads its children as label text, so it keeps refusing.
  const tooltipOnly = element.tagName !== "text" && element.children.every((child) => ["title", "desc"].includes(child.tagName));
  if (["circle", "ellipse", "rect", "path", "line", "polyline", "text"].includes(element.tagName) && element.children.length > 0 && !tooltipOnly) {
    throw new Error(`SVG ${element.tagName} children are not supported in @threegpu/d3`);
  }
  for (const [name, defaultValue] of [["filter", "none"], ["mask", "none"], ["clip-path", "none"], ["mix-blend-mode", "normal"], ["blend-mode", "normal"], ["stroke-dasharray", "none"], ["stroke-dashoffset", "0"], ["vector-effect", "none"], ["marker-start", "none"], ["marker-mid", "none"], ["marker-end", "none"]]) {
    const value = element.style.getPropertyValue(name) || element.getAttribute(name);
    if (value && value !== defaultValue) throw new Error(`SVG ${name} is not supported in @threegpu/d3`);
  }
}

function localOpacity(element: GpuElement): number {
  const value = element.style.getPropertyValue("opacity") || element.getAttribute("opacity");
  if (value === null || value === "") return 1;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error("opacity must be a finite number in @threegpu/d3");
  return Math.max(0, Math.min(1, parsed));
}

function readMark(mark: Mark): Record<MarkChannel, number> {
  const { element } = mark;
  const strokeWidth = Math.max(0, numberStyle(element, "stroke-width", 1));
  const opacity = localOpacity(element);
  const fillOpacity = Math.max(0, Math.min(1, numberStyle(element, "fill-opacity", 1)));
  const strokeOpacity = Math.max(0, Math.min(1, numberStyle(element, "stroke-opacity", 1)));
  const [fillR, fillG, fillB, fillA] = readColor(element, "fill", "black", fillOpacity);
  const [strokeR, strokeG, strokeB, strokeA] = readColor(element, "stroke", "none", strokeOpacity);
  const shape = readShape(element, strokeA > 0 ? strokeWidth / 2 : 0);
  const fillShape = readShape(element, 0);
  const transform = multiplyTransforms(mark.transform, { ...IDENTITY_TRANSFORM, e: shape.cx, f: shape.cy });
  const values = {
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
    fillX: shape.halfX === 0 ? 0 : fillShape.halfX / shape.halfX,
    fillY: shape.halfY === 0 ? 0 : fillShape.halfY / shape.halfY,
    fillCornerX: shape.halfX === 0 ? 0 : fillShape.halfX * fillShape.cornerX / shape.halfX,
    fillCornerY: shape.halfY === 0 ? 0 : fillShape.halfY * fillShape.cornerY / shape.halfY,
    opacity, fillR, fillG, fillB, fillA,
    strokeR, strokeG, strokeB, strokeA,
    strokeWidth,
  };
  if (Object.values(values).some((value) => !Number.isFinite(Math.fround(value)))) {
    throw new Error(`SVG ${element.tagName} channels must be finite in @threegpu/d3`);
  }
  return values;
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
  // SVG uses square corners when either radius is zero. A stroke expands
  // those corners with a miter join, not a new round corner.
  const square = rx === 0 || ry === 0;
  return {
    cx: numberAttribute(element, "x", 0) + width / 2,
    cy: numberAttribute(element, "y", 0) + height / 2,
    halfX,
    halfY,
    shapeX: halfX === 0 ? 0 : Math.max(0, width / 2 - strokeInset) / halfX,
    shapeY: halfY === 0 ? 0 : Math.max(0, height / 2 - strokeInset) / halfY,
    cornerX: square || halfX === 0 ? 0 : Math.max(0, rx - strokeInset) / halfX,
    cornerY: square || halfY === 0 ? 0 : Math.max(0, ry - strokeInset) / halfY,
    outerCornerX: square || halfX === 0 ? 0 : Math.min(width / 2, rx + strokeInset) / halfX,
    outerCornerY: square || halfY === 0 ? 0 : Math.min(height / 2, ry + strokeInset) / halfY,
  };
}

function readColor(element: GpuElement, name: "fill" | "stroke", fallback: string, opacity: number): [number, number, number, number] {
  let value = computed(element, name) || fallback;
  if (value === "currentColor") value = computed(element, "color") || "black";
  if (value === "none") return [0, 0, 0, 0];
  const parsed = color(value);
  if (!parsed) throw new Error(`${name} ${value} is not a CSS color in @threegpu/d3`);
  const rgb = parsed.rgb().clamp();
  if (rgb.opacity === 0) return [0, 0, 0, 0];
  // SVG paints and source-over use display-encoded sRGB. The Canvas overlay
  // contract uses the same encoding; keep paint values in that space.
  return [rgb.r / 255, rgb.g / 255, rgb.b / 255, Math.max(0, Math.min(1, rgb.opacity * opacity))];
}

function numberStyle(element: GpuElement, name: string, fallback: number): number {
  const value = computed(element, name);
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`${name} must be a finite number in @threegpu/d3`);
  return parsed;
}

function computed(element: GpuElement, name: string): string {
  return element.ownerDocument.defaultView.getComputedStyle(element).getPropertyValue(name);
}

function numberAttribute(element: GpuElement, name: string, fallback: number): number {
  const value = element.getAttribute(name);
  if (value === null) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`${element.tagName} ${name} must be a finite number in @threegpu/d3`);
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

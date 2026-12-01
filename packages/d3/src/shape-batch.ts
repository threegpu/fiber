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

const MARK_CHANNELS: readonly MarkChannel[] = [
  "isRect", "a", "b", "c", "d", "e", "f",
  "halfX", "halfY", "shapeX", "shapeY", "cornerX", "cornerY", "outerCornerX", "outerCornerY",
  "fillX", "fillY", "fillCornerX", "fillCornerY", "opacity",
  "fillR", "fillG", "fillB", "fillA",
  "strokeR", "strokeG", "strokeB", "strokeA", "strokeWidth",
];

const SHAPE_TAGS = new Set(["circle", "ellipse", "rect"]);
const PATH_TAGS = new Set(["path", "line", "polyline"]);
const MARK_TAGS = new Set(["circle", "ellipse", "rect", "path", "line", "polyline", "text"]);
const CHILD_TAGS = new Set(["g", "circle", "ellipse", "rect", "path", "line", "polyline", "text"]);
const UNSUPPORTED_STYLES: readonly (readonly [string, string])[] = [
  ["filter", "none"], ["mask", "none"], ["clip-path", "none"], ["mix-blend-mode", "normal"],
  ["blend-mode", "normal"], ["stroke-dasharray", "none"], ["stroke-dashoffset", "0"],
  ["vector-effect", "none"], ["marker-start", "none"], ["marker-mid", "none"], ["marker-end", "none"],
];

const colorCache = new Map<string, readonly [number, number, number, number]>();

function sameMatrix4(a: Matrix4 | undefined, b: Matrix4): boolean {
  if (a === b) return true;
  if (!a) return false;
  return a.m11 === b.m11 && a.m12 === b.m12 && a.m13 === b.m13 && a.m14 === b.m14 &&
    a.m21 === b.m21 && a.m22 === b.m22 && a.m23 === b.m23 && a.m24 === b.m24 &&
    a.m31 === b.m31 && a.m32 === b.m32 && a.m33 === b.m33 && a.m34 === b.m34 &&
    a.m41 === b.m41 && a.m42 === b.m42 && a.m43 === b.m43 && a.m44 === b.m44;
}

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
    let structureChanged = marks.length !== this.slots.size;
    if (!structureChanged) {
      for (let i = 0; i < marks.length; i++) {
        if (this.slots.get(marks[i].element) !== i) { structureChanged = true; break; }
      }
    }
    let capacityChanged = false;
    if (structureChanged) {
      const capacity = nextCapacity(marks.length);
      capacityChanged = capacity > this.buffer.capacity;
      this.buffer.ensureCapacity(capacity);
    }

    const prevMarks = this.marks;
    const slots = this.slots;
    const buffer = this.buffer;
    const matrixRanges = this.matrixRanges;
    for (let index = 0; index < marks.length; index++) {
      const next = marks[index];
      const prev = prevMarks[index];
      const sameSlot = !structureChanged && prev !== undefined && prev.element === next.element;
      if (sameSlot && prev === next) {
        next.element.clearDirty();
        continue;
      }
      const forceWrite = !sameSlot && slots.get(next.element) !== index;
      buffer.writeIfChanged(index, next.values, forceWrite);
      if (prev === undefined || prev.depth.z !== next.depth.z || prev.depth.depth !== next.depth.depth ||
        prev.center[0] !== next.center[0] || prev.center[1] !== next.center[1] ||
        !sameMatrix4(prev.transform3d, next.transform3d)) {
        const last = matrixRanges.length ? matrixRanges[matrixRanges.length - 1] : undefined;
        if (last && last.start + last.count === index) last.count++;
        else matrixRanges.push({ start: index, count: 1 });
      }
      next.element.clearDirty();
    }
    if (structureChanged) {
      const nextSlots = new Map<GpuElement, number>();
      for (let i = 0; i < marks.length; i++) nextSlots.set(marks[i].element, i);
      this.slots = nextSlots;
    }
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
      const localAttr = element.getAttribute("transform");
      if (isRoot) {
        const local = parseTransform3D(localAttr);
        const origin = { ...IDENTITY_MATRIX4, m41: originX, m42: originY };
        const inverseOrigin = { ...IDENTITY_MATRIX4, m41: -originX, m42: -originY };
        const viewBox = rootViewBoxTransform(element.getAttribute("viewBox"), element.getAttribute("preserveAspectRatio"), originX * 2, originY * 2);
        transform3d = multiplyMatrix4(multiplyMatrix4(multiplyMatrix4(origin, local), inverseOrigin), matrixOf(viewBox));
        transform = affineOf(transform3d);
      } else if (!localAttr) {
        transform3d = inherited;
        transform = inherited === IDENTITY_MATRIX4 ? IDENTITY_TRANSFORM : affineOf(transform3d);
      } else {
        transform3d = multiplyMatrix4(inherited, parseTransform3D(localAttr));
        transform = affineOf(transform3d);
      }
    }
    const tag = element.tagName;
    if (MARK_TAGS.has(tag) &&
      (transform3d.m14 !== 0 || transform3d.m24 !== 0 || transform3d.m34 !== 0 || transform3d.m44 !== 1)) {
      throw new Error("SVG transform with a perspective row is not supported in @threegpu/d3: perspective is the camera's");
    }
    const marks: RetainedMark[] = [];
    const pass: ShapePass = { element: null, opacity: 1, operations: [] };
    if (SHAPE_TAGS.has(tag)) {
      if (visible && (type === undefined || tag === type)) {
        const mark = { element, transform, transform3d };
        const { values, cx, cy } = readMark(mark);
        marks.push({ ...mark, values, depth: readMarkDepth(element), center: [cx, cy] });
        pass.operations.push({ kind: "run", start: 0, count: 1 });
      }
    } else if (PATH_TAGS.has(tag)) {
      if (visible && type === undefined) pass.operations.push({ kind: "path", mark: readPathMark(element, transform, transform3d) });
    } else if (tag === "text") {
      if (visible && type === undefined) pass.operations.push({ kind: "text", mark: readTextMark(element, transform, transform3d) });
    } else {
      const opacity = localOpacity(element);
      const target: ShapePass = opacity === 1 ? pass : { element, opacity, operations: [] };
      if (target !== pass) pass.operations.push({ kind: "opacity", pass: target });
      const forceChild = force || localChanged;
      for (const child of element.children) {
        // Ancestor attributes and styles can change inherited paint or transforms.
        // Structural changes alone do not invalidate unchanged child values.
        const result = visit(child, transform3d, visible, forceChild);
        const offset = marks.length;
        const childMarks = result.marks;
        for (let j = 0; j < childMarks.length; j++) marks.push(childMarks[j]);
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
  const value = element.style.getPropertyValue(name) || element.getAttribute(name);
  return value ? value.trim() : "";
}

// The style attribute string is stored for d3 round-trips but never parsed.
// Warn once per document; skipped when a React Native production build sets __DEV__ false.
const warnedDocuments = new WeakSet<GpuElement["ownerDocument"]>();
function warnStyleAttribute(element: GpuElement): void {
  if (warnedDocuments.has(element.ownerDocument)) return;
  const styleAttr = element.getAttribute("style");
  if (!styleAttr || !styleAttr.trim()) return;
  if ((globalThis as { __DEV__?: boolean }).__DEV__ === false) return;
  warnedDocuments.add(element.ownerDocument);
  console.warn(`[@threegpu/d3] The SVG style attribute ("${styleAttr}" on ${element.tagName}) is not parsed. Use .style(name, value) or .attr(name, value) instead.`);
}

function appendOperations(target: ShapePass, source: ShapePass, offset: number): void {
  const ops = source.operations;
  for (let i = 0; i < ops.length; i++) {
    const operation = ops[i];
    if (operation.kind === "run") {
      const previous = target.operations.length ? target.operations[target.operations.length - 1] : undefined;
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
  if (first.element !== second.element || first.operations.length !== second.operations.length) return false;
  for (let i = 0; i < first.operations.length; i++) {
    const operation = first.operations[i];
    const other = second.operations[i];
    if (operation.kind !== other.kind) return false;
    if (operation.kind === "run") {
      if (operation.start !== (other as typeof operation).start || operation.count !== (other as typeof operation).count) return false;
    } else if (operation.kind === "path") {
      if (operation.mark !== (other as typeof operation).mark) return false;
    } else if (operation.kind === "text") {
      if (operation.mark !== (other as typeof operation).mark) return false;
    } else {
      if (!samePassStructure(operation.pass, (other as typeof operation).pass)) return false;
    }
  }
  return true;
}

function assertSupported(element: GpuElement, isRoot: boolean): void {
  const tag = element.tagName;
  if (!(isRoot ? tag === "svg" : CHILD_TAGS.has(tag))) {
    throw new Error(`SVG ${tag} is not supported in @threegpu/d3. Use circle, ellipse, rect, path, line, or polyline marks inside g groups; see the package README for the supported surface.`);
  }
  // A <title> or <desc> child is a tooltip or description. Marks never walk their children, so it is ignored; text reads its children as label text, so it keeps refusing.
  if (element.children.length > 0 && MARK_TAGS.has(tag)) {
    const tooltipOnly = tag !== "text" && element.children.every((child) => child.tagName === "title" || child.tagName === "desc");
    if (!tooltipOnly) throw new Error(`SVG ${tag} children are not supported in @threegpu/d3`);
  }
  if (element.__hasUnsupportedStyle) {
    for (let i = 0; i < UNSUPPORTED_STYLES.length; i++) {
      const [name, defaultValue] = UNSUPPORTED_STYLES[i];
      const value = element.style.getPropertyValue(name) || element.getAttribute(name);
      if (value && value !== defaultValue) throw new Error(`SVG ${name} is not supported in @threegpu/d3`);
    }
  }
}

function localOpacity(element: GpuElement): number {
  const value = element.style.getPropertyValue("opacity") || element.getAttribute("opacity");
  if (value === null || value === "") return 1;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error("opacity must be a finite number in @threegpu/d3");
  return Math.max(0, Math.min(1, parsed));
}

function readMark(mark: Mark): { values: Record<MarkChannel, number>; cx: number; cy: number } {
  const { element } = mark;
  const strokeWidth = Math.max(0, numberStyle(element, "stroke-width", 1));
  const opacity = localOpacity(element);
  const fillOpacity = Math.max(0, Math.min(1, numberStyle(element, "fill-opacity", 1)));
  const strokeOpacity = Math.max(0, Math.min(1, numberStyle(element, "stroke-opacity", 1)));
  const [fillR, fillG, fillB, fillA] = readColor(element, "fill", "black", fillOpacity);
  const [strokeR, strokeG, strokeB, strokeA] = readColor(element, "stroke", "none", strokeOpacity);
  const fillShape = readShape(element, 0);
  const shape = strokeA > 0 && strokeWidth > 0 ? readShape(element, strokeWidth / 2) : fillShape;
  const t = mark.transform;
  const e = t.a * shape.cx + t.c * shape.cy + t.e;
  const f = t.b * shape.cx + t.d * shape.cy + t.f;
  const fillX = shape.halfX === 0 ? 0 : fillShape.halfX / shape.halfX;
  const fillY = shape.halfY === 0 ? 0 : fillShape.halfY / shape.halfY;
  const fillCornerX = shape.halfX === 0 ? 0 : fillShape.halfX * fillShape.cornerX / shape.halfX;
  const fillCornerY = shape.halfY === 0 ? 0 : fillShape.halfY * fillShape.cornerY / shape.halfY;
  if (
    !Number.isFinite(Math.fround(t.a)) || !Number.isFinite(Math.fround(t.b)) ||
    !Number.isFinite(Math.fround(t.c)) || !Number.isFinite(Math.fround(t.d)) ||
    !Number.isFinite(Math.fround(e)) || !Number.isFinite(Math.fround(f)) ||
    !Number.isFinite(Math.fround(shape.halfX)) || !Number.isFinite(Math.fround(shape.halfY)) ||
    !Number.isFinite(Math.fround(shape.shapeX)) || !Number.isFinite(Math.fround(shape.shapeY)) ||
    !Number.isFinite(Math.fround(shape.cornerX)) || !Number.isFinite(Math.fround(shape.cornerY)) ||
    !Number.isFinite(Math.fround(shape.outerCornerX)) || !Number.isFinite(Math.fround(shape.outerCornerY)) ||
    !Number.isFinite(Math.fround(fillX)) || !Number.isFinite(Math.fround(fillY)) ||
    !Number.isFinite(Math.fround(fillCornerX)) || !Number.isFinite(Math.fround(fillCornerY)) ||
    !Number.isFinite(Math.fround(strokeWidth))
  ) {
    throw new Error(`SVG ${element.tagName} channels must be finite in @threegpu/d3`);
  }
  return {
    cx: fillShape.cx,
    cy: fillShape.cy,
    values: {
      a: t.a, b: t.b, c: t.c, d: t.d, e, f,
      isRect: element.tagName === "rect" ? 1 : 0,
      halfX: shape.halfX,
      halfY: shape.halfY,
      shapeX: shape.shapeX,
      shapeY: shape.shapeY,
      cornerX: shape.cornerX,
      cornerY: shape.cornerY,
      outerCornerX: shape.outerCornerX,
      outerCornerY: shape.outerCornerY,
      fillX, fillY, fillCornerX, fillCornerY,
      opacity, fillR, fillG, fillB, fillA,
      strokeR, strokeG, strokeB, strokeA,
      strokeWidth,
    },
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
  let cached = colorCache.get(value);
  if (!cached) {
    const parsed = color(value);
    if (!parsed) throw new Error(`${name} ${value} is not a CSS color in @threegpu/d3`);
    const rgb = parsed.rgb().clamp();
    cached = rgb.opacity === 0 ? [0, 0, 0, 0] : [rgb.r / 255, rgb.g / 255, rgb.b / 255, rgb.opacity];
    if (colorCache.size >= 512) colorCache.clear();
    colorCache.set(value, cached);
  }
  if (cached[3] === 0) return [0, 0, 0, 0];
  // SVG paints and source-over use display-encoded sRGB. The Canvas overlay
  // contract uses the same encoding; keep paint values in that space.
  return [cached[0], cached[1], cached[2], Math.max(0, Math.min(1, cached[3] * opacity))];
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

function nextCapacity(count: number): number {
  let capacity = 1;
  while (capacity < count) capacity *= 2;
  return capacity;
}

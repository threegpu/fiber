import { BufferGeometry, Float32BufferAttribute, ShapeGeometry, ShapePath, Vector2 } from "three/webgpu";
import type { PathMark } from "./path-mark";

/** SVG command parser with no browser DOM dependency. */
export function parseSvgPath(data: string): ShapePath {
  const path = new ShapePath();
  let offset = 0, command = "", previous = "", x = 0, y = 0, startX = 0, startY = 0, controlX = 0, controlY = 0;
  const skip = () => { while (/[\s,]/.test(data[offset] || "") && offset < data.length) offset++; };
  const fail = (): never => { throw new Error(`Invalid SVG path data at ${offset} in @threegpu/d3`); };
  const number = () => {
    skip();
    const match = /^[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][+-]?\d+)?/.exec(data.slice(offset));
    if (!match) return fail();
    offset += match[0].length;
    const result = Number(match[0]);
    if (!Number.isFinite(Math.fround(result))) return fail();
    return result;
  };
  const flag = () => { skip(); const value = data[offset++]; if (value !== "0" && value !== "1") return fail(); return value === "1"; };
  while (true) {
    skip();
    if (offset === data.length) break;
    if (/[a-zA-Z]/.test(data[offset])) command = data[offset++];
    else if (!command) fail();
    const upper = command.toUpperCase(), relative = command !== upper;
    if (!path.currentPath && upper !== "M") fail();
    if (previous === "Z" && upper !== "M" && upper !== "Z") path.moveTo(x, y);
    const point = (): [number, number] => {
      const a = number(), b = number();
      return [a + (relative ? x : 0), b + (relative ? y : 0)];
    };
    let endX = x, endY = y;
    switch (upper) {
      case "M":
        [endX, endY] = point();
        path.moveTo(endX, endY);
        startX = endX; startY = endY;
        command = relative ? "l" : "L";
        break;
      case "L":
        [endX, endY] = point(); path.lineTo(endX, endY); break;
      case "H":
        endX = number() + (relative ? x : 0); path.lineTo(endX, endY); break;
      case "V":
        endY = number() + (relative ? y : 0); path.lineTo(endX, endY); break;
      case "C": {
        const first = point(), second = point();
        [endX, endY] = point();
        path.bezierCurveTo(...first, ...second, endX, endY);
        [controlX, controlY] = second;
        break;
      }
      case "S": {
        const first = ["C", "S"].includes(previous) ? [2 * x - controlX, 2 * y - controlY] : [x, y];
        const second = point();
        [endX, endY] = point();
        path.bezierCurveTo(first[0], first[1], ...second, endX, endY);
        [controlX, controlY] = second;
        break;
      }
      case "Q": {
        const control = point(); [endX, endY] = point();
        path.quadraticCurveTo(...control, endX, endY);
        [controlX, controlY] = control;
        break;
      }
      case "T": {
        const control = ["Q", "T"].includes(previous) ? [2 * x - controlX, 2 * y - controlY] : [x, y];
        [endX, endY] = point();
        path.quadraticCurveTo(control[0], control[1], endX, endY);
        [controlX, controlY] = control;
        break;
      }
      case "A": {
        const rx = number(), ry = number(), rotation = number() * Math.PI / 180;
        if (rx < 0 || ry < 0) fail();
        const large = flag(), sweep = flag();
        [endX, endY] = point();
        appendArc(path, x, y, rx, ry, rotation, large, sweep, endX, endY);
        break;
      }
      case "Z":
        path.currentPath!.closePath();
        path.currentPath!.autoClose = true;
        path.currentPath!.currentPoint.set(startX, startY);
        endX = startX; endY = startY; command = ""; break;
      default: fail();
    }
    x = endX; y = endY; previous = upper;
  }
  return path;
}

// SVG endpoint-to-center arc conversion. ShapePath stores the resulting ellipse.
function appendArc(path: ShapePath, x: number, y: number, rx: number, ry: number, rotation: number, large: boolean, sweep: boolean, endX: number, endY: number): void {
  if (x === endX && y === endY) return;
  if (rx === 0 || ry === 0) { path.lineTo(endX, endY); return; }
  const cos = Math.cos(rotation), sin = Math.sin(rotation);
  const px = cos * (x - endX) / 2 + sin * (y - endY) / 2;
  const py = -sin * (x - endX) / 2 + cos * (y - endY) / 2;
  const scale = Math.sqrt(px * px / (rx * rx) + py * py / (ry * ry));
  if (scale > 1) { rx *= scale; ry *= scale; }
  const denominator = rx * rx * py * py + ry * ry * px * px;
  const factor = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - denominator) / denominator));
  const cx = factor * rx * py / ry, cy = -factor * ry * px / rx;
  const centerX = cos * cx - sin * cy + (x + endX) / 2;
  const centerY = sin * cx + cos * cy + (y + endY) / 2;
  const first = new Vector2((px - cx) / rx, (py - cy) / ry);
  const last = new Vector2((-px - cx) / rx, (-py - cy) / ry);
  const start = Math.atan2(first.y, first.x);
  let delta = Math.atan2(first.x * last.y - first.y * last.x, first.dot(last));
  if (!sweep && delta > 0) delta -= Math.PI * 2;
  if (sweep && delta < 0) delta += Math.PI * 2;
  path.currentPath!.absellipse(centerX, centerY, rx, ry, start, start + delta, !sweep, rotation);
}

export type PathGeometry = { fill: BufferGeometry[]; stroke: BufferGeometry[] };

/** Geometry writes opaque coverage, so overlapping stroke triangles form a union. */
export function createPathGeometry(mark: PathMark): PathGeometry {
  const parsed = parseSvgPath(mark.data);
  const flat = new ShapePath();
  flat.userData.style = { fillRule: mark.fillRule };
  const contours = parsed.subPaths.map((subpath) => {
    const points = subpath.getPoints(128).filter((point, index, all) => index === 0 || point.distanceToSquared(all[index - 1]) > 1e-16);
    if (points.length === 0) points.push(subpath.currentPoint.clone());
    flat.moveTo(points[0].x, points[0].y);
    for (const point of points.slice(1)) flat.lineTo(point.x, point.y);
    return points;
  });
  const result: PathGeometry = { fill: [], stroke: [] };
  try {
    if (mark.fill[3] > 0 && mark.element.tagName !== "line") {
      assertSimpleContours(contours);
      const shapes = flat.toShapes();
      if (shapes.length) result.fill.push(new ShapeGeometry(shapes));
    }
    if (mark.stroke[3] > 0 && mark.width > 0) {
      for (const [index, points] of contours.entries()) {
        if (parsed.subPaths[index].curves.length === 0) continue;
        const geometry = tessellateStroke(points, parsed.subPaths[index].autoClose, mark);
        if (geometry) result.stroke.push(geometry);
      }
    }
    if (mark.element.tagName === "line" && parsed.subPaths[0]?.curves.length) {
      const curves = parsed.subPaths[0].curves;
      const first = curves[0].getPoint(0), last = curves.at(-1)!.getPoint(1);
      const dx = last.x - first.x, dy = last.y - first.y, lengthSquared = dx * dx + dy * dy;
      for (const geometry of result.stroke) {
        const position = geometry.getAttribute("position");
        for (let i = 0; i < position.count; i++) {
          const t = lengthSquared === 0 ? 0 : ((position.getX(i) - first.x) * dx + (position.getY(i) - first.y) * dy) / lengthSquared;
          position.setZ(i, mark.z1 + Math.max(0, Math.min(1, t)) * (mark.z2 - mark.z1));
        }
      }
    }
    for (const geometry of [...result.fill, ...result.stroke]) {
      const array = geometry.getAttribute("position").array;
      if (Array.from(array).some((value) => !Number.isFinite(value))) throw new Error("SVG path geometry exceeds finite float32 in @threegpu/d3");
    }
    return result;
  } catch (error) {
    for (const geometry of [...result.fill, ...result.stroke]) geometry.dispose();
    throw error;
  }
}

// Segment bodies remain complete. The masks make their overlaps harmless,
// avoiding the fold-trimming holes in whole-polyline stroke helpers.
function tessellateStroke(input: Vector2[], closed: boolean, mark: PathMark): BufferGeometry | null {
  const points = [...input];
  if (closed && points.length > 1 && points[0].distanceToSquared(points.at(-1)!) < 1e-16) points.pop();
  const vertices: number[] = [], half = mark.width / 2;
  const triangle = (a: Vector2, b: Vector2, c: Vector2) => { for (const point of [a, b, c]) vertices.push(point.x, point.y, 0); };
  const quad = (a: Vector2, b: Vector2, c: Vector2, d: Vector2) => { triangle(a, b, c); triangle(a, c, d); };
  const offset = (point: Vector2, normal: Vector2, scale: number) => point.clone().addScaledVector(normal, scale);
  const circle = (center: Vector2, start = 0, angle = Math.PI * 2) => {
    const divisions = Math.max(2, Math.ceil(Math.abs(angle) / (Math.PI * 2) * 128));
    const at = (step: number) => new Vector2(center.x + Math.cos(start + angle * step / divisions) * half, center.y + Math.sin(start + angle * step / divisions) * half);
    for (let index = 0; index < divisions; index++) triangle(center, at(index), at(index + 1));
  };
  const cross = (a: Vector2, b: Vector2) => a.x * b.y - a.y * b.x;
  const direction = (a: Vector2, b: Vector2) => b.clone().sub(a).normalize();
  const normal = (vector: Vector2) => new Vector2(-vector.y, vector.x);
  const segments = closed ? points.length : points.length - 1;
  for (let index = 0; index < segments; index++) {
    const a = points[index], b = points[(index + 1) % points.length], n = normal(direction(a, b));
    quad(offset(a, n, half), offset(b, n, half), offset(b, n, -half), offset(a, n, -half));
  }
  for (let index = closed ? 0 : 1; index < (closed ? points.length : points.length - 1); index++) {
    const point = points[index], incoming = direction(points[(index + points.length - 1) % points.length], point), outgoing = direction(point, points[(index + 1) % points.length]);
    const turn = cross(incoming, outgoing);
    if (Math.abs(turn) < 1e-12) {
      if (incoming.dot(outgoing) < 0 && mark.join === "round") circle(point);
      continue;
    }
    const outer = -Math.sign(turn), first = offset(point, normal(incoming), half * outer), last = offset(point, normal(outgoing), half * outer);
    if (mark.join === "round") circle(point, Math.atan2(first.y - point.y, first.x - point.x), Math.atan2(turn, incoming.dot(outgoing)));
    else {
      triangle(point, first, last);
      if (mark.join === "miter") {
        const length = cross(last.clone().sub(first), outgoing) / turn;
        const miter = first.clone().addScaledVector(incoming, length);
        if (miter.distanceTo(point) <= half * mark.miterLimit) triangle(first, miter, last);
      }
    }
  }
  if (!closed && points.length === 1 && mark.cap !== "butt") {
    if (mark.cap === "round") circle(points[0]);
    else {
      const p = points[0];
      quad(new Vector2(p.x - half, p.y - half), new Vector2(p.x + half, p.y - half), new Vector2(p.x + half, p.y + half), new Vector2(p.x - half, p.y + half));
    }
  } else if (!closed && points.length > 1) {
    for (const [point, directionOut] of [[points[0], direction(points[1], points[0])], [points.at(-1)!, direction(points.at(-2)!, points.at(-1)!)]] as const) {
      if (mark.cap === "round") circle(point);
      if (mark.cap === "square") {
        const n = normal(directionOut), end = offset(point, directionOut, half);
        quad(offset(point, n, half), offset(end, n, half), offset(end, n, -half), offset(point, n, -half));
      }
    }
  }
  return vertices.length ? new BufferGeometry().setAttribute("position", new Float32BufferAttribute(vertices, 3)) : null;
}

// ShapePath/earcut classify simple nested contours. Reject unsupported crossings
// rather than returning plausible but incorrect fills for arbitrary SVG paths.
function assertSimpleContours(contours: Vector2[][]): void {
  const edges = contours.flatMap((points, contour) => {
    const open = points.length > 1 && points[0].equals(points.at(-1)!) ? points.slice(0, -1) : points;
    if (open.length < 3) return [];
    return open.map((first, index) => ({ first, last: open[(index + 1) % open.length], contour, index, count: open.length }));
  });
  const cross = (a: Vector2, b: Vector2, c: Vector2) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const on = (a: Vector2, b: Vector2, c: Vector2) => cross(a, b, c) === 0 && c.x >= Math.min(a.x, b.x) && c.x <= Math.max(a.x, b.x) && c.y >= Math.min(a.y, b.y) && c.y <= Math.max(a.y, b.y);
  for (let index = 0; index < edges.length; index++) for (let next = index + 1; next < edges.length; next++) {
    const a = edges[index], b = edges[next];
    if (a.contour === b.contour && (Math.abs(a.index - b.index) === 1 || Math.abs(a.index - b.index) === a.count - 1)) continue;
    const first = cross(a.first, a.last, b.first), second = cross(a.first, a.last, b.last);
    const third = cross(b.first, b.last, a.first), fourth = cross(b.first, b.last, a.last);
    if ((first * second < 0 && third * fourth < 0) || on(a.first, a.last, b.first) || on(a.first, a.last, b.last) || on(b.first, b.last, a.first) || on(b.first, b.last, a.last)) {
      throw new Error("SVG filled paths with intersecting contours are not supported in @threegpu/d3");
    }
  }
}

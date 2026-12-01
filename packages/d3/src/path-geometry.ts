import { BufferGeometry, Float32BufferAttribute, ShapeGeometry, ShapePath, Vector2 } from "three/webgpu";
import type { PathMark } from "./path-mark";

/** SVG command parser with no browser DOM dependency. */
export function parseSvgPath(data: string): ShapePath {
  const path = new ShapePath();
  let offset = 0, command = "", previous = "", x = 0, y = 0, startX = 0, startY = 0, controlX = 0, controlY = 0;
  const numberRe = /[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][+-]?\d+)?/y;
  const skip = () => {
    while (offset < data.length) {
      const code = data.charCodeAt(offset);
      if (code === 32 || code === 9 || code === 10 || code === 13 || code === 44) offset++;
      else break;
    }
  };
  const fail = (): never => { throw new Error(`Invalid SVG path data at ${offset} in @threegpu/d3`); };
  const number = () => {
    skip();
    numberRe.lastIndex = offset;
    const match = numberRe.exec(data);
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
  const needsFill = mark.fill[3] > 0 && mark.element.tagName !== "line";
  const contours: Vector2[][] = new Array(parsed.subPaths.length);
  for (let s = 0; s < parsed.subPaths.length; s++) {
    const subpath = parsed.subPaths[s];
    const raw = subpath.getPoints(128);
    const points: Vector2[] = [];
    for (let i = 0; i < raw.length; i++) {
      if (i === 0 || raw[i].distanceToSquared(raw[i - 1]) > 1e-16) points.push(raw[i]);
    }
    if (points.length === 0) points.push(subpath.currentPoint.clone());
    contours[s] = points;
  }
  const result: PathGeometry = { fill: [], stroke: [] };
  try {
    if (needsFill) {
      const flat = new ShapePath();
      flat.userData.style = { fillRule: mark.fillRule };
      for (let s = 0; s < contours.length; s++) {
        const points = contours[s];
        flat.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length; i++) flat.lineTo(points[i].x, points[i].y);
      }
      assertSimpleContours(contours);
      const shapes = flat.toShapes();
      if (shapes.length) result.fill.push(new ShapeGeometry(shapes));
    }
    if (mark.stroke[3] > 0 && mark.width > 0) {
      for (let index = 0; index < contours.length; index++) {
        if (parsed.subPaths[index].curves.length === 0) continue;
        const geometry = tessellateStroke(contours[index], parsed.subPaths[index].autoClose, mark);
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
    const allGeometries = result.fill.length && result.stroke.length
      ? [...result.fill, ...result.stroke]
      : result.fill.length ? result.fill : result.stroke;
    for (let g = 0; g < allGeometries.length; g++) {
      const array = allGeometries[g].getAttribute("position").array;
      for (let i = 0; i < array.length; i++) {
        if (!Number.isFinite(array[i])) throw new Error("SVG path geometry exceeds finite float32 in @threegpu/d3");
      }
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
  let count = input.length;
  if (closed && count > 1 && input[0].distanceToSquared(input[count - 1]) < 1e-16) count--;
  const half = mark.width / 2;
  const vertices: number[] = [];
  const pushTri = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => {
    vertices.push(ax, ay, 0, bx, by, 0, cx, cy, 0);
  };
  const pushQuad = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number) => {
    vertices.push(ax, ay, 0, bx, by, 0, cx, cy, 0, ax, ay, 0, cx, cy, 0, dx, dy, 0);
  };
  const pushCircle = (cx: number, cy: number, start = 0, angle = Math.PI * 2) => {
    const divisions = Math.max(2, Math.ceil(Math.abs(angle) / (Math.PI * 2) * 128));
    let px = cx + Math.cos(start) * half;
    let py = cy + Math.sin(start) * half;
    for (let step = 1; step <= divisions; step++) {
      const theta = start + angle * step / divisions;
      const nx = cx + Math.cos(theta) * half;
      const ny = cy + Math.sin(theta) * half;
      vertices.push(cx, cy, 0, px, py, 0, nx, ny, 0);
      px = nx; py = ny;
    }
  };
  const segments = closed ? count : count - 1;
  for (let index = 0; index < segments; index++) {
    const a = input[index], b = input[(index + 1) % count];
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = (-dy / len) * half, ny = (dx / len) * half;
    pushQuad(a.x + nx, a.y + ny, b.x + nx, b.y + ny, b.x - nx, b.y - ny, a.x - nx, a.y - ny);
  }
  const joinStart = closed ? 0 : 1;
  const joinEnd = closed ? count : count - 1;
  const miterLimitSq = (half * mark.miterLimit) ** 2;
  for (let index = joinStart; index < joinEnd; index++) {
    const prev = input[(index + count - 1) % count];
    const point = input[index];
    const next = input[(index + 1) % count];
    const inDx = point.x - prev.x, inDy = point.y - prev.y;
    const inLen = Math.hypot(inDx, inDy) || 1;
    const ix = inDx / inLen, iy = inDy / inLen;
    const outDx = next.x - point.x, outDy = next.y - point.y;
    const outLen = Math.hypot(outDx, outDy) || 1;
    const ox = outDx / outLen, oy = outDy / outLen;
    const turn = ix * oy - iy * ox;
    if (Math.abs(turn) < 1e-12) {
      if (ix * ox + iy * oy < 0 && mark.join === "round") pushCircle(point.x, point.y);
      continue;
    }
    const outer = turn > 0 ? -half : half;
    const fx = point.x + (-iy) * outer, fy = point.y + ix * outer;
    const lx = point.x + (-oy) * outer, ly = point.y + ox * outer;
    if (mark.join === "round") {
      pushCircle(point.x, point.y, Math.atan2(fy - point.y, fx - point.x), Math.atan2(turn, ix * ox + iy * oy));
    } else {
      pushTri(point.x, point.y, fx, fy, lx, ly);
      if (mark.join === "miter") {
        const length = ((lx - fx) * oy - (ly - fy) * ox) / turn;
        const mx = fx + ix * length, my = fy + iy * length;
        const mdx = mx - point.x, mdy = my - point.y;
        if (mdx * mdx + mdy * mdy <= miterLimitSq) pushTri(fx, fy, mx, my, lx, ly);
      }
    }
  }
  if (!closed && count === 1 && mark.cap !== "butt") {
    const p = input[0];
    if (mark.cap === "round") pushCircle(p.x, p.y);
    else pushQuad(p.x - half, p.y - half, p.x + half, p.y - half, p.x + half, p.y + half, p.x - half, p.y + half);
  } else if (!closed && count > 1 && mark.cap !== "butt") {
    const ends: [Vector2, Vector2][] = [[input[0], input[1]], [input[count - 1], input[count - 2]]];
    for (let e = 0; e < 2; e++) {
      const point = ends[e][0], other = ends[e][1];
      if (mark.cap === "round") pushCircle(point.x, point.y);
      else if (mark.cap === "square") {
        const dx = point.x - other.x, dy = point.y - other.y;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len, uy = dy / len;
        const nx = -uy * half, ny = ux * half;
        const ex = point.x + ux * half, ey = point.y + uy * half;
        pushQuad(point.x + nx, point.y + ny, ex + nx, ey + ny, ex - nx, ey - ny, point.x - nx, point.y - ny);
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

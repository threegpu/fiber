// Harness metadata only. Use the production text layout and inherited mark tree.
import { ShapeBatch, type GpuElement } from "@react-native-three/d3";
import { createTextGeometry } from "@react-native-three/fiber/internal/text";
import { defaultFont } from "../../../../packages/d3/src/default-font";
import { scatterplotFont } from "./d3-scatterplot-font";

export type TwinTextBounds = { text: string; x: number; y: number; width: number; height: number; anchor: string; transform: number[];
  domIndex: number; axisIndex: number | null; tickIndex: number | null };
export type TwinLayer = "all" | "text" | "geometry";

// Identify labels by tree position. Repeated tick text is not an identity.
function textIdentities(root: SVGSVGElement | GpuElement) {
  const texts = Array.from<SVGTextElement | GpuElement>(root.querySelectorAll("text"));
  const ticks = Array.from<Element | GpuElement>(root.querySelectorAll(".tick"));
  const axes = [...new Set(ticks.map((tick) => tick.parentNode))];
  return new Map(texts.map((text, domIndex) => {
    let tick: Element | GpuElement | null = text;
    while (tick && !ticks.includes(tick)) tick = tick.parentNode as Element | GpuElement | null;
    return [text, { domIndex, axisIndex: tick ? axes.indexOf(tick.parentNode) : null,
      tickIndex: tick ? ticks.filter((other) => other.parentNode === tick!.parentNode).indexOf(tick) : null }];
  }));
}

export function gpuTextBounds(root: GpuElement, fixture: string, width: number, height: number): TwinTextBounds[] {
  const batch = new ShapeBatch(root);
  batch.sync([width / 2, height / 2]);
  const font = fixture === "scatterplot" ? scatterplotFont : defaultFont();
  const result: TwinTextBounds[] = [];
  const identities = textIdentities(root);
  const visit = (pass: ShapeBatch["pass"]) => {
    for (const operation of pass.operations) {
      if (operation.kind === "opacity") visit(operation.pass);
      if (operation.kind !== "text") continue;
      const mark = operation.mark;
      if (!mark.text || mark.fill[3] === 0 || mark.opacity === 0) continue;
      const geometry = createTextGeometry(mark.text, font.data,
        mark.fontSize * font.data.common.lineHeight / font.data.info.size,
        mark.anchor === "start" ? "left" : mark.anchor === "end" ? "right" : "center", "baseline");
      const positions = geometry.getAttribute("position");
      const { a, b, c, d, e, f } = mark.transform;
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (let i = 0; i < positions.count; i++) {
        const localX = mark.x + positions.getX(i), localY = mark.y - positions.getY(i);
        const x = a * localX + c * localY + e, y = b * localX + d * localY + f;
        left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
      geometry.dispose();
      if (Number.isFinite(left)) result.push({ ...identities.get(mark.element)!, text: mark.text, x: left, y: top, width: right - left, height: bottom - top, anchor: mark.anchor, transform: [a, b, c, d, e, f] });
    }
  };
  visit(batch.pass);
  return result;
}

export function svgTextBounds(root: SVGSVGElement, host: HTMLElement): TwinTextBounds[] {
  const origin = host.getBoundingClientRect();
  const identities = textIdentities(root);
  return Array.from(root.querySelectorAll("text"), (text) => {
    const box = text.getBoundingClientRect(), matrix = text.getScreenCTM()!;
    return { ...identities.get(text)!, text: text.textContent!.trim().replace(/[\t ]+/g, " "), x: box.x - origin.x, y: box.y - origin.y, width: box.width, height: box.height,
      anchor: getComputedStyle(text).textAnchor, transform: [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e - origin.x, matrix.f - origin.y] };
  }).filter((text) => text.text && text.width > 0 && text.height > 0);
}

// Keep the original chart function untouched; isolate the proof layer afterwards.
export function isolateTwinLayer(root: Element | GpuElement, layer: TwinLayer): void {
  const tags = layer === "text" ? ["path", "line", "polyline", "rect", "circle", "ellipse"] : layer === "geometry" ? ["text"] : [];
  for (const tag of tags) for (const mark of Array.from(root.querySelectorAll(tag) as ArrayLike<Element | GpuElement>)) mark.parentNode!.removeChild(mark as never);
}

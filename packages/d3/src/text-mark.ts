import { color } from "d3-color";
import type { GpuElement } from "./gpu-document";
import { matrixOf, type AffineTransform, type Matrix4 } from "./transform";
import { readMarkDepth } from "./mark-depth";

export type TextMark = {
  element: GpuElement;
  transform: AffineTransform;
  transform3d: Matrix4;
  text: string;
  x: number;
  y: number;
  z: number;
  fontSize: number;
  anchor: "start" | "middle" | "end";
  fill: [number, number, number, number];
  opacity: number;
};

/** Resolve relative font sizes at the element declaring them, before inheritance. */
export function textFontSize(element: GpuElement | null): number {
  if (!element) return 16;
  const parent = textFontSize(element.parentNode);
  const value = element.style.getPropertyValue("font-size") || element.getAttribute("font-size");
  return value === null || value === "" ? parent : length(value, parent, "font-size");
}

export function readTextMark(element: GpuElement, transform: AffineTransform, transform3d: Matrix4 = matrixOf(transform)): TextMark {
  const style = (name: string) => element.ownerDocument.defaultView.getComputedStyle(element).getPropertyValue(name);
  const fontSize = textFontSize(element);
  if (fontSize < 0) throw new Error("SVG font-size must be nonnegative in @threegpu/d3");
  const attribute = (name: string) => length(element.getAttribute(name) || "0", fontSize, name);
  const numericOpacity = (name: string) => {
    const value = style(name);
    const number = value ? Number(value) : 1;
    if (!Number.isFinite(number)) throw new Error(`SVG ${name} must be finite in @threegpu/d3`);
    return Math.max(0, Math.min(1, number));
  };
  const anchor = style("text-anchor") || "start";
  if (!["start", "middle", "end"].includes(anchor)) throw new Error(`SVG text-anchor ${anchor} is not supported in @threegpu/d3`);
  const stroke = style("stroke");
  if (stroke && stroke !== "none") throw new Error("SVG text stroke is not supported in @threegpu/d3");
  let fill = style("fill") || "black";
  if (fill === "currentColor") fill = style("color") || "black";
  const rgba: TextMark["fill"] = [0, 0, 0, 0];
  if (fill !== "none") {
    const parsed = color(fill);
    if (!parsed) throw new Error(`fill ${fill} is not a CSS color in @threegpu/d3`);
    const rgb = parsed.rgb().clamp();
    if (rgb.opacity > 0) rgba.splice(0, 4, rgb.r / 255, rgb.g / 255, rgb.b / 255, rgb.opacity * numericOpacity("fill-opacity"));
  }
  if (/[\r\n]/.test(element.textContent)) throw new Error("SVG multiline text is not supported in @threegpu/d3");
  if (/[\p{Mark}\u0590-\u08ff]/u.test(element.textContent)) throw new Error("SVG text shaping and right-to-left scripts are not supported in @threegpu/d3");
  if (Object.values(transform).some((value) => !Number.isFinite(Math.fround(value)))) throw new Error("SVG text transform must fit finite float32 in @threegpu/d3");
  return {
    element, transform, transform3d, text: element.textContent.trim().replace(/[\t ]+/g, " "),
    x: attribute("x") + attribute("dx"), y: attribute("y") + attribute("dy"),
    z: readMarkDepth(element).z,
    fontSize, anchor: anchor as TextMark["anchor"], fill: rgba, opacity: numericOpacity("opacity"),
  };
}

function length(value: string, em: number, name: string): number {
  const match = /^\s*([+-]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][+-]?\d+)?)(em|px|%)?\s*$/.exec(value);
  if (!match || (match[2] === "%" && name !== "font-size")) throw new Error(`SVG ${name} must be one number, px, or em length in @threegpu/d3`);
  const result = Number(match[1]) * (match[2] === "em" ? em : match[2] === "%" ? em / 100 : 1);
  if (!Number.isFinite(Math.fround(result))) throw new Error(`SVG ${name} must fit finite float32 in @threegpu/d3`);
  return result;
}

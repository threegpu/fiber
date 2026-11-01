import { color } from "d3-color";
import type { GpuElement } from "./gpu-document";
import { matrixOf, type AffineTransform, type Matrix4 } from "./transform";
import { readMarkDepth } from "./mark-depth";

export type PathMark = {
  element: GpuElement;
  transform: AffineTransform;
  transform3d: Matrix4;
  data: string;
  z1: number;
  z2: number;
  fill: [number, number, number, number];
  stroke: [number, number, number, number];
  opacity: number;
  width: number;
  cap: "butt" | "round" | "square";
  join: "miter" | "round" | "bevel";
  miterLimit: number;
  fillRule: "nonzero" | "evenodd";
};

export function readPathMark(element: GpuElement, transform: AffineTransform, transform3d: Matrix4 = matrixOf(transform)): PathMark {
  const style = (name: string) => element.ownerDocument.defaultView.getComputedStyle(element).getPropertyValue(name);
  const numeric = (name: string, fallback: number) => {
    const value = style(name);
    const number = value === "" ? fallback : Number(value);
    if (!Number.isFinite(Math.fround(number))) throw new Error(`SVG ${name} must be finite in @threegpu/d3`);
    return number;
  };
  const opacity = (name: string) => Math.max(0, Math.min(1, numeric(name, 1)));
  const paint = (name: "fill" | "stroke", fallback: string): PathMark["fill"] => {
    let value = style(name) || fallback;
    if (value === "currentColor") value = style("color") || "black";
    if (value === "none") return [0, 0, 0, 0];
    const parsed = color(value);
    if (!parsed) throw new Error(`${name} ${value} is not a CSS color in @threegpu/d3`);
    const rgb = parsed.rgb().clamp();
    return rgb.opacity === 0 ? [0, 0, 0, 0] : [rgb.r / 255, rgb.g / 255, rgb.b / 255, rgb.opacity * opacity(`${name}-opacity`)];
  };
  const choice = <T extends string>(name: string, fallback: T, choices: readonly T[]): T => {
    const value = style(name) || fallback;
    if (!choices.includes(value as T)) throw new Error(`SVG ${name} ${value} is not supported in @threegpu/d3`);
    return value as T;
  };
  const attribute = (name: string) => {
    const value = element.getAttribute(name);
    const number = value === null ? 0 : Number(value);
    if (!Number.isFinite(Math.fround(number))) throw new Error(`SVG ${name} must be finite in @threegpu/d3`);
    return number;
  };
  let data = element.getAttribute("d") || "";
  if (element.tagName === "line") data = `M${attribute("x1")},${attribute("y1")}L${attribute("x2")},${attribute("y2")}`;
  if (element.tagName === "polyline") {
    const raw = element.getAttribute("points") || "";
    const values = raw.match(/[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][+-]?\d+)?/g) || [];
    if (raw.replace(/[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][+-]?\d+)?/g, "").replace(/[\s,]/g, "") || values.length % 2) {
      throw new Error("SVG polyline points must be finite coordinate pairs in @threegpu/d3");
    }
    if (values.some((value) => !Number.isFinite(Math.fround(Number(value))))) throw new Error("SVG polyline points must be finite in @threegpu/d3");
    data = values.length ? `M${values.slice(0, 2).join(",")}${values.length > 2 ? `L${values.slice(2).join(",")}` : ""}` : "";
  }
  const miterLimit = numeric("stroke-miterlimit", 4);
  if (miterLimit < 1) throw new Error("SVG stroke-miterlimit must be at least 1 in @threegpu/d3");
  for (const name of ["stroke-dasharray", "stroke-dashoffset", "vector-effect"]) {
    const value = element.style.getPropertyValue(name) || element.getAttribute(name);
    if (value && value !== "none" && value !== "0") throw new Error(`SVG ${name} is not supported in @threegpu/d3`);
  }
  if (Object.values(transform).some((value) => !Number.isFinite(Math.fround(value)))) throw new Error("SVG path transform must fit finite float32 in @threegpu/d3");
  const { z1, z2 } = readMarkDepth(element);
  return {
    element, transform, transform3d, data, z1, z2, fill: paint("fill", "black"), stroke: paint("stroke", "none"),
    opacity: opacity("opacity"), width: Math.max(0, numeric("stroke-width", 1)), miterLimit,
    cap: choice("stroke-linecap", "butt", ["butt", "round", "square"]),
    join: choice("stroke-linejoin", "miter", ["miter", "round", "bevel"]),
    fillRule: choice("fill-rule", "nonzero", ["nonzero", "evenodd"]),
  };
}

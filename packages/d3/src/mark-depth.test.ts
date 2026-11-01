import { select } from "d3-selection";
import { describe, expect, it } from "vitest";
import { GpuDocument, type GpuElement } from "./gpu-document";
import { readMarkDepth, type MarkDepth } from "./mark-depth";
import { readPathMark } from "./path-mark";
import { ShapeBatch } from "./shape-batch";
import { readTextMark } from "./text-mark";
import { IDENTITY_TRANSFORM } from "./transform";

const ZERO: MarkDepth = { z: 0, depth: 0, z1: 0, z2: 0 };
const tags = ["rect", "circle", "ellipse", "text", "line", "path", "polyline", "g", "svg"];
const selection = (element: GpuElement) => select(element as unknown as Element);

function append(root: GpuElement, tag: string): GpuElement {
  return selection(root).append(tag).node()! as unknown as GpuElement;
}

function bytes(batch: ShapeBatch) {
  return Object.fromEntries(Object.entries(batch.buffer.channels).map(([name, values]) =>
    [name, Array.from(new Uint8Array(values.buffer, values.byteOffset, values.byteLength))]));
}

describe("mark depth attributes", () => {
  it("round-trips D3 attributes, direct reads, and removals on a real GPU document", () => {
    const root = new GpuDocument().documentElement;
    const rect = select(root as unknown as SVGSVGElement).append("rect").attr("z", 10).attr("depth", 4);
    const element = rect.node()! as unknown as GpuElement;
    expect(rect.attr("z")).toBe("10");
    expect(element.getAttribute("depth")).toBe("4");
    expect(readMarkDepth(element)).toEqual({ ...ZERO, z: 10, depth: 4 });
    rect.attr("z", null);
    element.removeAttribute("depth");
    expect(rect.attr("z")).toBeNull();
    expect(element.getAttribute("depth")).toBeNull();
    expect(readMarkDepth(element)).toEqual(ZERO);
  });

  it.each(tags)("defaults all fields to zero on %s", (tag) => {
    expect(readMarkDepth(new GpuDocument().createElement(tag))).toEqual(ZERO);
  });

  it.each([
    ["rect", { ...ZERO, z: 10, depth: 4 }],
    ["circle", { ...ZERO, z: 10 }],
    ["ellipse", { ...ZERO, z: 10 }],
    ["text", { ...ZERO, z: 10 }],
    ["line", { ...ZERO, z1: -2, z2: 7 }],
    ...["path", "polyline", "g", "svg"].map((tag) => [tag, ZERO] as const),
  ] as const)("reads only the fields supported by %s", (tag, expected) => {
    const element = new GpuDocument().createElement(tag);
    selection(element).attr("z", 10).attr("depth", 4).attr("z1", -2).attr("z2", 7);
    expect(readMarkDepth(element)).toEqual(expected);
  });

  it.each(["abc", "", "NaN", "Infinity", "-Infinity", "1e309", "12em", "12pxjunk"])("ignores invalid lengths %j", (value) => {
    const document = new GpuDocument();
    const rect = document.createElement("rect");
    const line = document.createElement("line");
    selection(rect).attr("z", value).attr("depth", value);
    selection(line).attr("z1", value).attr("z2", value);
    expect(readMarkDepth(rect)).toEqual(ZERO);
    expect(readMarkDepth(line)).toEqual(ZERO);
  });

  it.each(["12px", " 12px ", "12", "+12", "1.2e1px", ".12e2px"])("reads numeric lengths %j", (value) => {
    const document = new GpuDocument();
    const rect = document.createElement("rect");
    const line = document.createElement("line");
    selection(rect).attr("z", value).attr("depth", value);
    selection(line).attr("z1", value).attr("z2", value);
    expect(readMarkDepth(rect)).toEqual({ ...ZERO, z: 12, depth: 12 });
    expect(readMarkDepth(line)).toEqual({ ...ZERO, z1: 12, z2: 12 });
  });

  it("accepts negative positions and ignores negative depth", () => {
    const document = new GpuDocument();
    const rect = document.createElement("rect");
    const line = document.createElement("line");
    selection(rect).attr("z", -3).attr("depth", -3);
    selection(line).attr("z1", "-3px").attr("z2", -4);
    expect(readMarkDepth(rect)).toEqual({ ...ZERO, z: -3 });
    expect(readMarkDepth(line)).toEqual({ ...ZERO, z1: -3, z2: -4 });
  });

  it("does not inherit depth attributes from a parent", () => {
    const root = new GpuDocument().documentElement;
    selection(root).attr("z", 12).attr("depth", 4);
    expect(readMarkDepth(append(root, "rect"))).toEqual(ZERO);
  });
});

describe("retained mark depth", () => {
  it.each(["rect", "circle", "ellipse"])("updates %s depth without changing instance uploads or bytes", (tag) => {
    const fixture = () => {
      const root = new GpuDocument().documentElement;
      const element = append(append(root, "g"), tag);
      selection(element).attr("width", 10).attr("height", 20).attr("r", 3).attr("rx", 4).attr("ry", 2).attr("fill", "red");
      return { root, element, batch: new ShapeBatch(root) };
    };
    const actual = fixture(), control = fixture();
    selection(actual.element).attr("z", 10).attr("depth", 4);
    const initial = actual.batch.sync();
    expect(initial).toEqual(control.batch.sync());
    expect(initial.uploads).toBe(1);
    expect(actual.batch.count).toBe(1);
    expect(actual.batch.buffer.stride).toBe(29);
    expect(bytes(actual.batch)).toEqual(bytes(control.batch));
    const initialBytes = bytes(actual.batch);
    const expected = { ...ZERO, z: 10, depth: tag === "rect" ? 4 : 0 };
    expect(actual.batch.depthFor(actual.element)).toEqual(expected);
    for (const [name, value] of [["z", 5], ["depth", 8], ["z", null], ["depth", null]] as const) {
      const revision = actual.root.subtreeRevision;
      expect(actual.element.dirty).toBe(false);
      selection(actual.element).attr(name, value);
      expect(actual.element.dirty).toBe(true);
      expect(actual.root.subtreeRevision).toBeGreaterThan(revision);
      expect(actual.batch.depthFor(actual.element)).toEqual(expected);
      // Another retained consumer can clear this flag before this batch syncs.
      actual.element.clearDirty();
      const synced = actual.batch.sync();
      expect(synced).toEqual(control.batch.sync());
      expect(synced).toEqual({ ranges: [], uploads: 0, capacityChanged: false });
      expected[name] = name === "depth" && tag !== "rect" ? 0 : value ?? 0;
      expect(actual.batch.depthFor(actual.element)).toEqual(expected);
      expect(bytes(actual.batch)).toEqual(initialBytes);
      expect(bytes(actual.batch)).toEqual(bytes(control.batch));
    }
    actual.root.querySelector("g")!.removeChild(actual.element);
    actual.batch.sync();
    expect(actual.batch.depthFor(actual.element)).toBeUndefined();
  });

  it("carries text z and line endpoints through the mark readers and later syncs", () => {
    const root = new GpuDocument().documentElement;
    const text = append(root, "text"), line = append(root, "line");
    selection(text).text("Label").attr("z", "12px");
    selection(line).attr("x1", 1).attr("y1", 2).attr("x2", 3).attr("y2", 4).attr("z1", -5).attr("z2", "6px");
    expect(readTextMark(text, IDENTITY_TRANSFORM)).toMatchObject({ text: "Label", z: 12 });
    expect(readPathMark(line, IDENTITY_TRANSFORM)).toMatchObject({ data: "M1,2L3,4", z1: -5, z2: 6 });
    const batch = new ShapeBatch(root);
    batch.sync();
    expect(batch.pass.operations).toMatchObject([
      { kind: "text", mark: { z: 12 } }, { kind: "path", mark: { z1: -5, z2: 6 } },
    ]);
    selection(text).attr("z", -8);
    selection(line).attr("z1", 9).attr("z2", null);
    expect(batch.sync().uploads).toBe(0);
    expect(batch.pass.operations).toMatchObject([
      { kind: "text", mark: { z: -8 } }, { kind: "path", mark: { z1: 9, z2: 0 } },
    ]);
  });

  it("defaults text and line depths and ignores endpoints on ordinary paths", () => {
    const document = new GpuDocument();
    expect(readTextMark(document.createElement("text"), IDENTITY_TRANSFORM)).toMatchObject({ z: 0 });
    expect(readPathMark(document.createElement("line"), IDENTITY_TRANSFORM)).toMatchObject({ z1: 0, z2: 0 });
    const path = document.createElement("path");
    selection(path).attr("z1", 5).attr("z2", 6);
    expect(readPathMark(path, IDENTITY_TRANSFORM)).toMatchObject({ z1: 0, z2: 0 });
  });
});

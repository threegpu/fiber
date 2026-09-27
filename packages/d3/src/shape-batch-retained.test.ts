import { select } from "d3-selection";
import { describe, expect, it, vi } from "vitest";
import { GpuDocument, GpuElement } from "./gpu-document";
import { ShapeBatch } from "./shape-batch";

function append(parent: GpuElement, tag = "circle", attributes: Record<string, string | number> = {}): GpuElement {
  const node = parent.ownerDocument.createElementNS(parent.namespaceURI, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  parent.appendChild(node);
  return node;
}

function fixture() {
  const root = new GpuDocument().documentElement;
  append(root, "circle", { cx: 1, r: 2 });
  const group = append(root, "g", { fill: "red" });
  const first = append(group, "circle", { cx: 10, r: 2 });
  const second = append(group, "rect", { x: 20, width: 4, height: 4, fill: "blue" });
  const last = append(root, "ellipse", { cx: 30, rx: 3, ry: 2 });
  const batch = new ShapeBatch(root);
  batch.sync();
  return { root, group, first, second, last, batch };
}

describe("ShapeBatch retained updates", () => {
  it("does no traversal or mark parsing for 20 unchanged frames of 10,000 marks across all three batches", () => {
    const document = new GpuDocument();
    const root = document.documentElement;
    for (let index = 0; index < 10_000; index++) append(root, "circle", { cx: index, r: 2 });
    const batches = (["circle", "ellipse", "rect"] as const).map((type) => new ShapeBatch(root, type));
    for (const batch of batches) batch.sync();
    const attributes = vi.spyOn(GpuElement.prototype, "getAttribute");
    const styles = vi.spyOn(document.defaultView, "getComputedStyle");
    const children = root.children;
    Object.defineProperty(root, "children", { configurable: true, get: () => { throw new Error("unchanged frame traversed root children"); } });
    let elapsed: number;
    try {
      const started = performance.now();
      for (let frame = 0; frame < 20; frame++) for (const batch of batches) {
        const result = batch.sync();
        expect(result.ranges).toEqual([]);
        expect(result.uploads).toBe(0);
        expect(result.capacityChanged).toBe(false);
      }
      elapsed = performance.now() - started;
      expect(attributes).not.toHaveBeenCalled();
      expect(styles).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(root, "children", { configurable: true, value: children });
      attributes.mockRestore();
      styles.mockRestore();
    }
    console.info(`R4: 10,000 marks, 3 batches, 20 unchanged frames: ${elapsed!.toFixed(2)}ms; 0 traversals, 0 attribute/style reads, 0 uploads`);
  });

  it("parses only a changed mark and handles attribute/style writes and removals through d3", () => {
    const { first, second, batch } = fixture();
    const untouched = vi.spyOn(second, "getAttribute");
    const styles = vi.spyOn(first.ownerDocument.defaultView, "getComputedStyle");
    const selection = select(first as unknown as Element);
    selection.attr("cx", 12);
    // Retained correctness does not depend on mutable flags that another batch can clear.
    first.clearDirty();
    expect(batch.sync()).toMatchObject({ uploads: 1, ranges: [{ start: 1, count: 1 }] });
    expect(styles).toHaveBeenCalledTimes(5);
    expect(untouched).not.toHaveBeenCalled();
    selection.style("fill", "green");
    expect(batch.sync()).toMatchObject({ uploads: 1, ranges: [{ start: 1, count: 1 }] });
    selection.style("fill", null);
    expect(batch.sync()).toMatchObject({ uploads: 1, ranges: [{ start: 1, count: 1 }] });
    selection.attr("cx", null);
    expect(batch.sync()).toMatchObject({ uploads: 1, ranges: [{ start: 1, count: 1 }] });
    expect(batch.buffer.channels.e[1]).toBe(0);
    styles.mockRestore();
    untouched.mockRestore();
  });

  it("invalidates inherited ancestor attributes and inline styles while preserving local overrides", () => {
    const { root, group, first, second, batch } = fixture();
    group.setAttribute("fill", "green");
    expect(batch.sync()).toMatchObject({ uploads: 1, ranges: [{ start: 1, count: 1 }] });
    expect(batch.buffer.channels.fillB[2]).toBe(1); // local blue still wins
    group.style.setProperty("fill", "white");
    expect(batch.sync()).toMatchObject({ uploads: 1, ranges: [{ start: 1, count: 1 }] });
    group.style.removeProperty("fill");
    expect(batch.sync()).toMatchObject({ uploads: 1, ranges: [{ start: 1, count: 1 }] });
    group.removeAttribute("fill");
    root.setAttribute("fill", "red");
    expect(batch.sync()).toMatchObject({ uploads: 3, ranges: [{ start: 0, count: 2 }, { start: 3, count: 1 }] });
    group.style.setProperty("fill-opacity", "0.5");
    expect(batch.sync()).toMatchObject({ uploads: 2, ranges: [{ start: 1, count: 2 }] });
    expect(batch.buffer.channels.fillA[1]).toBe(0.5);
    expect(batch.buffer.channels.fillA[2]).toBe(0.5);
    // All mutation paths remain visible to independently retained consumers.
    const another = new ShapeBatch(root);
    another.sync();
    first.setAttribute("r", 5);
    another.sync();
    second.setAttribute("width", 6);
    expect(batch.sync()).toMatchObject({ uploads: 2, ranges: [{ start: 1, count: 2 }] });
  });

  it("updates only a transformed ancestor subtree and propagates root transforms", () => {
    const { root, group, batch } = fixture();
    group.setAttribute("transform", "translate(4 5)");
    expect(batch.sync()).toMatchObject({ uploads: 2, ranges: [{ start: 1, count: 2 }] });
    expect(Array.from(batch.buffer.channels.e.slice(0, 4))).toEqual([1, 14, 26, 30]);
    group.removeAttribute("transform");
    expect(batch.sync()).toMatchObject({ uploads: 2, ranges: [{ start: 1, count: 2 }] });
    root.setAttribute("transform", "translate(3 2)");
    expect(batch.sync()).toMatchObject({ uploads: 4, ranges: [{ start: 0, count: 4 }] });
  });

  it("retains unchanged slots across insertion, removal, reordering, and reparenting", () => {
    const { root, group, first, last, batch } = fixture();
    const added = append(root, "rect", { x: 40, width: 2, height: 2 });
    expect(batch.sync()).toMatchObject({ uploads: 1, ranges: [{ start: 4, count: 1 }], capacityChanged: true });
    root.removeChild(added);
    expect(batch.sync()).toMatchObject({ uploads: 0, ranges: [] });
    group.appendChild(first);
    expect(batch.sync()).toMatchObject({ uploads: 2, ranges: [{ start: 1, count: 2 }] });
    // A moved node has unchanged local attributes, but its inherited paint changes.
    group.appendChild(last);
    expect(batch.sync()).toMatchObject({ uploads: 1, ranges: [{ start: 3, count: 1 }] });
    expect(batch.buffer.channels.fillR[3]).toBe(1);
    expect(batch.buffer.channels.fillG[3]).toBe(0);
    group.setAttribute("transform", "translate(10)");
    batch.sync();
    root.appendChild(group); // same parent and order still keeps inherited values correct
    expect(batch.sync().uploads).toBe(0);
    root.appendChild(last);
    expect(batch.sync()).toMatchObject({ uploads: 1, ranges: [{ start: 3, count: 1 }] });
    expect(batch.buffer.channels.e[3]).toBe(30);
    expect(batch.buffer.channels.fillR[3]).toBe(0);
  });

  it("recomputes a retained subtree when it moves between styled and transformed ancestors", () => {
    const root = new GpuDocument().documentElement;
    const left = append(root, "g", { fill: "red", transform: "translate(5)", opacity: 0.5 });
    const right = append(root, "g", { fill: "blue", transform: "translate(20)", opacity: 0.25 });
    const nested = append(left, "g");
    append(nested, "circle", { cx: 2, r: 3 });
    const batch = new ShapeBatch(root);
    batch.sync();
    expect(batch.buffer.channels.e[0]).toBe(7);
    right.appendChild(nested);
    expect(batch.sync()).toMatchObject({ uploads: 1, ranges: [{ start: 0, count: 1 }] });
    expect(batch.buffer.channels.e[0]).toBe(22);
    expect(batch.buffer.channels.fillR[0]).toBe(0);
    expect(batch.buffer.channels.fillB[0]).toBe(1);
    expect(batch.sync().uploads).toBe(0);
  });

  it("updates opacity pass values and topology without changing instance values", () => {
    const { group, batch } = fixture();
    const revision = batch.passRevision;
    group.setAttribute("opacity", 0.5);
    expect(batch.sync()).toMatchObject({ uploads: 0, ranges: [] });
    expect(batch.passRevision).toBe(revision + 1);
    const operation = batch.pass.operations[1];
    expect(operation.kind).toBe("opacity");
    group.style.setProperty("opacity", "0.25");
    expect(batch.sync().uploads).toBe(0);
    expect(batch.passRevision).toBe(revision + 1);
    if (batch.pass.operations[1].kind === "opacity") expect(batch.pass.operations[1].pass.opacity).toBe(0.25);
    group.style.removeProperty("opacity");
    group.removeAttribute("opacity");
    expect(batch.sync().uploads).toBe(0);
    expect(batch.passRevision).toBe(revision + 2);
  });

  it("validates changed unsupported inputs and retries failed parses after repair", () => {
    const { root, group, first, batch } = fixture();
    first.style.setProperty("filter", "url(#blur)");
    expect(() => batch.sync()).toThrow("SVG filter is not supported");
    first.style.removeProperty("filter");
    expect(batch.sync().uploads).toBe(0);
    group.setAttribute("mask", "url(#mask)");
    expect(() => batch.sync()).toThrow("SVG mask is not supported");
    group.removeAttribute("mask");
    const unsupported = append(group, "tspan");
    expect(() => batch.sync()).toThrow("SVG tspan is not supported");
    group.removeChild(unsupported);
    root.setAttribute("fill-opacity", "broken");
    expect(() => batch.sync()).toThrow("fill-opacity must be a finite number");
    root.removeAttribute("fill-opacity");
    expect(batch.sync().uploads).toBe(0);
  });
});

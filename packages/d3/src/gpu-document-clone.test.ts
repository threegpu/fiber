import { select } from "d3-selection";
import { describe, expect, it } from "vitest";
import { GpuDocument, type GpuElement } from "./gpu-document";
import { ShapeBatch } from "./shape-batch";
// @ts-expect-error Test-only JavaScript preserves the published source function.
import { drawCloneLine } from "../test/clone-line-adapted.js";

function append(parent: GpuElement, tag: string) {
  return parent.appendChild(parent.ownerDocument.createElementNS(parent.namespaceURI, tag));
}

describe("GpuElement.cloneNode", () => {
  it("makes a detached shallow copy of attributes and inline styles, without text or children", () => {
    const root = new GpuDocument().documentElement;
    const source = append(root, "g");
    source.setAttribute("id", "source");
    source.setAttributeNS("custom", "value", "namespaced");
    source.style.setProperty("fill", "red");
    append(source, "text").textContent = "label";
    source.clearDirty(); source.clearChildrenDirty();
    const revision = root.subtreeRevision;
    const clone = source.cloneNode();

    expect(clone).not.toBe(source);
    expect(clone.ownerDocument).toBe(source.ownerDocument);
    expect(clone.namespaceURI).toBe(source.namespaceURI);
    expect(clone.tagName).toBe("g");
    expect(clone.parentNode).toBeNull();
    expect(clone.children).toEqual([]);
    expect(clone.textContent).toBe("");
    expect(clone.getAttribute("id")).toBe("source");
    expect(clone.getAttributeNS("custom", "value")).toBe("namespaced");
    expect(clone.style.getPropertyValue("fill")).toBe("red");
    expect(clone.dirty).toBe(true); expect(clone.childrenDirty).toBe(true);
    expect(root.subtreeRevision).toBe(revision);
    clone.setAttribute("id", "clone");
    clone.style.setProperty("fill", "blue");
    clone.removeAttributeNS("custom", "value");
    expect(source.getAttribute("id")).toBe("source");
    expect(source.style.getPropertyValue("fill")).toBe("red");
    expect(source.getAttributeNS("custom", "value")).toBe("namespaced");
    expect(root.subtreeRevision).toBe(revision);
  });

  it("deeply copies nested supported elements and retained text with independent mutable storage", () => {
    const root = new GpuDocument().documentElement;
    const group = append(root, "g"), nested = append(group, "g");
    const text = append(nested, "text"); text.textContent = "Axis";
    const circle = append(nested, "circle"); circle.setAttribute("r", 2);
    const clone = group.cloneNode(true);
    expect(clone.textContent).toBe("Axis");
    expect(clone.children[0]).not.toBe(nested);
    expect(clone.children[0].parentNode).toBe(clone);
    expect(clone.querySelector("text")!.parentNode).toBe(clone.children[0]);
    expect(clone.querySelector("text")!.cloneNode().textContent).toBe("");
    expect(clone.querySelector("text")!.cloneNode(true).textContent).toBe("Axis");
    clone.querySelector("text")!.textContent = "Copy";
    clone.querySelector("circle")!.setAttribute("r", 4);
    clone.children[0].removeChild(clone.querySelector("circle")!);
    expect(text.textContent).toBe("Axis");
    expect(circle.getAttribute("r")).toBe("2");
    expect(nested.children).toEqual([text, circle]);
    text.textContent = "Original";
    expect(clone.textContent).toBe("Copy");
  });

  it("omits application data, listeners, and renderer resources; stock selection.clone propagates only the selected datum", () => {
    const root = new GpuDocument().documentElement;
    const source = append(root, "g"), child = append(source, "circle");
    const datum = { value: 42 };
    Object.assign(source, { __data__: datum, __on: [{ listener: () => {} }], gpuResource: {} });
    Object.assign(child, { __data__: "child", __on: [{}], gpuResource: {} });
    const direct = source.cloneNode(true);
    for (const node of [direct, direct.children[0]]) {
      expect(node).not.toHaveProperty("__data__");
      expect(node).not.toHaveProperty("__on");
      expect(node).not.toHaveProperty("gpuResource");
    }
    const selected = select(source as unknown as Element).clone(true).node() as unknown as GpuElement;
    expect((selected as GpuElement & { __data__: unknown }).__data__).toBe(datum);
    expect(selected).not.toHaveProperty("__on");
    expect(selected.children[0]).not.toHaveProperty("__data__");
  });

  it("inserts d3 clones directly after the source and invalidates independent retained marks", () => {
    const root = new GpuDocument().documentElement;
    const source = append(root, "circle"), last = append(root, "rect");
    source.setAttribute("cx", 10); source.setAttribute("r", 2);
    last.setAttribute("width", 3); last.setAttribute("height", 3);
    const batch = new ShapeBatch(root); batch.sync();
    const revision = root.subtreeRevision;
    const copy = select(source as unknown as Element).clone().node() as unknown as GpuElement;
    expect(root.children).toEqual([source, copy, last]);
    expect(copy.parentNode).toBe(root);
    expect(source.nextSibling).toBe(copy); expect(last.nextSibling).toBeNull();
    expect(root.subtreeRevision).toBeGreaterThan(revision);
    batch.sync(); expect(batch.count).toBe(3);
    copy.setAttribute("cx", 20);
    expect(batch.sync()).toMatchObject({ uploads: 1, ranges: [{ start: 1, count: 1 }] });
    expect(Array.from(batch.buffer.channels.e.slice(0, 3))).toEqual([10, 20, 1.5]);
    const tail = select(last as unknown as Element).clone().node() as unknown as GpuElement;
    expect(root.children).toEqual([source, copy, last, tail]);
  });

  it("runs the published Observable line chart with only root selection adaptation", () => {
    const root = new GpuDocument().documentElement;
    expect(drawCloneLine(root)).toBeUndefined();
    const ticks = root.children[1].querySelectorAll(".tick");
    expect(ticks).toHaveLength(11);
    for (const tick of ticks) {
      const lines = tick.querySelectorAll("line");
      expect(lines).toHaveLength(2);
      expect(lines[0].getAttribute("x2")).toBe("-6");
      expect(lines[1].getAttribute("x2")).toBe("858");
      expect(lines[1].getAttribute("stroke-opacity")).toBe("0.1");
      expect(lines[0].nextSibling).toBe(lines[1]);
    }
    const batch = new ShapeBatch(root);
    expect(() => batch.sync()).not.toThrow();
    expect(batch.pass.operations.filter((operation) => operation.kind === "path" && operation.mark.element.getAttribute("stroke-opacity") === "0.1")).toHaveLength(11);
  });
});

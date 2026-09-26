import { select } from "d3-selection";
import { describe, expect, it } from "vitest";
import { GpuDocument } from "./gpu-document";

// Mutation audit: making getComputedStyle stop at the element makes inherited fill resolve to an empty value and this test fail.

describe("GpuDocument styles", () => {
  it("round-trips stock d3 style writes and removal", () => {
    const document = new GpuDocument();
    const circle = document.createElementNS(document.documentElement.namespaceURI, "circle");
    const selection = select(circle as unknown as Element);

    selection.style("fill", "#2563eb");
    expect(circle.style.getPropertyValue("fill")).toBe("#2563eb");
    expect(selection.style("fill")).toBe("#2563eb");
    selection.style("fill", null);
    expect(circle.style.getPropertyValue("fill")).toBe("");
    expect(selection.style("fill")).toBe("");
  });

  it("prefers inline style, then attributes, then inherited parent values", () => {
    const document = new GpuDocument();
    const root = document.documentElement;
    const group = document.createElementNS(root.namespaceURI, "g");
    const circle = document.createElementNS(root.namespaceURI, "circle");
    root.appendChild(group);
    group.appendChild(circle);
    group.setAttribute("fill", "#16a34a");
    circle.setAttribute("fill", "#ef4444");
    circle.style.setProperty("fill", "#2563eb");

    const computed = document.defaultView.getComputedStyle(circle).getPropertyValue("fill");
    expect(computed).toBe("#2563eb");
    circle.style.removeProperty("fill");
    expect(document.defaultView.getComputedStyle(circle).getPropertyValue("fill")).toBe("#ef4444");
    circle.removeAttribute("fill");
    expect(document.defaultView.getComputedStyle(circle).getPropertyValue("fill")).toBe("#16a34a");
  });
});

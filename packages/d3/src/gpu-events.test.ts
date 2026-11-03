import { select } from "d3-selection";
import { describe, expect, it, vi } from "vitest";
import { GpuDocument } from "./gpu-document";

function fixture() {
  const root = new GpuDocument().documentElement;
  const child = root.ownerDocument.createElement("g"); root.appendChild(child);
  return { root, child };
}
const event = () => new Event("pointerdown", { bubbles: true, cancelable: true });
describe("GPU element event targets", () => {
  it("supports d3 namespaces, listener context and namespace-only removal", () => {
    const { root } = fixture(), selection = select(root as unknown as Element).datum(42), calls: unknown[] = [];
    selection.on("pointerdown.a", function(e, datum) { calls.push(["a", this, e.currentTarget, datum]); });
    selection.on("pointerdown.b", () => calls.push("b")); root.dispatchEvent(event());
    expect(calls).toEqual([["a", root, root, 42], "b"]);
    calls.length = 0; selection.on(".a", null); root.dispatchEvent(event()); expect(calls).toEqual(["b"]);
    selection.on("pointerdown.b", null); root.dispatchEvent(event()); expect(calls).toEqual(["b"]);
  });
  it("uses capture in listener identity and ignores duplicate registrations", () => {
    const { root } = fixture(), listener = vi.fn();
    root.addEventListener("pointerdown", listener, false); root.addEventListener("pointerdown", listener, { capture: false, once: true });
    root.addEventListener("pointerdown", listener, true); root.dispatchEvent(event()); expect(listener).toHaveBeenCalledTimes(2);
    root.removeEventListener("pointerdown", listener, { capture: true }); root.dispatchEvent(event()); expect(listener).toHaveBeenCalledTimes(3);
    root.removeEventListener("pointerdown", listener, true); root.dispatchEvent(event()); expect(listener).toHaveBeenCalledTimes(4);
    root.removeEventListener("pointerdown", listener); root.dispatchEvent(event()); expect(listener).toHaveBeenCalledTimes(4);
  });
  it("honours once before a reentrant dispatch and supports listener objects", () => {
    const { root } = fixture(), once = vi.fn(() => root.dispatchEvent(event()));
    root.addEventListener("pointerdown", once, { once: true }); root.dispatchEvent(event()); expect(once).toHaveBeenCalledOnce();
    const object = { handleEvent: vi.fn(function(this: unknown, e: Event) { expect(this).toBe(object); expect(e.currentTarget).toBe(root); }) };
    root.addEventListener("pointerdown", object); root.dispatchEvent(event()); expect(object.handleEvent).toHaveBeenCalledOnce();
    root.removeEventListener("pointerdown", object); root.dispatchEvent(event()); expect(object.handleEvent).toHaveBeenCalledOnce();
  });
  it("bubbles from the child to the root and never sends a root event downwards", () => {
    const { root, child } = fixture(), calls: unknown[] = [];
    child.addEventListener("pointerdown", (e) => calls.push(["child", e.target, e.currentTarget]));
    root.addEventListener("pointerdown", (e) => calls.push(["root", e.target, e.currentTarget]));
    const e = event(); child.dispatchEvent(e); expect(calls).toEqual([["child", child, child], ["root", child, root]]);
    expect(e.currentTarget).toBeNull(); expect(e.target).toBe(child);
    calls.length = 0; root.dispatchEvent(event()); expect(calls).toEqual([["root", root, root]]);
  });
  it("preserves an existing target and follows that target's ancestor path", () => {
    const { root, child } = fixture(), calls: string[] = [];
    child.addEventListener("pointerdown", () => calls.push("child")); root.addEventListener("pointerdown", () => calls.push("root"));
    const e = event(); Object.defineProperty(e, "target", { configurable: true, value: child });
    root.dispatchEvent(e); expect(e.target).toBe(child); expect(calls).toEqual(["child", "root"]);
  });
  it("stops propagation after other listeners on the same element", () => {
    const { root, child } = fixture(), calls: string[] = [];
    child.addEventListener("pointerdown", (e) => { calls.push("first"); e.stopPropagation(); });
    child.addEventListener("pointerdown", () => calls.push("second")); root.addEventListener("pointerdown", () => calls.push("root"));
    const e = event(), original = e.stopPropagation; child.dispatchEvent(e); expect(calls).toEqual(["first", "second"]);
    expect(e.stopPropagation).toBe(original); calls.length = 0; child.dispatchEvent(event()); expect(calls).toEqual(["first", "second"]);
  });
  it("stops immediate propagation on the current element and its ancestors", () => {
    const { root, child } = fixture(), later = vi.fn();
    child.addEventListener("pointerdown", (e) => e.stopImmediatePropagation()); child.addEventListener("pointerdown", later); root.addEventListener("pointerdown", later);
    child.dispatchEvent(event()); expect(later).not.toHaveBeenCalled();
  });
  it("skips listeners removed during dispatch and defers newly added listeners", () => {
    const { root } = fixture(), calls: string[] = [], removed = () => calls.push("removed"), late = () => calls.push("late");
    root.addEventListener("pointerdown", () => { calls.push("first"); root.removeEventListener("pointerdown", removed); root.addEventListener("pointerdown", late); });
    root.addEventListener("pointerdown", removed); root.dispatchEvent(event()); expect(calls).toEqual(["first"]);
    calls.length = 0; root.dispatchEvent(event()); expect(calls).toEqual(["first", "late"]);
  });
  it("returns the cancellation result", () => {
    const { root } = fixture(); expect(root.dispatchEvent(event())).toBe(true);
    root.addEventListener("pointerdown", (e) => e.preventDefault()); const e = event(); expect(root.dispatchEvent(e)).toBe(false); expect(e.defaultPrevented).toBe(true);
  });
  it("does not clone listeners or dirty rendering state", () => {
    const { root, child } = fixture(), listener = vi.fn(), revision = root.subtreeRevision;
    child.addEventListener("pointerdown", listener); root.addEventListener("pointerdown", listener);
    const clone = root.cloneNode(true); clone.children[0].dispatchEvent(event()); expect(listener).not.toHaveBeenCalled();
    child.dispatchEvent(event()); expect(listener).toHaveBeenCalledTimes(2); expect(root.subtreeRevision).toBe(revision);
  });
  it("allocates listener storage only for elements with listeners", () => {
    const { root } = fixture(), listener = () => {};
    expect(Reflect.get(root, "eventListeners")).toBeUndefined(); root.addEventListener("pointerdown", listener);
    expect(Reflect.get(root, "eventListeners")).toBeInstanceOf(Map); expect(Object.hasOwn(root, "eventListeners")).toBe(false); root.removeEventListener("pointerdown", listener);
    expect(Reflect.get(root, "eventListeners")).toBeUndefined();
  });
  it("reports a throwing listener and keeps delivering to later listeners and ancestors", () => {
    const { root, child } = fixture(), calls: string[] = [], failure = new Error("listener failed"), report = vi.fn();
    vi.stubGlobal("reportError", report);
    try {
      child.addEventListener("pointerdown", () => { calls.push("throws"); throw failure; });
      child.addEventListener("pointerdown", () => calls.push("child")); root.addEventListener("pointerdown", () => calls.push("root"));
      expect(child.dispatchEvent(event())).toBe(true);
      expect(calls).toEqual(["throws", "child", "root"]); expect(report).toHaveBeenCalledExactlyOnceWith(failure);
    } finally { vi.unstubAllGlobals(); }
  });
  it("rethrows a listener error from a microtask where reportError is absent", () => {
    const { root } = fixture(), failure = new Error("listener failed"), later = vi.fn(), tasks: (() => void)[] = [];
    vi.stubGlobal("reportError", undefined); vi.stubGlobal("queueMicrotask", (task: () => void) => tasks.push(task));
    try {
      root.addEventListener("pointerdown", () => { throw failure; }); root.addEventListener("pointerdown", later);
      root.dispatchEvent(event()); expect(later).toHaveBeenCalledOnce();
      expect(tasks).toHaveLength(1); expect(tasks[0]).toThrow(failure);
    } finally { vi.unstubAllGlobals(); }
  });
  it("refuses to re-dispatch an event that is already being dispatched", () => {
    const { root } = fixture(), e = event(), targets: unknown[] = []; let refused: unknown;
    root.addEventListener("pointerdown", () => { try { root.dispatchEvent(e); } catch (error) { refused = error; } }, { once: true });
    root.addEventListener("pointerdown", (seen) => targets.push(seen.currentTarget));
    root.dispatchEvent(e);
    expect(refused).toBeInstanceOf(Error); expect((refused as Error).name).toBe("InvalidStateError");
    expect(targets).toEqual([root]); expect(e.currentTarget).toBeNull();
    root.dispatchEvent(e); expect(targets).toEqual([root, root]);
  });
  it("honours non-bubbling events and does not run ancestor capture listeners", () => {
    const { root, child } = fixture(), bubble = vi.fn(), capture = vi.fn();
    root.addEventListener("pointerdown", bubble); root.addEventListener("pointerdown", capture, true);
    child.dispatchEvent(new Event("pointerdown")); expect(bubble).not.toHaveBeenCalled();
    child.dispatchEvent(event()); expect(bubble).toHaveBeenCalledOnce(); expect(capture).not.toHaveBeenCalled();
  });
});

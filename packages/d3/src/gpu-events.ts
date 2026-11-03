import type { CanvasOverlayInput } from "@threegpu/fiber";
import type { GpuElement } from "./gpu-document";

type Placement = { x: number; y: number; scale: number };
const bindings = new WeakMap<GpuElement, { width: number; height: number; placement: () => Placement | undefined }>();
const inputTypes = ["pointerdown", "pointermove", "pointerup", "pointercancel", "click", "dblclick", "wheel", "contextmenu"] as const;

/** Root bounds are in canvas CSS pixels, read from the current placement. */
export function rootInputRect(root: GpuElement) {
  const binding = bindings.get(root), { x = 0, y = 0, scale = 1 } = binding?.placement() ?? {};
  const width = (binding?.width ?? 0) * scale, height = (binding?.height ?? 0) * scale;
  return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height };
}

/** Private overlay binding. The returned cleanup owns only these listeners. */
export function bindRootInput(root: GpuElement, input: CanvasOverlayInput, width: number, height: number, placement: () => Placement | undefined) {
  const binding = { width, height, placement }, added: string[] = [], wheelOptions: AddEventListenerOptions = { passive: false };
  bindings.set(root, binding); root.ownerDocument.__input = input;
  const forward: EventListener = (source) => {
    if (bindings.get(root) !== binding) return;
    const data = source as Event & Partial<PointerEvent & WheelEvent>;
    const event = {
      type: source.type, target: root, currentTarget: null,
      clientX: data.offsetX ?? 0, clientY: data.offsetY ?? 0,
      pointerId: data.pointerId ?? 0, pointerType: data.pointerType ?? "",
      button: data.button ?? 0, buttons: data.buttons ?? 0,
      ctrlKey: data.ctrlKey ?? false, shiftKey: data.shiftKey ?? false,
      altKey: data.altKey ?? false, metaKey: data.metaKey ?? false,
      deltaX: data.deltaX ?? 0, deltaY: data.deltaY ?? 0, deltaMode: data.deltaMode ?? 0,
      timeStamp: source.timeStamp ?? globalThis.performance?.now() ?? Date.now(),
      bubbles: true, cancelable: true, defaultPrevented: false,
      preventDefault() { event.defaultPrevented = true; source.preventDefault?.(); },
      stopPropagation() {}, stopImmediatePropagation() {},
    };
    // Native-shaped root events have no sourceEvent: d3.pointer must keep the
    // normalized coordinates and currentTarget instead of unwrapping the canvas event.
    root.dispatchEvent(event as unknown as Event);
  };
  const unbind = () => {
    for (const type of added) input.removeEventListener(type, forward, type === "wheel" ? wheelOptions : undefined);
    added.length = 0;
    if (bindings.get(root) === binding) { bindings.delete(root); root.ownerDocument.__input = undefined; }
  };
  try {
    for (const type of inputTypes) { input.addEventListener(type, forward, type === "wheel" ? wheelOptions : undefined); added.push(type); }
  } catch (error) { unbind(); throw error; }
  return unbind;
}

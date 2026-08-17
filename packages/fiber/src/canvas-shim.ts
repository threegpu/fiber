import type { NativeCanvas } from "react-native-webgpu";

/**
 * DOM-shaped canvas wrapper around react-native-webgpu's NativeCanvas.
 *
 * three's WebGPURenderer and @react-three/fiber's event system both expect an
 * HTMLCanvasElement: the renderer reads/writes width/height (physical pixels)
 * and style; the event system attaches listeners and dispatches pointer
 * events. The NativeCanvas stubs those methods as no-ops, which silently
 * breaks R3F pointer events — this shim implements them for real.
 *
 * width/height proxy the native surface (physical px, driven by
 * renderer.setSize * dpr). clientWidth/clientHeight report the RN layout size
 * (logical dp) so camera aspect and pointer math stay in the same coordinate
 * space as PanResponder's locationX/locationY.
 *
 * Event plumbing modeled on @react-three/fiber's native Canvas (MIT):
 * https://github.com/pmndrs/react-three-fiber/blob/v9.6.1/packages/fiber/src/native/Canvas.tsx
 */
export class CanvasShim {
  style: Record<string, unknown> = {};
  private listeners = new Map<string, EventListener[]>();
  private logicalWidth = 0;
  private logicalHeight = 0;

  constructor(private canvas: NativeCanvas) {}

  setLayoutSize(width: number, height: number) {
    this.logicalWidth = width;
    this.logicalHeight = height;
  }

  get width() {
    return this.canvas.width;
  }
  set width(value: number) {
    this.canvas.width = value;
  }
  get height() {
    return this.canvas.height;
  }
  set height(value: number) {
    this.canvas.height = value;
  }
  get clientWidth() {
    return this.logicalWidth;
  }
  get clientHeight() {
    return this.logicalHeight;
  }

  addEventListener(type: string, listener: EventListener) {
    let callbacks = this.listeners.get(type);
    if (!callbacks) {
      callbacks = [];
      this.listeners.set(type, callbacks);
    }
    callbacks.push(listener);
  }

  removeEventListener(type: string, listener: EventListener) {
    const callbacks = this.listeners.get(type);
    if (callbacks) {
      const index = callbacks.indexOf(listener);
      if (index !== -1) callbacks.splice(index, 1);
    }
  }

  dispatchEvent(event: Event) {
    Object.assign(event, { target: this });
    const callbacks = this.listeners.get(event.type);
    if (callbacks) {
      for (const callback of [...callbacks]) callback(event);
    }
  }

  setPointerCapture(_pointerId: number) {
    // Touch input is implicitly captured on React Native.
  }
  releasePointerCapture(_pointerId: number) {}

  // Controls (OrbitControls etc.) walk up to ownerDocument/getRootNode to
  // attach move listeners; point them back at the shim.
  get ownerDocument() {
    return this;
  }
  getRootNode() {
    return this;
  }
}

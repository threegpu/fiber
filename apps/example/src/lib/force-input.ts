import type { ForceInput } from "../../../../packages/d3/src/force-gpu/input";

export type ForceTouch = { identifier: number | string; locationX: number; locationY: number };

/** Raw RN contacts, including when another finger started on a sibling panel. */
export function createForceNativeInput(input: ForceInput, request: () => void, enabled = () => true) {
  const captured = new Map<number, number>();
  const native = {
    start<T extends ForceTouch>(changed: readonly T[], canvasOrigin: (touch: T) => boolean) {
      if (!enabled()) return;
      for (const t of changed) {
        if (captured.size >= 2 || captured.has(Number(t.identifier)) || !canvasOrigin(t)) continue;
        captured.set(Number(t.identifier), input.generation);
        input.down(input.generation, Number(t.identifier), t.locationX, t.locationY, true); request();
      }
    },
    move(touches: readonly ForceTouch[]) {
      if (!enabled()) return;
      for (const t of touches) {
        const generation = captured.get(Number(t.identifier));
        if (generation === undefined) continue;
        input.move(generation, Number(t.identifier), t.locationX, t.locationY); request();
      }
    },
    end(changed: readonly ForceTouch[], remaining: readonly ForceTouch[] = []) {
      if (!enabled()) return;
      // Rebase the surviving finger at the coordinates in this OS event.
      for (const t of remaining) {
        const generation = captured.get(Number(t.identifier));
        if (generation !== undefined) input.move(generation, Number(t.identifier), t.locationX, t.locationY);
      }
      for (const t of changed) {
        const generation = captured.get(Number(t.identifier));
        if (generation === undefined) continue;
        captured.delete(Number(t.identifier)); input.up(generation, Number(t.identifier)); request();
      }
    },
    /** RN reports nothing more once it releases the responder, even for a contact it still lists. */
    release(changed: readonly ForceTouch[], remaining: readonly ForceTouch[] = []) {
      native.end(changed, remaining);
      for (const [id, generation] of captured) { captured.delete(id); input.up(generation, id); }
      request();
    },
    cancel() { captured.clear(); input.reset(); request(); },
  };
  return native;
}

/** Listen on the canvas itself so sibling UI never authorizes a graph gesture. */
export function attachForceWebInput(canvas: HTMLCanvasElement, input: ForceInput, request: () => void, enabled = () => true) {
  const captured = new Map<number, number>(), touchAction = canvas.style.touchAction;
  canvas.style.touchAction = "none";
  function release(id: number) { if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id); }
  function cancel() {
    const ids = [...captured.keys()]; captured.clear(); input.reset();
    for (const id of ids) release(id);
    request();
  }
  const listeners = {
    pointerdown(e: PointerEvent) {
      if (!enabled()) return;
      if (e.target !== canvas || e.button !== 0 || captured.has(e.pointerId) || captured.size >= 2) return;
      const rect = canvas.getBoundingClientRect(), generation = input.generation;
      captured.set(e.pointerId, generation);
      input.down(generation, e.pointerId, e.clientX - rect.left, e.clientY - rect.top, true);
      canvas.setPointerCapture(e.pointerId); e.preventDefault(); request();
    },
    pointermove(e: PointerEvent) {
      if (!enabled()) return;
      const generation = captured.get(e.pointerId); if (generation === undefined) return;
      const rect = canvas.getBoundingClientRect();
      input.move(generation, e.pointerId, e.clientX - rect.left, e.clientY - rect.top); e.preventDefault(); request();
    },
    pointerup(e: PointerEvent) {
      if (!enabled()) return;
      const generation = captured.get(e.pointerId); if (generation === undefined) return;
      captured.delete(e.pointerId); input.up(generation, e.pointerId); release(e.pointerId); request();
    },
    pointercancel(e: PointerEvent) { if (captured.has(e.pointerId)) cancel(); },
    lostpointercapture(e: PointerEvent) { if (captured.has(e.pointerId)) cancel(); },
  };
  for (const [name, handler] of Object.entries(listeners)) canvas.addEventListener(name, handler as EventListener);
  const detach = () => {
    for (const [name, handler] of Object.entries(listeners)) canvas.removeEventListener(name, handler as EventListener);
    cancel(); canvas.style.touchAction = touchAction;
  };
  return Object.assign(detach, { cancel });
}

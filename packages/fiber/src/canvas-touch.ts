interface CanvasTouch {
  identifier: string | number;
  locationX: number;
  locationY: number;
  pageX: number;
  pageY: number;
}
interface CanvasTouchEvent {
  persist(): void;
  nativeEvent: CanvasTouch & { changedTouches?: readonly CanvasTouch[]; touches?: readonly CanvasTouch[] };
}

/** Native responder callbacks, independent of React and the native canvas. */
export function createCanvasTouchHandlers(dispatch: (event: Event) => void) {
  const active = new Map<CanvasTouch["identifier"], CanvasTouch>();
  const changed = (event: CanvasTouchEvent) => event.nativeEvent.changedTouches?.length
    ? event.nativeEvent.changedTouches : [event.nativeEvent];
  function emit(event: CanvasTouchEvent, touch: CanvasTouch, type: string) {
    dispatch({ ...event.nativeEvent, ...touch, type,
      offsetX: touch.locationX, offsetY: touch.locationY,
      clientX: touch.pageX, clientY: touch.pageY,
      pointerType: "touch", pointerId: touch.identifier,
    } as unknown as Event);
  }
  function handleTouch(event: CanvasTouchEvent, type: string): true {
    event.persist();
    const touches = type === "pointerdown" || type === "pointermove" || type === "pointerup"
      ? changed(event) : [event.nativeEvent];
    for (const touch of touches) {
      if (type === "pointerdown" || (type === "pointermove" && active.has(touch.identifier))) active.set(touch.identifier, { ...touch });
      if (type === "pointerup") active.delete(touch.identifier);
      emit(event, touch, type);
    }
    return true;
  }
  function cancel(event: CanvasTouchEvent): true {
    event.persist();
    for (const touch of [...(event.nativeEvent.touches ?? []), ...changed(event)]) {
      if (active.has(touch.identifier)) active.set(touch.identifier, { ...touch });
    }
    const touches = [...active.values()]; active.clear();
    // r3f releases capture by pointerId, so each cancelled finger loses its own.
    for (const touch of touches) { emit(event, touch, "pointercancel"); emit(event, touch, "lostpointercapture"); }
    if (!touches.length) emit(event, event.nativeEvent, "lostpointercapture");
    return true;
  }
  return {
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponderCapture: () => true,
    onPanResponderTerminationRequest: () => true,
    onStartShouldSetPanResponderCapture: (e: CanvasTouchEvent) => handleTouch(e, "pointercapture"),
    onPanResponderStart: (e: CanvasTouchEvent) => handleTouch(e, "pointerdown"),
    onPanResponderMove: (e: CanvasTouchEvent) => handleTouch(e, "pointermove"),
    onPanResponderEnd: (e: CanvasTouchEvent, state: { dx: number; dy: number }) => {
      handleTouch(e, "pointerup");
      if (Math.hypot(state.dx, state.dy) < 20) handleTouch(e, "click");
    },
    onPanResponderRelease: (e: CanvasTouchEvent) => handleTouch(e, "pointerleave"),
    onPanResponderTerminate: cancel,
    onPanResponderReject: cancel,
  };
}

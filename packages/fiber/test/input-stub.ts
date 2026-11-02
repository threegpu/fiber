/** Listener-capable input surface for renderer and overlay-owner tests. */
export function inputStub() {
  return Object.assign(new EventTarget(), { clientWidth: 100, clientHeight: 80, style: {} });
}

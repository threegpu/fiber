/** The CPU handles OS contacts only. The port decides all graph interactions. */
export interface ForceInputPort {
  begin(x: number, y: number): void;
  move(x: number, y: number): void;
  pan(x: number, y: number): void;
  pinchBegin(x: number, y: number, x2: number, y2: number): void;
  pinchMove(x: number, y: number, x2: number, y2: number): void;
  end(): void;
  clear(): void;
}
type Contact = { id: number; x: number; y: number };

export function createForceInput(port: ForceInputPort) {
  const contacts: Contact[] = [];
  let generation = 0, foreground = true, disposed = false, dirty = false;
  const accepts = (g: number) => !disposed && foreground && g === generation;
  const valid = (id: number, x: number, y: number) => Number.isSafeInteger(id) && id >= 0
    && [x, y].every((v) => Number.isFinite(v) && Math.abs(v) <= 1e6);
  function cancel(dispatch = true) {
    contacts.length = 0;
    if (dirty && dispatch && foreground && !disposed) {
      dirty = false;
      try { port.end(); } finally { port.clear(); }
    }
    dirty = false;
  }
  return {
    get generation() { return generation; },
    down(g: number, id: number, x: number, y: number, canvasOrigin: boolean) {
      if (!accepts(g) || canvasOrigin !== true || !valid(id, x, y)
        || contacts.length >= 2 || contacts.some((c) => c.id === id)) return;
      contacts.push({ id, x, y }); dirty = true;
      if (contacts.length === 1) port.begin(x, y);
      else {
        const [a, b] = contacts;
        port.end(); port.pinchBegin(a.x, a.y, b.x, b.y);
      }
    },
    move(g: number, id: number, x: number, y: number) {
      if (!accepts(g) || !valid(id, x, y)) return;
      const contact = contacts.find((c) => c.id === id);
      if (!contact) return;
      contact.x = x; contact.y = y;
      if (contacts.length === 1) port.move(x, y);
      else {
        const [a, b] = contacts;
        port.pinchMove(a.x, a.y, b.x, b.y);
      }
    },
    up(g: number, id: number) {
      if (!accepts(g)) return;
      const index = contacts.findIndex((c) => c.id === id);
      if (index < 0) return;
      contacts.splice(index, 1); port.end();
      if (contacts.length) port.pan(contacts[0].x, contacts[0].y);
    },
    cancel() { cancel(); },
    reset() { if (!disposed) { cancel(); generation++; } },
    setForeground(value: boolean) {
      if (disposed || value === foreground) return;
      if (!value) { cancel(); generation++; }
      foreground = value;
    },
    /** A lost device must drop contacts without submitting further GPU work. */
    dispose(dispatch = true) { if (!disposed) { try { cancel(dispatch); } finally { disposed = true; generation++; } } },
  };
}
export type ForceInput = ReturnType<typeof createForceInput>;

interface CaptureResult {
  status: "complete" | "cancelled" | "failed";
  text: string;
  name: string;
}

/** Capture history outlives a screen, but never owns its GPU resources. */
export function createForceCaptureJournal() {
  let latest = 0, snapshot: CaptureResult | null = null;
  const listeners = new Set<() => void>();
  return {
    begin: () => ++latest,
    finish(token: number, result: CaptureResult) {
      if (token !== latest) return false;
      snapshot = Object.freeze({ ...result });
      for (const notify of listeners) notify();
      return true;
    },
    getSnapshot: () => snapshot,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
  };
}

export const forceCaptureJournal = createForceCaptureJournal();

/**
 * One renderer per R3F root.
 *
 * R3F calls the `gl` factory from every `configure()` that finds no renderer
 * in the root's store yet. Canvas configures on every commit, so a re-render
 * that lands while the async factory is still initializing calls it again.
 * Two renderers then share one surface. R3F keeps whichever resolved last,
 * but it resizes only the first (its size subscription fires once, when the
 * size first changes), so the renderer that draws keeps its constructor size
 * and pixel ratio 1. Its depth buffer no longer matches the surface texture,
 * GPU validation drops every pass, and the screen stays blank with no JS
 * error. On iOS, the second visit to a D3 chart hit this every time.
 *
 * A slot makes every factory call for one root share one creation.
 */
export interface RendererSlot<Root, T> {
  /** The creation for `root`. The first call runs `create`; every later call
   * for the same root, pending or resolved, gets the same promise. A call for
   * a different root replaces the current one; the replaced creation is then
   * an orphan. A rejected creation is not kept: the rejection reaches every
   * caller already waiting on it, and the next call runs `create` again. */
  get(root: Root, create: () => Promise<T>): Promise<T>;
  /** Forget the current root, when it unmounts. A creation still in flight
   * becomes an orphan. A result already adopted belongs to the caller. */
  clear(): void;
}

export interface RendererSlotHooks<T> {
  /** Called once with each result whose root is still current when it
   * resolves, before any caller sees it. */
  adopt(value: T): void;
  /** Called once with each result whose root was replaced or cleared while
   * it was in flight. Nobody else owns it; release it here. */
  orphan(value: T): void;
}

export function createRendererSlot<Root, T>(
  hooks: RendererSlotHooks<T>,
): RendererSlot<Root, T> {
  let current: { root: Root; promise: Promise<T> } | undefined;
  return {
    get(root, create) {
      if (current && current.root === root) return current.promise;
      const entry = { root, promise: undefined as unknown as Promise<T> };
      current = entry;
      // A factory that throws synchronously rejects like one that rejects.
      entry.promise = new Promise<T>((resolve) => resolve(create())).then(
        (value) => {
          if (current === entry) hooks.adopt(value);
          else hooks.orphan(value);
          return value;
        },
        (error: unknown) => {
          if (current === entry) current = undefined;
          throw error;
        },
      );
      return entry.promise;
    },
    clear() {
      current = undefined;
    },
  };
}

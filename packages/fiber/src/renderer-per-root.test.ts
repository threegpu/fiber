import { describe, expect, it, vi } from "vitest";
import { createRendererSlot } from "./renderer-per-root";

// Headline mutant (applied, suite goes red): make get() run `create` on every
// call, the unguarded `gl: async () => ...` Canvas shipped before.

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type Made = { id: number; dispose: () => void };

function setup() {
  const adopted: Made[] = [];
  const orphaned: Made[] = [];
  const slot = createRendererSlot<object, Made>({
    adopt: (value) => adopted.push(value),
    orphan: (value) => {
      orphaned.push(value);
      value.dispose();
    },
  });
  const pending: ReturnType<typeof deferred<Made>>[] = [];
  const create = vi.fn(() => {
    const d = deferred<Made>();
    pending.push(d);
    return d.promise;
  });
  const made = (id: number): Made => ({ id, dispose: vi.fn() });
  return { slot, create, pending, adopted, orphaned, made };
}

// R3F's configure(), reduced to the part that matters: it calls the gl
// factory whenever its store has no renderer yet, and keeps the last result.
function r3fRoot() {
  const state: { gl?: Made } = {};
  return {
    state,
    async configure(gl: () => Promise<Made>) {
      if (!state.gl) state.gl = await gl();
    },
  };
}

describe("createRendererSlot", () => {
  it("runs the factory once when configure runs 3x while it is pending", async () => {
    const { slot, create, pending, adopted, made } = setup();
    const root = r3fRoot();
    const gl = () => slot.get(root, create);
    const configures = [root.configure(gl), root.configure(gl), root.configure(gl)];
    expect(create).toHaveBeenCalledTimes(1);
    const renderer = made(1);
    pending[0].resolve(renderer);
    await Promise.all(configures);
    expect(create).toHaveBeenCalledTimes(1);
    expect(adopted).toEqual([renderer]);
    // The adopted result is the renderer R3F keeps.
    expect(root.state.gl).toBe(renderer);
    // A later call for the same root still shares it.
    await expect(slot.get(root, create)).resolves.toBe(renderer);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("disposes a creation orphaned by a replaced root exactly once", async () => {
    const { slot, create, pending, adopted, orphaned, made } = setup();
    const first = {};
    const second = {};
    const a = slot.get(first, create);
    const b = slot.get(second, create);
    expect(create).toHaveBeenCalledTimes(2);
    const stale = made(1);
    const live = made(2);
    pending[0].resolve(stale);
    pending[1].resolve(live);
    await Promise.all([a, b]);
    expect(orphaned).toEqual([stale]);
    expect(stale.dispose).toHaveBeenCalledTimes(1);
    expect(adopted).toEqual([live]);
    expect(live.dispose).not.toHaveBeenCalled();
  });

  it("disposes a creation still in flight at unmount exactly once", async () => {
    const { slot, create, pending, adopted, orphaned, made } = setup();
    const root = {};
    const a = slot.get(root, create);
    const b = slot.get(root, create);
    slot.clear();
    const renderer = made(1);
    pending[0].resolve(renderer);
    await Promise.all([a, b]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(adopted).toEqual([]);
    expect(orphaned).toEqual([renderer]);
    expect(renderer.dispose).toHaveBeenCalledTimes(1);
  });

  it("leaves an adopted result to its owner at unmount", async () => {
    const { slot, create, pending, adopted, orphaned, made } = setup();
    const root = {};
    const a = slot.get(root, create);
    const renderer = made(1);
    pending[0].resolve(renderer);
    await a;
    slot.clear();
    await Promise.resolve();
    expect(adopted).toEqual([renderer]);
    expect(orphaned).toEqual([]);
    expect(renderer.dispose).not.toHaveBeenCalled();
  });

  it("starts over for the same root after clear", async () => {
    const { slot, create, pending, made } = setup();
    const root = {};
    const a = slot.get(root, create);
    pending[0].resolve(made(1));
    await a;
    slot.clear();
    const b = slot.get(root, create);
    expect(create).toHaveBeenCalledTimes(2);
    pending[1].resolve(made(2));
    await expect(b).resolves.toMatchObject({ id: 2 });
  });

  it("rejects every waiting caller once, then lets the next call retry", async () => {
    const { slot, create, pending, adopted, orphaned, made } = setup();
    const root = {};
    const a = slot.get(root, create);
    const b = slot.get(root, create);
    const failure = new Error("no adapter");
    pending[0].reject(failure);
    await expect(a).rejects.toBe(failure);
    await expect(b).rejects.toBe(failure);
    expect(create).toHaveBeenCalledTimes(1);
    // Not cached: the next configure gets a fresh attempt.
    const c = slot.get(root, create);
    expect(create).toHaveBeenCalledTimes(2);
    const renderer = made(1);
    pending[1].resolve(renderer);
    await expect(c).resolves.toBe(renderer);
    expect(adopted).toEqual([renderer]);
    expect(orphaned).toEqual([]);
  });

  it("turns a synchronous factory throw into a rejection and does not cache it", async () => {
    const { slot, made } = setup();
    const root = {};
    const failure = new Error("sync");
    await expect(
      slot.get(root, () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    const renderer = made(1);
    await expect(slot.get(root, () => Promise.resolve(renderer))).resolves.toBe(renderer);
  });
});

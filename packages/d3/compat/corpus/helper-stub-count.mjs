const usages = new WeakMap();
const registered = new WeakSet();
const fallback = [];
const isRuntime = (runtime) => runtime !== null && typeof runtime === "object";

export function registerRuntime(runtime) {
  registered.add(runtime);
}

export function unregisterRuntime(runtime) {
  registered.delete(runtime);
}

export function record(runtime, id) {
  if (!registered.has(runtime)) {
    fallback.push({ id });
    return;
  }
  const ids = usages.get(runtime) ?? [];
  ids.push(id);
  usages.set(runtime, ids);
}

export function stubInvocations(runtime) {
  return (isRuntime(runtime) ? usages.get(runtime) : fallback)?.length ?? 0;
}

export function stubUsage(runtime) {
  return [...(isRuntime(runtime) ? usages.get(runtime) ?? [] : fallback.map(({ id }) => id))];
}

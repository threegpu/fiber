const usages = new WeakMap();
const fallback = [];
const isRuntime = (runtime) => runtime !== null && typeof runtime === "object";

export function record(runtime, id) {
  if (!isRuntime(runtime)) {
    fallback.push(id);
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
  return [...(isRuntime(runtime) ? usages.get(runtime) ?? [] : fallback)];
}

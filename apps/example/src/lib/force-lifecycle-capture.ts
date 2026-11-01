export interface ForceMemory { storage: number; bytes: number; subscribers: number }
export interface ForceProbe {
  count: number;
  pause(value: boolean): void;
  step(): void;
  read(): Promise<number[]>;
  seed(): ArrayLike<number>;
  version(): number;
  calls(): number;
  memory(): ForceMemory;
  valid(): boolean;
}
export interface ForceCaptureHost {
  reset(count: number): void;
  current(): ForceProbe | null;
  frame(): Promise<void>;
  releases(): readonly ForceMemory[];
}
export interface ForceCaptureReport {
  kind: "force-native-lifecycle";
  status: "complete" | "cancelled" | "failed";
  startedAt: string; finishedAt: string;
  rounds: { count: number; before: number[]; after: number[]; memory: ForceMemory; released: ForceMemory; pausedCalls: number; cpuSeedUnchanged: boolean }[];
  error?: string;
  speedClaim: false;
  gpuElapsedMs: null;
}
export async function captureForceLifecycle(host: ForceCaptureHost, options: { signal: AbortSignal; watchdogMs?: number }): Promise<ForceCaptureReport> {
  const startedAt = new Date().toISOString(), rounds: ForceCaptureReport["rounds"] = [];
  const deadline = performance.now() + (options.watchdogMs ?? 60000);
  const failure = (message: string, name = "Error") => Object.assign(new Error(message), { name });
  async function wait<T>(operation: () => Promise<T>): Promise<T> {
    if (options.signal.aborted) throw failure("Capture cancelled", "AbortError");
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw failure("Capture watchdog expired", "TimeoutError");
    return new Promise<T>((resolve, reject) => {
      const abort = () => { cleanup(); reject(failure("Capture cancelled", "AbortError")); };
      const timer = setTimeout(() => { cleanup(); reject(failure("Capture watchdog expired", "TimeoutError")); }, remaining);
      const cleanup = () => { clearTimeout(timer); options.signal.removeEventListener("abort", abort); };
      options.signal.addEventListener("abort", abort, { once: true });
      Promise.resolve().then(() => {
        if (options.signal.aborted) throw failure("Capture cancelled", "AbortError");
        if (performance.now() >= deadline) throw failure("Capture watchdog expired", "TimeoutError");
        return operation();
      }).then((value) => { cleanup(); if (options.signal.aborted) abort(); else resolve(value); },
        (error) => { cleanup(); reject(error); });
    });
  }
  function valid(probe: ForceProbe) {
    if (options.signal.aborted) throw failure("Capture cancelled", "AbortError");
    if (host.current() !== probe || !probe.valid()) throw failure("Capture generation is no longer active");
  }
  function snapshot(values: number[], count: number) {
    if (values.length !== count * 4 || !values.every(Number.isFinite)) throw failure("Missing or nonfinite GPU snapshot");
  }
  try {
    const releaseStart = host.releases().length;
    for (let i = 0; i < 10; i++) {
      if (options.signal.aborted) throw failure("Capture cancelled", "AbortError");
      const count = i % 2 ? 65 : 64;
      host.reset(count);
      const probe = host.current();
      if (!probe || probe.count !== count) throw failure("Requested topology was not mounted");
      await wait(() => host.frame());
      valid(probe); probe.pause(true);
      const seed = Array.from(probe.seed()), calls = probe.calls();
      probe.step(); await wait(() => host.frame()); valid(probe);
      const pausedCalls = probe.calls() - calls;
      if (pausedCalls !== 0) throw failure("Paused graph still submitted compute");
      const before = await wait(() => probe.read()); valid(probe); snapshot(before, count);
      probe.pause(false); probe.step(); probe.pause(true);
      await wait(() => host.frame()); valid(probe);
      const after = await wait(() => probe.read()); valid(probe); snapshot(after, count);
      if (!after.some((value, index) => Math.abs(value - before[index]) > 1e-5)) throw failure("GPU output did not move");
      const currentSeed = probe.seed();
      const cpuSeedUnchanged = probe.version() === 0 && seed.length === count * 4 && seed.every((v, index) => v === currentSeed[index]);
      if (!cpuSeedUnchanged) throw failure("CPU position seed was changed or uploaded");
      const memory = probe.memory(), released = host.releases().at(-1);
      if (host.releases().length < releaseStart + i + 1 || !released || released.storage !== 0 || released.bytes !== 0 || released.subscribers !== 0) {
        throw failure("Old graph did not release its storage and callbacks");
      }
      if (memory.storage <= 0 || memory.bytes <= 0 || memory.subscribers !== 1) throw failure("Live graph storage or observer is missing");
      rounds.push({ count, before, after, memory, released: { ...released }, pausedCalls, cpuSeedUnchanged });
    }
    return { kind: "force-native-lifecycle", status: "complete", startedAt, finishedAt: new Date().toISOString(), rounds, speedClaim: false, gpuElapsedMs: null };
  } catch (error) {
    return { kind: "force-native-lifecycle", status: error instanceof Error && error.name === "AbortError" ? "cancelled" : "failed",
      startedAt, finishedAt: new Date().toISOString(), rounds, error: String(error), speedClaim: false, gpuElapsedMs: null };
  }
}

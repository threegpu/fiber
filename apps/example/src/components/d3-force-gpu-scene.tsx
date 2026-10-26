import * as React from "react";
import { AppState, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import * as FileSystem from "expo-file-system/legacy";
import { useFrame, useThree } from "@react-three/fiber";
import { Canvas } from "@threegpu/fiber";
import { Group, type WebGPURenderer } from "three/webgpu";
import { createForceSystem, forceLossSubscriberCount, type ForceSystem } from "../../../../packages/d3/src/force-gpu/system";
import { captureForceLifecycle, type ForceMemory, type ForceProbe } from "../lib/force-lifecycle-capture";
import { forceCaptureJournal } from "../lib/force-capture-journal";
import { NativeDrawObservation } from "./native-draw-observation";

interface Controls {
  running: boolean; focused: boolean; foreground: boolean; pinned: boolean; lifetime: number;
  current: ForceProbe | null; reset: ((count: number) => void) | null;
  reheat: (() => void) | null; pin: (() => void) | null; request: (() => void) | null;
  releases: ForceMemory[]; errors: string[]; observer: boolean; job: AbortController | null;
}
const graph = (count: number) => ({ nodes: Array.from({ length: count }, (_, i) => ({
  x: i % 8 * 8 - 28, y: Math.floor(i / 8) * 8 - 28,
})), links: Array.from({ length: Math.max(0, count - 1) }, (_, i) => ({ source: Math.floor(i / 2), target: i + 1 })) });

function ForceScene({ controls, status }: { controls: Controls; status(message: string): void }) {
  const renderer = useThree((s) => s.gl) as unknown as WebGPURenderer;
  const invalidate = useThree((s) => s.invalidate), group = React.useRef<Group>(null);
  const live = React.useRef<ForceSystem | null>(null);
  React.useLayoutEffect(() => {
    const token = { active: true }; controls.lifetime++; controls.errors = []; controls.releases = [];
    const diagnostic = renderer as unknown as { onError(error: { message?: string }): void };
    const originalError = diagnostic.onError;
    if (typeof originalError !== "function") { status("GPU error observer unavailable"); return; }
    const onError = (error: { message?: string }) => {
      controls.errors.push(String(error.message ?? "GPU validation error")); controls.running = false;
      controls.job?.abort(); status("GPU error: " + controls.errors.at(-1)); originalError.call(renderer, error);
    };
    diagnostic.onError = onError; controls.observer = true;
    const memory = (): ForceMemory => {
      const m = renderer.info.memory as unknown as { storageAttributes: number; storageAttributesSize: number };
      return { storage: m.storageAttributes, bytes: m.storageAttributesSize, subscribers: forceLossSubscriberCount(renderer) };
    };
    const reset = (count: number) => {
      if (!token.active) throw new Error("Force scene is no longer active");
      const old = live.current;
      if (old) { live.current = null; controls.current = null; old.dispose(); controls.releases.push(memory()); }
      controls.reheat = null; controls.pin = null;
      if (controls.releases.length > 32) controls.releases.shift();
      const next = createForceSystem(renderer, graph(count), (message) => {
        if (!token.active) return;
        controls.running = false; controls.errors.push(message); controls.job?.abort(); status(message);
      });
      live.current = next; group.current!.add(next.group);
      next.setPaused(!controls.running || !controls.focused || !controls.foreground);
      const probe: ForceProbe = {
        count, pause: (value) => next.setPaused(value), step: () => next.tick(),
        async read() {
          if (!probe.valid()) throw new Error("Force capture generation changed");
          const device = (renderer.backend as unknown as { device: GPUDevice }).device;
          await device.queue.onSubmittedWorkDone();
          if (!probe.valid()) throw new Error("Force capture generation changed");
          const data = await renderer.getArrayBufferAsync(next.state.buffers.nodes);
          if (!probe.valid()) throw new Error("Force capture generation changed");
          return [...new Float32Array(data)];
        },
        seed: () => next.state.buffers.nodes.array, version: () => next.state.buffers.nodes.version,
        calls: () => renderer.info.compute.calls, memory,
        valid: () => token.active && live.current === next && !next.disposed && !next.lost && controls.errors.length === 0,
      };
      controls.current = probe;
      controls.reheat = () => { next.reheat(); invalidate(); };
      controls.pin = () => { next.setPin(0, controls.pinned ? { fx: 0, fy: 0 } : {}); next.reheat(); invalidate(); };
      invalidate();
    };
    controls.reset = reset; controls.request = invalidate;
    try { reset(64); if (!controls.errors.length) status("Ready: experimental GPU graph"); }
    catch (error) { controls.running = false; controls.errors.push(String(error)); status(String(error)); }
    return () => {
      token.active = false; controls.job?.abort(); controls.current = null; controls.reset = null;
      controls.pin = null; controls.reheat = null; controls.request = null; controls.observer = false;
      const old = live.current; live.current = null;
      try { old?.dispose(); } finally { if (diagnostic.onError === onError) diagnostic.onError = originalError; }
    };
  }, [renderer, invalidate, controls, status]);
  useFrame(() => {
    const system = live.current;
    if (!system || system.disposed) return;
    try {
      system.setPaused(!controls.running || !controls.focused || !controls.foreground); system.tick();
      if (!system.paused && !system.lost) invalidate();
    } catch (error) {
      controls.running = false; controls.errors.push(String(error)); controls.job?.abort(); status(String(error));
    }
  });
  return <group ref={group} />;
}
const ForceCanvas = React.memo(function ForceCanvas({ controls, status }: { controls: Controls; status(message: string): void }) {
  return <Canvas transparent orthographic camera={{ position: [0, 0, 10], near: 0.1, far: 100, zoom: 1 }}
    frameloop="demand" style={styles.canvas}>
    <NativeDrawObservation label="force" />
    <color attach="background" args={["#08101d"]} /><ForceScene controls={controls} status={status} />
  </Canvas>;
});
function Button({ title, action, disabled = false }: { title: string; action(): void; disabled?: boolean }) {
  return <Pressable disabled={disabled} onPress={action} style={[styles.button, disabled && styles.disabled]}><Text style={styles.buttonText}>{title}</Text></Pressable>;
}
export default function ForceGpuScene() {
  const controls = React.useRef<Controls>({ running: true, focused: true, foreground: AppState.currentState === "active",
    pinned: false, lifetime: 0, current: null, reset: null, reheat: null, pin: null, request: null,
    releases: [], errors: [], observer: false, job: null }).current;
  const lastCheck = React.useSyncExternalStore(forceCaptureJournal.subscribe, forceCaptureJournal.getSnapshot, forceCaptureJournal.getSnapshot);
  const mounted = React.useRef(true), [message, setMessage] = React.useState("Preparing GPU"), [busy, setBusy] = React.useState(false);
  const [, redraw] = React.useReducer((n) => n + 1, 0);
  const status = React.useCallback((text: string) => { if (mounted.current) setMessage(text); }, []);
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useFocusEffect(React.useCallback(() => {
    controls.focused = true; controls.request?.();
    return () => { controls.focused = false; controls.job?.abort(); controls.current?.pause(true); };
  }, [controls]));
  React.useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      controls.foreground = state === "active";
      if (!controls.foreground) { controls.job?.abort(); controls.current?.pause(true); }
      else controls.request?.();
    });
    return () => subscription.remove();
  }, [controls]);
  const capture = async () => {
    if (controls.job || !controls.current || !controls.reset) return;
    const captureToken = forceCaptureJournal.begin();
    const job = new AbortController(), lifetime = controls.lifetime, errors = controls.errors, observer = controls.observer;
    controls.job = job; controls.running = false; controls.releases.length = 0; controls.request?.(); setBusy(true); status("Checking ten graph lifetimes; Home cancels");
    const own = () => mounted.current && controls.lifetime === lifetime && controls.job === job;
    try {
      const report = await captureForceLifecycle({ reset: (count) => controls.reset!(count), current: () => controls.current,
        frame: () => { controls.request?.(); return new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 500)))); },
        releases: () => controls.releases }, { signal: job.signal });
      const constants = Platform.constants as unknown as { Model?: string };
      const resultStatus: typeof report.status = errors.length ? "failed" : report.status;
      const record = { ...report, status: resultStatus,
        error: errors.length ? errors.join("; ") : report.error, meta: { platform: Platform.OS, os: Platform.Version, model: constants.Model ?? null,
        source: process.env.EXPO_PUBLIC_FORCE_SOURCE ?? "worktree", dev: __DEV__, backend: "webgpu",
        errorObserverInstalled: observer, errors: [...errors], trajectoryAgreementSupported: false } };
      const text = JSON.stringify(record), name = `force-lifecycle-${Date.now()}.json`;
      forceCaptureJournal.finish(captureToken, { status: record.status, text, name });
      if (Platform.OS !== "web") {
        if (!FileSystem.documentDirectory) throw new Error("No diagnostic document directory");
        const directory = FileSystem.documentDirectory + "gpu-force/";
        await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
        await FileSystem.writeAsStringAsync(directory + name, text);
      }
      if (own()) status(record.status === "cancelled" ? "Cancelled" : record.status === "failed" ? record.error! : "Complete: ten lifetimes saved; graph paused");
    } catch (error) { if (own()) status(String(error)); }
    finally {
      if (controls.job === job) {
        controls.job = null;
        if (mounted.current) { setBusy(false); redraw(); }
      }
    }
  };
  const exportLast = async () => {
    const result = forceCaptureJournal.getSnapshot();
    if (Platform.OS !== "android" || !result) return;
    try {
      const saf = FileSystem.StorageAccessFramework, folder = await saf.requestDirectoryPermissionsAsync();
      if (!folder.granted) { status("Export cancelled"); return; }
      const uri = await saf.createFileAsync(folder.directoryUri, result.name, "application/json");
      await FileSystem.writeAsStringAsync(uri, result.text);
      if (await FileSystem.readAsStringAsync(uri) !== result.text) throw new Error("Export verification failed");
      status("JSON exported");
    } catch (error) { status(String(error)); }
  };
  const unavailable = !controls.current || controls.errors.length > 0;
  return <View style={styles.root}><ForceCanvas controls={controls} status={status} />
    <View style={styles.panel}><Text style={styles.title}>Experimental GPU force graph</Text><Text style={styles.status}>{message}</Text>
      {lastCheck && <Text style={styles.status}>Last check: {lastCheck.status === "complete" ? "Complete" : lastCheck.status === "cancelled" ? "Cancelled" : "Failed"}</Text>}
      <View style={styles.buttons}>
        <Button title={controls.running ? "Pause" : "Resume"} disabled={busy || unavailable} action={() => { controls.running = !controls.running; controls.request?.(); redraw(); }} />
        <Button title="Reheat" disabled={busy || unavailable} action={() => controls.reheat?.()} />
        <Button title={controls.pinned ? "Unpin first" : "Pin first"} disabled={busy || unavailable} action={() => { controls.pinned = !controls.pinned; controls.pin?.(); redraw(); }} />
        <Button title="Reset" disabled={busy || unavailable} action={() => { controls.pinned = false; controls.reset?.(64); }} />
        <Button title="Run lifecycle check" disabled={busy || unavailable} action={() => void capture()} />
        {busy && <Button title="Cancel" action={() => controls.job?.abort()} />}
        {Platform.OS === "android" && <Button title="Export last JSON" disabled={busy || !lastCheck} action={() => void exportLast()} />}
      </View><Text style={styles.note}>Lifecycle checks pause between steps for the Home test. Solver quality and speed remain under test.</Text>
    </View>
  </View>;
}
const styles = StyleSheet.create({ root: { flex: 1, backgroundColor: "#08101d" }, canvas: { flex: 1 },
  panel: { position: "absolute", bottom: 18, left: 12, right: 12, padding: 12, borderRadius: 12, backgroundColor: "rgba(8,16,29,0.94)" },
  title: { color: "white", fontSize: 17, fontWeight: "600" }, status: { color: "#b9d4e6", fontSize: 12, marginVertical: 8 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 }, button: { paddingHorizontal: 12, paddingVertical: 9, borderRadius: 7, backgroundColor: "#234355" },
  buttonText: { color: "white", fontSize: 12 }, disabled: { opacity: 0.4 }, note: { color: "#8ca4b5", fontSize: 10, marginTop: 8 },
});

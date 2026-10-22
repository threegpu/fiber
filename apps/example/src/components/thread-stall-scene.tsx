import React, { useEffect, useRef, useState } from "react";
import { AppState, PixelRatio, Platform, Pressable, Share, StyleSheet, Text, View } from "react-native";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { useFrame, useThree } from "@react-three/fiber";
import type * as THREE from "three/webgpu";
import { GPUBufferUsage, Canvas as GpuCanvas, type CanvasRef } from "react-native-webgpu";
import { runOnUISync, scheduleOnUI } from "react-native-worklets";
import { Canvas } from "@threegpu/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import { HUD_BOTTOM_CLEARANCE, useTopClearance } from "../lib/phone-layout";
import { clear, createRecorder, probeRender, recentSummary, recordPresent, report, setStall, stall, type Recorder, type ReportMeta, type Summary } from "./thread-stall";
import { TRIANGLE_WGSL, clearUi, setUiStall, startUiTriangle, stopUiTriangle, takeUiTicket, uiReport, uiSummary } from "./thread-stall-ui";

// gpu-motion M1a/M1b: the red test for off-JS-thread rendering. "JS stall"
// holds the JS thread for STALL_MS every second. Panel A, our Canvas, renders
// from the JS thread (r3f's frame loop), so today its cube freezes for each
// stall. Panel B (native only) draws a raw WebGPU triangle from the worklets UI
// runtime, so it should keep moving. When the library can present from another
// thread, panel A goes green too.
//
// Evidence comes from a RELEASE build on a named device. Chrome and dev builds
// are correctness only; the report says which build it came from (meta.dev).
const STALL_MS = 200;
const STALL_EVERY_MS = 1000;
/** About 20 s at 60 Hz. The on-screen readout; Share samples exports everything. */
const READOUT_WINDOW = 1200;

/** Stamps each screen frame right after Canvas's present() (see probeRender). */
function PresentProbe({ rec }: { rec: Recorder }) {
  const gl = useThree((s) => s.gl) as unknown as THREE.WebGPURenderer;
  useEffect(() => probeRender(gl, () => recordPresent(rec, performance.now())), [gl, rec]);
  return null;
}

function SpinningCube() {
  const mesh = useRef<THREE.Mesh>(null);
  useFrame((_, dt) => {
    if (!mesh.current) return;
    mesh.current.rotation.x += dt * 0.7;
    mesh.current.rotation.y += dt;
  });
  return (
    <mesh ref={mesh}>
      <boxGeometry args={[1.6, 1.6, 1.6]} />
      <meshStandardMaterial color="#4caf50" />
    </mesh>
  );
}

function BackendProbe({ backend }: { backend: React.RefObject<string> }) {
  const gl = useThree((s) => s.gl) as unknown as THREE.WebGPURenderer;
  useEffect(() => {
    backend.current = "isWebGPUBackend" in gl.backend ? "WebGPU" : "other";
  }, [gl, backend]);
  return null;
}

/** Panel B, native only: there is no UI thread on web. The device, pipeline and
 * buffers are made here on the JS thread, then the frame loop moves to the UI
 * runtime. Unmount stops the loop synchronously before the device goes away. */
const PANEL_B = Platform.OS !== "web";
// Production builds fold this constant, so panel C is not in the default bundle. A dev bundle keeps the
// require, but with the flag unset it never runs.
const panelC: typeof import("./thread-stall-panel-c") | null =
  process.env.EXPO_PUBLIC_THREEGPU_BUNDLE_MODE === "1" && Platform.OS !== "web"
    ? require("./thread-stall-panel-c")
    : null;
const PanelC = process.env.EXPO_PUBLIC_THREEGPU_BUNDLE_MODE === "1" ? panelC?.PanelC : undefined;

function UiTrianglePanel() {
  const ref = useRef<CanvasRef>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const ticket = runOnUISync(takeUiTicket);
    let device: GPUDevice | undefined;
    let started = false;
    let cancelled = false;
    (async () => {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) throw new Error("no WebGPU adapter");
      const made = await adapter.requestDevice();
      // Cleanup may have run while the device was being made; then it is ours to destroy.
      if (cancelled) {
        made.destroy();
        return;
      }
      device = made;
      const context = ref.current?.getContext("webgpu");
      if (!context) throw new Error("no WebGPU context");
      const canvas = context.canvas as HTMLCanvasElement;
      canvas.width = canvas.clientWidth * PixelRatio.get();
      canvas.height = canvas.clientHeight * PixelRatio.get();
      const format = navigator.gpu.getPreferredCanvasFormat();
      context.configure({ device, format, alphaMode: "opaque" });
      const module = device.createShaderModule({ code: TRIANGLE_WGSL });
      const pipeline = device.createRenderPipeline({
        layout: "auto",
        vertex: { module, entryPoint: "vs" },
        fragment: { module, entryPoint: "fs", targets: [{ format }] },
        primitive: { topology: "triangle-list" },
      });
      const uniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: uniform } }],
      });
      scheduleOnUI(startUiTriangle, { device, context, pipeline, bindGroup, uniform }, ticket);
      started = true;
    })().catch((e: unknown) => setError(String(e)));
    return () => {
      cancelled = true;
      // Stop first, with this mount's ticket: it also cancels a start still waiting in the queue.
      if (started) runOnUISync(stopUiTriangle, ticket);
      device?.destroy();
    };
  }, []);
  return (
    <View style={s.panelB}>
      <GpuCanvas ref={ref} style={s.panelBCanvas} />
      <Text style={s.panelBLabel}>{error ? `Panel B failed: ${error}` : "Panel B: UI thread"}</Text>
    </View>
  );
}

function fmt(s: Summary) {
  if (s.n === 0) return "no frames yet";
  return `p50 ${s.p50!.toFixed(1)}  p95 ${s.p95!.toFixed(1)}  max ${s.max!.toFixed(1)} ms  (n ${s.n})`;
}

/** Owns the toggle and readout state, so neither re-renders the Canvas owner. */
function Controls({ rec, backend }: { rec: Recorder; backend: React.RefObject<string> }) {
  const top = useTopClearance();
  const [on, setOn] = useState(false);
  const [, tick] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      if (rec.mode === "on") stall(rec, STALL_MS);
    }, STALL_EVERY_MS);
    return () => clearInterval(id);
  }, [rec]);

  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(id);
  }, []);

  const applyStall = (next: boolean) => {
    setStall(rec, next);
    if (process.env.EXPO_PUBLIC_THREEGPU_BUNDLE_MODE === "1") panelC?.setCStall(next);
    if (PANEL_B) scheduleOnUI(setUiStall, next);
    setOn(next);
  };
  const toggle = () => applyStall(!on);
  const clearAll = () => {
    clear(rec);
    if (process.env.EXPO_PUBLIC_THREEGPU_BUNDLE_MODE === "1") panelC?.clearC();
    if (PANEL_B) scheduleOnUI(clearUi);
  };
  const share = () => {
    const meta: ReportMeta = { platform: Platform.OS, version: Platform.Version, dev: __DEV__, backend: backend.current };
    // Panel B's stall windows run on the JS thread, so its report carries none; panel A's are the record.
    const r = { panelA: report(rec, meta), panelB: PANEL_B ? runOnUISync(uiReport, meta) : null };
    if (process.env.EXPO_PUBLIC_THREEGPU_BUNDLE_MODE === "1" && panelC) Object.assign(r, { panelC: panelC.reportC(meta) });
    Share.share({ message: JSON.stringify(r) }).catch((e) => console.warn("[thread-stall] share failed", e));
  };
  // One press runs the whole protocol and sends the full report to the receiver on the Mac
  // (scripts/suite-receiver.mjs, at EXPO_PUBLIC_SUITE_URL). The screen is kept awake, and the run is
  // flagged if the app leaves the foreground: a suspended app records a gap of tens of seconds.
  const [suiteStatus, setSuiteStatus] = useState<string | null>(null);
  const [suiteBusy, setSuiteBusy] = useState(false);
  // A ref, not the state: two taps in one frame both see the state as false. `alive` stops a run
  // that outlives its route from driving the next mount's panels.
  const suiteBusyRef = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const runSuite = async () => {
    if (suiteBusyRef.current) return;
    suiteBusyRef.current = true;
    setSuiteBusy(true);
    const bundleMode = process.env.EXPO_PUBLIC_THREEGPU_BUNDLE_MODE === "1";
    const phases: { name: string; at: number }[] = [];
    const mark = (name: string) => { phases.push({ name, at: Date.now() }); setSuiteStatus(name); };
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const wait = async (ms: number) => {
      await sleep(ms);
      if (!alive.current) throw new Error("left the route");
    };
    let backgrounded = false;
    const sub = AppState.addEventListener("change", (st) => { if (st !== "active") backgrounded = true; });
    try {
      await activateKeepAwakeAsync("thread-stall-suite");
      const url = process.env.EXPO_PUBLIC_SUITE_URL;
      if (url) {
        // The first request to the Mac makes iOS ask for local network access. Ask now, not after the run.
        mark("checking the receiver (tap Allow if iOS asks)");
        await Promise.race([fetch(url).then(() => undefined, () => undefined), sleep(20_000)]);
      }
      applyStall(false);
      mark("warm-up 10 s");
      await wait(10_000);
      clearAll();
      backgrounded = false; // the permission prompt and warm-up are not part of the measured window
      mark("stall off, 30 s");
      await wait(30_000);
      applyStall(true);
      mark("stall ON, 31 s");
      await wait(31_000);
      // Read panel C's ladder BEFORE the stall goes off: turning it off erases its step 6 verdict line.
      const ladder = bundleMode && panelC ? panelC.snapshotC() : null;
      applyStall(false);
      await wait(500);
      mark("collecting");
      const meta: ReportMeta = { platform: Platform.OS, version: Platform.Version, dev: __DEV__, backend: backend.current };
      const payload: Record<string, unknown> = { panelA: report(rec, meta), panelB: PANEL_B ? runOnUISync(uiReport, meta) : null };
      if (bundleMode && panelC) {
        payload.panelC = panelC.reportC(meta);
        payload.panelCLadder = ladder;
      }
      const invalid = backgrounded; // read before sending: the send itself may flip the app state
      payload.suite = { version: 1, bundleMode, backgrounded: invalid, phases, rn: Platform.constants?.reactNativeVersion };
      if (!url) { setSuiteStatus("done, but EXPO_PUBLIC_SUITE_URL is not set: nothing sent"); return; }
      mark("sending");
      const body = JSON.stringify(payload);
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body });
      setSuiteStatus(res.ok ? `sent, ${Math.round(body.length / 1024)} KB${invalid ? ". INVALID: the app left the foreground" : ""}` : `send failed: HTTP ${res.status}`);
    } catch (e) {
      setSuiteStatus(`failed: ${String(e)}`);
    } finally {
      sub.remove();
      deactivateKeepAwake("thread-stall-suite").catch(() => undefined);
      suiteBusyRef.current = false;
      setSuiteBusy(false);
    }
  };
  const stalls = rec.stalls.length;
  const b = PANEL_B ? { off: runOnUISync(uiSummary, "off", READOUT_WINDOW), on: runOnUISync(uiSummary, "on", READOUT_WINDOW) } : null;

  return (
    <View style={[s.panel, { top }]}>
      <Text style={s.title}>Panel A: our Canvas (JS thread)</Text>
      <Text testID="thread-stall-off" style={s.line}>{`stall off  ${fmt(recentSummary(rec, "off", READOUT_WINDOW))}`}</Text>
      <Text testID="thread-stall-on" style={s.line}>{`stall on   ${fmt(recentSummary(rec, "on", READOUT_WINDOW))}`}</Text>
      {b && (
        <>
          <Text style={s.title}>Panel B: raw WebGPU (UI thread)</Text>
          <Text testID="thread-stall-b-off" style={s.line}>{`stall off  ${fmt(b.off)}`}</Text>
          <Text testID="thread-stall-b-on" style={s.line}>{`stall on   ${fmt(b.on)}`}</Text>
        </>
      )}
      <Text style={s.meta}>{`${stalls} stall(s) of ${STALL_MS} ms ran${__DEV__ ? "  ·  DEV BUILD, not evidence" : ""}`}</Text>
      <View style={s.row}>
        <Pressable testID="thread-stall-toggle" style={[s.button, on && s.buttonOn]} onPress={toggle}>
          <Text style={s.buttonText}>{on ? "JS stall: ON" : "JS stall: off"}</Text>
        </Pressable>
        <Pressable style={s.button} onPress={clearAll}>
          <Text style={s.buttonText}>Clear</Text>
        </Pressable>
        <Pressable style={s.button} onPress={share}>
          <Text style={s.buttonText}>Share samples</Text>
        </Pressable>
        <Pressable testID="thread-stall-suite" style={[s.button, s.buttonSuite, suiteBusy && s.buttonOn]} onPress={runSuite} disabled={suiteBusy}>
          <Text style={s.buttonText}>{suiteBusy ? "Suite running" : "Run suite"}</Text>
        </Pressable>
      </View>
      {suiteStatus && <Text style={s.meta}>{`Suite: ${suiteStatus}`}</Text>}
    </View>
  );
}

export default function ThreadStallScene() {
  const [rec] = useState(createRecorder);
  const backend = useRef("unknown");

  return (
    <PerformanceHud>
      <Canvas camera={{ position: [0, 0, 4] }}>
        <StatsProbe />
        <PresentProbe rec={rec} />
        <BackendProbe backend={backend} />
        <color attach="background" args={["#101418"]} />
        <ambientLight intensity={0.6} />
        <directionalLight position={[3, 3, 3]} intensity={2} />
        <SpinningCube />
      </Canvas>
      {PANEL_B && (process.env.EXPO_PUBLIC_THREEGPU_BUNDLE_MODE === "1"
        ? <><UiTrianglePanel />{PanelC && <PanelC />}</>
        : <UiTrianglePanel />)}
      <Controls rec={rec} backend={backend} />
    </PerformanceHud>
  );
}

const s = StyleSheet.create({
  panel: {
    position: "absolute",
    left: 8,
    right: 8,
    backgroundColor: "#000000bb",
    borderRadius: 8,
    padding: 10,
    gap: 4,
  },
  title: { color: "#fff", fontSize: 14, fontWeight: "700" },
  line: { color: "#ccc", fontSize: 12, fontVariant: ["tabular-nums"] },
  meta: { color: "#999", fontSize: 11 },
  row: { flexDirection: "row", gap: 8, marginTop: 6, flexWrap: "wrap" },
  button: { backgroundColor: "#333", borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6 },
  buttonOn: { backgroundColor: "#b71c1c" },
  buttonSuite: { backgroundColor: "#1b5e20" },
  buttonText: { color: "#fff", fontSize: 13, fontWeight: "600" },
  panelB: { position: "absolute", right: 8, bottom: HUD_BOTTOM_CLEARANCE + 8, width: 160, alignItems: "center" },
  panelBCanvas: { width: 160, height: 160, borderRadius: 8, overflow: "hidden" },
  panelBLabel: { color: "#fff", fontSize: 11, marginTop: 4, backgroundColor: "#000000bb", paddingHorizontal: 6, borderRadius: 4 },
});

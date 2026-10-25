import React, { memo, useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform, Pressable, ScrollView, Share, Text, View } from "react-native";
import { useThree } from "@react-three/fiber";
import { Canvas } from "@threegpu/fiber";
import type * as THREE from "three/webgpu";
import { Directory, File, Paths } from "expo-file-system";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { observeExistingRenderer } from "../../../../packages/d3/test/execution-observation-core";

const SOURCE = process.env.EXPO_PUBLIC_GPU_AUDIT_SOURCE ?? "";
const sourceKnown = /^[a-f0-9]{40}$/.test(SOURCE);
const native = Platform.OS !== "web";
type Renderer = THREE.WebGPURenderer;

function RendererSlot({ ready }: { ready: (renderer: Renderer | null) => void }) {
  const renderer = useThree((state) => state.gl) as unknown as Renderer;
  useEffect(() => { ready(renderer); return () => ready(null); }, [renderer, ready]);
  return null;
}

// Progress belongs to the surrounding UI. Keep Canvas stable through async init.
const CaptureCanvas = memo(function CaptureCanvas({ ready }: { ready: (renderer: Renderer | null) => void }) {
  return <Canvas frameloop="never" style={{ width: "100%", height: 256 }}>
    <RendererSlot ready={ready} />
  </Canvas>;
});

export default function D3ExecutionScene() {
  const slot = useRef<Renderer | null>(null);
  const controller = useRef<AbortController | null>(null);
  const exportPending = useRef(false);
  const mounted = useRef(true);
  const [ready, setReady] = useState(false);
  const [running, setRunning] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [status, setStatus] = useState("Ready when Canvas finishes initializing.");
  const [files, setFiles] = useState<{ name: string; uri: string }[]>([]);
  const register = useCallback((renderer: Renderer | null) => {
    slot.current = renderer;
    if (mounted.current) setReady(renderer !== null);
  }, []);
  useEffect(() => {
    mounted.current = true;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") controller.current?.abort();
    });
    return () => { mounted.current = false; controller.current?.abort(); subscription.remove(); };
  }, []);

  const run = async () => {
    const renderer = slot.current;
    if (!renderer || controller.current || exportPending.current || !native) return;
    const abort = new AbortController();
    controller.current = abort;
    setRunning(true); setFiles([]); setStatus("Capturing. Keep this screen open.");
    // Physical iPhone needed more than three minutes; Android exceeded ten.
    // Bound the run without reducing its frozen sample count.
    const timeout = setTimeout(() => abort.abort(), Platform.OS === "android" ? 1_800_000 : 600_000);
    const tag = "threegpu-d3-capture";
    try {
      await activateKeepAwakeAsync(tag);
      const runId = new Date().toISOString().replace(/[:.]/g, "-");
      const directory = new Directory(Paths.document, "gpu-audit", runId);
      directory.create({ intermediates: true });
      await observeExistingRenderer(renderer, [32, 1024, 16384], {
        signal: abort.signal,
        isAlive: () => mounted.current && slot.current === renderer,
        nextFrame: () => new Promise<void>((done) => requestAnimationFrame(() => done())),
        onCase(row) {
          if (abort.signal.aborted || !mounted.current) return;
          const name = `${row.size}-${row.mode}.json`;
          const file = new File(directory, name);
          file.create();
          file.write(JSON.stringify({ kind: "hybrid-execution-observation", cpuExceptionApproved: false,
            capturedAt: new Date().toISOString(), sourceSha: sourceKnown ? SOURCE : null,
            dev: __DEV__, eligibleForPerformanceReview: !__DEV__ && sourceKnown,
            platform: Platform.OS, os: Platform.Version, rn: Platform.constants.reactNativeVersion,
            model: (Platform.constants as any).Model ?? null, physicalDeviceNeedsHostVerification: true,
            backend: "webgpu", owningDevice: true,
            limitations: ["Completed wall time includes synchronization; not GPU elapsed or presentation time",
              "GPU execution time, upload bytes and total residency are unknown", "No equivalent GPU update implementation is compared"],
            row }));
          setFiles((previous) => [...previous, { name: `${runId}/${name}`, uri: file.uri }]);
          setStatus(`Saved ${row.size} ${row.mode}.`);
        },
      });
      if (mounted.current) setStatus("Six cases saved. These are hybrid observations, not CPU exceptions.");
    } catch (error) {
      if (mounted.current) setStatus(abort.signal.aborted ? "Cancelled. Completed case files remain available." : String(error));
    } finally {
      clearTimeout(timeout); controller.current = null;
      try { await deactivateKeepAwake(tag); } catch { /* screen may already be gone */ }
      if (mounted.current) setRunning(false);
    }
  };
  const share = async (uri: string) => {
    try { await Share.share({ url: uri, message: await new File(uri).text() }); }
    catch (error) { if (mounted.current) setStatus(String(error)); }
  };
  const exportSaved = async () => {
    if (Platform.OS !== "android" || controller.current || exportPending.current) return;
    exportPending.current = true;
    setExporting(true);
    try {
      const saved = new Directory(Paths.document, "gpu-audit");
      const runs = saved.exists ? saved.list()
        .filter((entry): entry is Directory => entry instanceof Directory && /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/.test(entry.name))
        .map((directory) => ({ directory, cases: directory.list()
          .filter((entry): entry is File => entry instanceof File && /^(32|1024|16384)-(static|changed)\.json$/.test(entry.name)) }))
        .filter((run) => run.cases.length > 0) : [];
      if (!runs.length) { setStatus("No saved case files to export."); return; }
      const parent = await Directory.pickDirectoryAsync();
      if (!mounted.current) return;
      const destination = parent.createDirectory(`threegpu-gpu-audit-${new Date().toISOString().replace(/[:.]/g, "-")}`);
      let count = 0;
      for (const run of runs) {
        if (!mounted.current) return;
        const directory = destination.createDirectory(run.directory.name);
        for (const file of run.cases) {
          const text = await file.text();
          if (!mounted.current) return;
          const copy = directory.createFile(file.name, "application/json");
          copy.write(text);
          if (await copy.text() !== text) throw new Error(`Export verification failed: ${file.name}`);
          count++;
        }
      }
      if (mounted.current) setStatus(`Exported ${count} case files.`);
    } catch (error) {
      if (mounted.current) setStatus(`Export did not finish: ${String(error)}`);
    } finally {
      exportPending.current = false;
      if (mounted.current) setExporting(false);
    }
  };
  return <ScrollView style={{ flex: 1, backgroundColor: "#080d18" }} contentContainerStyle={{ padding: 16, gap: 12 }}>
    <Text style={{ color: "white", fontSize: 22 }}>D3 execution observation</Text>
    <Text style={{ color: "#b7c5df" }}>Current CPU mark updates and WebGPU drawing. GPU-only time is unmeasured.</Text>
    <Text style={{ color: "#b7c5df" }}>{__DEV__ ? "Development build: correctness only." : "Production build."} {sourceKnown ? SOURCE.slice(0, 12) : "Source SHA missing: not performance evidence."}</Text>
    {!native && <Text style={{ color: "white" }}>Use the native app for this route. Desktop capture uses execution-observation.browser.mjs.</Text>}
    <CaptureCanvas ready={register} />
    <View style={{ flexDirection: "row", gap: 16 }}>
      <Pressable disabled={!ready || running || exporting || !native} onPress={run}><Text style={{ color: ready && !running && !exporting ? "#6ee7ff" : "#687387" }}>Run six cases</Text></Pressable>
      <Pressable disabled={!running} onPress={() => controller.current?.abort()}><Text style={{ color: "#f6aa8b" }}>Cancel</Text></Pressable>
    </View>
    {Platform.OS === "android" && <Pressable disabled={running || exporting} onPress={exportSaved}>
      <Text style={{ color: running || exporting ? "#687387" : "#6ee7ff" }}>{exporting ? "Exporting…" : "Export saved cases"}</Text>
    </Pressable>}
    <Text style={{ color: "white" }}>{status}</Text>
    {files.map((file) => <Pressable key={file.uri} onPress={() => share(file.uri)}><Text style={{ color: "#6ee7ff" }}>Share {file.name}</Text></Pressable>)}
  </ScrollView>;
}

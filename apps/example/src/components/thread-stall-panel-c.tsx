// Loaded by a constant flag-guarded require in thread-stall-scene only.
import React, { useEffect, useRef, useState } from 'react';
import { PixelRatio, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Canvas, type CanvasRef } from 'react-native-webgpu';
import { createWorkletRuntime, runOnRuntimeSync, scheduleOnRuntime, scheduleOnUI, type WorkletRuntime } from 'react-native-worklets';
import { HUD_BOTTOM_CLEARANCE } from '../lib/phone-layout';
import { createRecorder, report, type ReportMeta, type Summary } from './thread-stall';
import { MAIN_THREE_REVISION, clearPanelC, diagnosePanelCOnUI, panelCEnvironment, panelCReport, panelCRevision, panelCSnapshot, setPanelCStall, startPanelCRenderer, stopPanelC, type LadderLine } from './thread-stall-c-runtime';

let current: { runtime: WorkletRuntime; fail: (step: number, error: unknown) => void } | undefined;
let stallOn = false;
export function setCStall(on: boolean) {
  stallOn = on;
  if (current) {
    try { runOnRuntimeSync(current.runtime, setPanelCStall, on); } catch (e) { current.fail(5, e); }
  }
}
export function clearC() {
  if (current) {
    try { runOnRuntimeSync(current.runtime, clearPanelC); } catch (e) { current.fail(5, e); }
  }
}
export function reportC(meta: ReportMeta) {
  if (!current) return report(createRecorder(), meta);
  try { return runOnRuntimeSync(current.runtime, panelCReport, meta); } catch (e) { current.fail(5, e); return report(createRecorder(), meta); }
}

/** The runtime's own state: ladder lines (including step 6 and its gap count) and the off/on summaries. */
export function snapshotC() {
  if (!current) return null;
  try { return runOnRuntimeSync(current.runtime, panelCSnapshot); } catch (e) { return { error: String(e) }; }
}

export function PanelC() {
  const canvas = useRef<CanvasRef>(null);
  const [lines, setLines] = useState<LadderLine[]>([]);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    stallOn = false;
    let runtime: WorkletRuntime | undefined;
    let device: GPUDevice | undefined;
    let cancelled = false;
    let diagnosticStarted = false;
    let diagnosticResult: string | undefined;
    let diagnostic: Promise<unknown> = Promise.resolve();
    let prefix: LadderLine[] = [];
    let runtimeFailure: string | undefined;
    let poll: ReturnType<typeof setInterval> | undefined;
    const fail = (step: number, error: unknown) => {
      if (cancelled) return;
      prefix = [...prefix, { step, pass: false, value: String(error) }];
      setLines(prefix);
    };
    (async () => {
      const began = performance.now();
      try {
        runtime = createWorkletRuntime({ name: 'ThreeGPU panel C', enableEventLoop: true, animationQueuePollingRate: 16 });
        const creationMs = performance.now() - began;
        const env = runOnRuntimeSync(runtime, panelCEnvironment);
        prefix.push({ step: 2, pass: env.bundleMode === true, value: `${JSON.stringify(env)}; createWorkletRuntime ${creationMs.toFixed(2)} ms` });
        setLines([...prefix]);
        if (!env.bundleMode) return;
      } catch (e) { fail(2, e); return; }
      try {
        const revision = runOnRuntimeSync(runtime, panelCRevision);
        if (typeof revision !== 'string') throw new Error(`THREE.REVISION missing: ${String(revision)}`);
        prefix.push({ step: 3, pass: true, value: `THREE.REVISION ${revision}; main JS ${MAIN_THREE_REVISION}` });
        setLines([...prefix]);
      } catch (e) { fail(3, e); return; }
      current = { runtime, fail };
      try {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('no WebGPU adapter');
        const made = await adapter.requestDevice();
        if (cancelled) { made.destroy(); return; }
        device = made;
        // device.lost and uncapturederror are delivered only to this main JS
        // runtime, never the dedicated runtime (react-native-webgpu README).
        const context = canvas.current?.getContext('webgpu');
        if (!context) throw new Error('no WebGPU context');
        const surface = context.canvas as HTMLCanvasElement;
        surface.width = surface.clientWidth * PixelRatio.get();
        surface.height = surface.clientHeight * PixelRatio.get();
        if (!(surface.width > 0 && surface.height > 0)) throw new Error(`zero canvas size ${surface.width}x${surface.height}`);
        runOnRuntimeSync(runtime, setPanelCStall, stallOn);
        scheduleOnRuntime(runtime, startPanelCRenderer, device, context);
        prefix.push({ step: 4.0, pass: true, value: 'start scheduled on the runtime (device and context handed in)' });
        setLines([...prefix]);
        const scheduledAt = performance.now();
        // Main-JS readout polling only; it never schedules a render frame.
        poll = setInterval(() => {
          if (cancelled || !runtime) return;
          try {
            const snapshot = runOnRuntimeSync(runtime, panelCSnapshot);
            const failed = snapshot.lines.find(line => line.step === 4 && !line.pass);
            if (failed && !diagnosticStarted) {
              runtimeFailure = failed.value;
              diagnosticStarted = true;
              // One UI attempt is diagnostic only. It cannot make the dedicated-runtime test pass.
              diagnostic = new Promise<void>((resolve) => {
                scheduleOnUI(diagnosePanelCOnUI, device!, context, (pass, value) => {
                  diagnosticResult = `${pass ? 'PASS' : 'FAIL'}: ${value}`;
                  resolve();
                });
              }).catch(error => { diagnosticResult = `FAIL: ${String(error)}`; });
            }
            // Same p50/p95/max readout as panels A and B, so panel C's numbers can be read on screen.
            const fmt = (x: Summary) => (x.n === 0 || x.p50 === null || x.p95 === null || x.max === null ? 'no frames yet' : `p50 ${x.p50.toFixed(1)} p95 ${x.p95.toFixed(1)} max ${x.max.toFixed(1)} ms (n ${x.n})`);
            const all = [...prefix, ...snapshot.lines, { step: 6.5, pass: true, value: `off ${fmt(snapshot.off)}; on ${fmt(snapshot.on)}` }];
            if (diagnosticStarted) {
              all.push({ step: 4, pass: false, value: `dedicated BLOCKED: ${runtimeFailure}; UI diagnostic ${diagnosticResult ?? 'pending'}` });
            }
            // Watchdog: a stuck start reports nothing, so say so after 10 s and name the last marker reached.
            if (performance.now() - scheduledAt > 10_000 && !snapshot.lines.some(line => line.step === 4 || line.step === 5)) {
              const last = snapshot.lines.filter(line => line.step > 4 && line.step < 5).pop();
              all.push({ step: 4, pass: false, value: `no step 4 result after 10 s; last marker: ${last ? last.value : 'none, the start never entered'}` });
            }
            setLines(all);
          } catch (e) {
            fail(4, e);
            if (poll) clearInterval(poll);
          }
        }, 500);
      } catch (e) { fail(4, e); }
    })().catch(e => fail(2, e));
    return () => {
      cancelled = true;
      if (poll) clearInterval(poll);
      if (current?.runtime === runtime) current = undefined;
      const stop = runtime ? new Promise<void>((resolve, reject) => {
        scheduleOnRuntime(runtime!, stopPanelC, error => error === null ? resolve() : reject(new Error(error)));
      }) : Promise.resolve();
      Promise.all([stop, diagnostic]).then(() => device?.destroy()).catch(e => console.warn('[thread-stall] panel C stop failed', String(e)));
    };
  }, []);
  return (
    <View style={styles.panel}>
      <Canvas ref={canvas} style={styles.canvas} />
      <ScrollView style={styles.results}>
        <Text style={styles.label}>Panel C: three.js, dedicated runtime</Text>
        {lines.length === 0 && <Text style={styles.label}>2: waiting for runtime</Text>}
        {lines.map((line, i) => <Text key={`${line.step}-${i}`} selectable style={[styles.label, { color: line.pass ? '#9f9' : '#ff9999' }]}>{`${line.step}: ${line.pass ? 'PASS' : 'FAIL'} ${line.value}`}</Text>)}
      </ScrollView>
    </View>
  );
}
const styles = StyleSheet.create({
  // Above the performance HUD (bottom-left, about 130 pt tall with the home-indicator inset), not on top of it.
  panel: { position: 'absolute', left: 8, bottom: HUD_BOTTOM_CLEARANCE + 150, width: 190 },
  canvas: { width: 160, height: 160, borderRadius: 8, overflow: 'hidden' },
  results: { maxHeight: 200, backgroundColor: '#000000dd', marginTop: 4, padding: 4 },
  label: { color: '#fff', fontSize: 10 },
});

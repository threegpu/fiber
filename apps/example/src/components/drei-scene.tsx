import React, {
  Component,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  useState,
  type ReactNode,
} from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text as RNText,
  View,
} from "react-native";
import * as THREE from "three/webgpu";
import { useFrame, useThree } from "@react-three/fiber";
import { Canvas, useGLTF } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";

// drei compat gates: mount REAL @react-three/drei components on native WebGPU,
// one at a time, and record what happens. The HUD table is the deliverable
// (docs/drei-compat.md) — every gate that works as-is is a shim of ours that
// can eventually die. Gates toggle at runtime so a renderer-killing component
// can be isolated without code edits (web: click the chips; sim: edit
// DEFAULT_ON and let hot reload do it). No shadows here: catalog #29.

type GateStatus = "off" | "mounted" | "ok" | "fail";
interface GateResult {
  status: GateStatus;
  note?: string;
}

const results = new Map<string, GateResult>();
const listeners = new Set<() => void>();
let version = 0;

// Re-rendering the component that owns <Canvas> while R3F's async gl factory
// is still initializing corrupts the renderer (catalog: re-entrant async
// configure). Buffer reports until the canvas exists, then flush.
let canvasReady = false;
const pendingReports: Array<[string, GateResult]> = [];

function publish(name: string, result: GateResult) {
  const prev = results.get(name);
  if (prev?.status === result.status && prev?.note === result.note) return;
  results.set(name, result);
  version++;
  listeners.forEach((l) => l());
}

function report(name: string, result: GateResult) {
  if (!canvasReady) {
    pendingReports.push([name, result]);
    return;
  }
  publish(name, result);
}

function flushReports() {
  canvasReady = true;
  for (const [name, result] of pendingReports.splice(0)) publish(name, result);
}

function useResults() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
    () => version,
  );
}

// The adopter path is the barrel import — on native Metro resolves it through
// drei's `react-native` field to native/index.cjs.js. If the barrel itself
// fails to load, that is finding number one, so load it dynamically and let
// every gate share the verdict.
let dreiModule: any;
let dreiError: unknown;
let dreiPromise: Promise<unknown> | null = null;
function useDrei() {
  if (dreiError) throw dreiError;
  if (dreiModule) return dreiModule;
  if (!dreiPromise) {
    // The example does not declare drei. When it is absent Metro compiles
    // import() to asyncRequire(null, …), which throws synchronously instead of
    // rejecting, so the rejection handler below never runs. Catch it here.
    try {
      dreiPromise = import("@react-three/drei").then(
        (m) => (dreiModule = m),
        (e) => {
          dreiError = e;
        },
      );
    } catch (e) {
      dreiError = e;
      throw e;
    }
  }
  throw dreiPromise;
}

/** Renders a drei gate only once drei has loaded. A failed load is reported as
 *  the gate's result and renders nothing. Throwing it from render would reach
 *  the global error handler, and Expo's dev overlay would red-screen the route
 *  even though GateBoundary catches it. */
function NeedsDrei({ name, children }: { name: string; children: ReactNode }) {
  let failure: unknown;
  try {
    useDrei();
  } catch (e) {
    if (e instanceof Promise) throw e;
    failure = e;
  }
  useEffect(() => {
    if (!failure) return;
    report(name, {
      status: "fail",
      note: String((failure as Error)?.message ?? failure).slice(0, 140),
    });
  }, [name, failure]);
  return failure ? null : <>{children}</>;
}

class GateBoundary extends Component<
  { name: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    report(this.props.name, {
      status: "fail",
      note: String(error?.message ?? error).slice(0, 140),
    });
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Marks the gate green-ish ("mounted") once React commits it without throwing.
 *  Visual correctness is still judged by eye — mounting is necessary, not
 *  sufficient (a component can mount fine and draw nothing). */
function Mounted({ name, note }: { name: string; note?: string }) {
  useEffect(() => report(name, { status: "mounted", note }), [name, note]);
  return null;
}

// --- Gates -----------------------------------------------------------------

function EnvironmentGate({ x }: { x: number }) {
  const drei = useDrei();
  const E = drei.Environment;
  return (
    <>
      <E preset="sunset" background />
      <mesh position={[x, 0, 0]}>
        <sphereGeometry args={[1.4, 64, 64]} />
        <meshStandardMaterial metalness={1} roughness={0} />
      </mesh>
      <Mounted name="Environment" note="preset=sunset (network HDR)" />
    </>
  );
}

function TextGate({ x }: { x: number }) {
  const drei = useDrei();
  const T = drei.Text;
  return (
    <>
      <T position={[x, 1.5, 0]} fontSize={1.2} color="#ffd54f">
        drei
      </T>
      <Mounted name="Text" note="troika-three-text" />
    </>
  );
}

function InstancesGate({ x }: { x: number }) {
  const drei = useDrei();
  const I = drei.Instances;
  const Inst = drei.Instance;
  const spots = useMemo(
    () =>
      Array.from({ length: 24 }, (_, i) => [
        x + Math.sin(i * 2.4) * 1.6,
        Math.cos(i * 1.7) * 1.6,
        Math.sin(i * 0.9) * 1.2,
      ]),
    [x],
  );
  return (
    <>
      <I limit={64}>
        <boxGeometry args={[0.4, 0.4, 0.4]} />
        <meshStandardMaterial color="#4fc3f7" />
        {spots.map((p, i) => (
          <Inst key={i} position={p as [number, number, number]} />
        ))}
      </I>
      <Mounted name="Instances" note="24 boxes, one draw" />
    </>
  );
}

function HtmlGate({ x }: { x: number }) {
  const drei = useDrei();
  if (!drei.Html) {
    report("Html", {
      status: "fail",
      note: "not exported from the native barrel (web-only, DOM)",
    });
    return null;
  }
  const H = drei.Html;
  return (
    <>
      <H position={[x, -1.5, 0]}>
        {React.createElement(
          "div",
          { style: { color: "white", background: "#c62828", padding: 4 } },
          "Html",
        )}
      </H>
      <Mounted name="Html" note="DOM overlay" />
    </>
  );
}

function UseTextureGate({ x }: { x: number }) {
  const drei = useDrei();
  const texture = drei.useTexture(
    "https://threejs.org/examples/textures/uv_grid_opengl.jpg",
  );
  return (
    <>
      <mesh position={[x, 0, 0]}>
        <planeGeometry args={[2.4, 2.4]} />
        <meshBasicMaterial map={texture} />
      </mesh>
      <Mounted name="useTexture" note="remote jpg via drei loader" />
    </>
  );
}

function UseAnimationsGate({ x }: { x: number }) {
  const drei = useDrei();
  // Clips come from OUR loader so this gate isolates drei's useAnimations —
  // drei's own useGLTF (three-stdlib loader) is a separate gate below.
  const { scene, animations } = useGLTF("https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/Fox/glTF-Binary/Fox.glb");
  const group = useRef<THREE.Group>(null!);
  const { actions, names } = drei.useAnimations(animations, group);
  useEffect(() => {
    const run = names.includes("Run") ? "Run" : names[0];
    actions[run]?.reset().play();
  }, [actions, names]);
  return (
    <>
      <group ref={group} position={[x, -2, 0]} scale={0.02}>
        <primitive object={scene} />
      </group>
      <Mounted name="useAnimations" note={`clips: ${names.join(",")}`} />
    </>
  );
}

function DreiGLTFGate({ x }: { x: number }) {
  const drei = useDrei();
  const gltf = drei.useGLTF(
    "https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Models/master/2.0/Duck/glTF-Binary/Duck.glb",
  );
  return (
    <>
      <primitive object={gltf.scene} position={[x, -2, 0]} scale={1.2} />
      <Mounted name="useGLTF (drei)" note="three-stdlib GLTFLoader, remote" />
    </>
  );
}

function SkyGate() {
  const drei = useDrei();
  const S = drei.Sky;
  return (
    <>
      <S sunPosition={[40, 8, 25]} />
      <Mounted name="Sky" note="three-stdlib GLSL Sky" />
    </>
  );
}

function ContactShadowsGate() {
  const drei = useDrei();
  const C = drei.ContactShadows;
  return (
    <>
      <C position={[0, -2.6, 0]} opacity={0.8} scale={30} blur={1.6} far={9} />
      <Mounted name="ContactShadows" note="GLSL blur + render targets" />
    </>
  );
}

// Pure-JS ecosystem smoke tests: these two verify themselves and report ok/fail
// programmatically — no visual judgement needed.
function KootaGate() {
  useEffect(() => {
    // A missing package throws synchronously here, not as a rejection.
    try {
      import("koota").then(
        (koota) => {
          try {
            const Position = koota.trait({ x: 0, y: 0 });
            const world = koota.createWorld();
            world.spawn(Position);
            world.spawn(Position);
            const n = world.query(Position).length;
            report("koota", {
              status: n === 2 ? "ok" : "fail",
              note: n === 2 ? "trait/spawn/query on Hermes" : `query length ${n}`,
            });
          } catch (error: any) {
            report("koota", {
              status: "fail",
              note: String(error?.message ?? error).slice(0, 140),
            });
          }
        },
        (error) =>
          report("koota", {
            status: "fail",
            note: `import: ${String(error).slice(0, 120)}`,
          }),
      );
    } catch (error) {
      report("koota", {
        status: "fail",
        note: `import: ${String(error).slice(0, 120)}`,
      });
    }
  }, []);
  return null;
}

function MaathGate() {
  useEffect(() => {
    // A missing package throws synchronously here, not as a rejection.
    try {
      import("maath/easing").then(
        (easing) => {
          try {
            const target = { v: 0 };
            for (let i = 0; i < 30; i++) easing.damp(target, "v", 1, 0.25, 1 / 60);
            const moved = target.v > 0.3 && target.v <= 1;
            report("maath", {
              status: moved ? "ok" : "fail",
              note: moved ? `easing.damp → ${target.v.toFixed(2)}` : `v=${target.v}`,
            });
          } catch (error: any) {
            report("maath", {
              status: "fail",
              note: String(error?.message ?? error).slice(0, 140),
            });
          }
        },
        (error) =>
          report("maath", {
            status: "fail",
            note: `import: ${String(error).slice(0, 120)}`,
          }),
      );
    } catch (error) {
      report("maath", {
        status: "fail",
        note: `import: ${String(error).slice(0, 120)}`,
      });
    }
  }, []);
  return null;
}

// --- Harness ---------------------------------------------------------------

interface Gate {
  name: string;
  /** Inside the Canvas? (koota/maath are plain JS, no scene needed) */
  scene: boolean;
  render: (x: number) => ReactNode;
}

const GATES: Gate[] = [
  { name: "Environment", scene: true, render: (x) => <EnvironmentGate x={x} /> },
  { name: "Text", scene: true, render: (x) => <TextGate x={x} /> },
  { name: "Instances", scene: true, render: (x) => <InstancesGate x={x} /> },
  { name: "Html", scene: true, render: (x) => <HtmlGate x={x} /> },
  { name: "useTexture", scene: true, render: (x) => <UseTextureGate x={x} /> },
  { name: "useAnimations", scene: true, render: (x) => <UseAnimationsGate x={x} /> },
  { name: "useGLTF (drei)", scene: true, render: (x) => <DreiGLTFGate x={x} /> },
  { name: "Sky", scene: true, render: () => <SkyGate /> },
  { name: "ContactShadows", scene: true, render: () => <ContactShadowsGate /> },
  { name: "koota", scene: false, render: () => <KootaGate /> },
  { name: "maath", scene: false, render: () => <MaathGate /> },
];

// Start with the pure-JS set; toggle scene gates one at a time.
// (During the native sweep this list is edited between hot reloads — the sim
// has no tap tool, so DEFAULT_ON is the "click".)
const DEFAULT_ON = new Set(["koota", "maath", "Instances"]);

const DOT: Record<GateStatus, string> = {
  off: "#666",
  mounted: "#ffb300",
  ok: "#43a047",
  fail: "#e53935",
};

function DebugDump() {
  const state = useThree();
  useEffect(() => {
    const cam = state.camera as THREE.PerspectiveCamera;
    console.log(
      "[dump]",
      JSON.stringify({
        aspect: cam.aspect,
        fov: cam.fov,
        pos: cam.position.toArray(),
        children: state.scene.children.map((c) => c.type),
        size: [state.size.width, state.size.height],
      }),
    );
    (globalThis as any).__r3f = state;
  }, [state]);
  return null;
}

function SpinMarker() {
  // A known-good mesh that keeps spinning: if this freezes, a gate killed the
  // render loop (the failure mode error boundaries cannot catch).
  const ref = useRef<THREE.Mesh>(null!);
  useFrame((_s, dt) => {
    ref.current.rotation.x += dt;
    ref.current.rotation.z += dt * 0.7;
  });
  return (
    <mesh ref={ref} position={[0, 3.2, 0]}>
      <torusGeometry args={[0.5, 0.18, 12, 32]} />
      <meshStandardMaterial color="#ab47bc" />
    </mesh>
  );
}

export default function DreiScene() {
  const [enabled, setEnabled] = useState<Set<string>>(new Set(DEFAULT_ON));
  useResults();

  const toggle = (name: string) =>
    setEnabled((prev) => {
      const next = new Set(prev);
      if (next.has(name)) {
        next.delete(name);
        results.delete(name);
        version++;
        listeners.forEach((l) => l());
      } else {
        next.add(name);
      }
      return next;
    });

  const active = GATES.filter((g) => enabled.has(g.name));
  const sceneGates = active.filter((g) => g.scene);
  const jsGates = active.filter((g) => !g.scene);
  const span = (sceneGates.length - 1) * 4;

  return (
    <PerformanceHud>
      <Canvas
        camera={{ position: [0, 1, 16], fov: 60 }}
        onCreated={() => setTimeout(flushReports, 0)}
      >
        <StatsProbe />
        <color attach="background" args={["#301040"]} />
        <DebugDump />
        <ambientLight intensity={0.6} />
        <directionalLight position={[6, 10, 8]} intensity={1.6} />
        <SpinMarker />
        {sceneGates.map((gate, i) => (
          <GateBoundary key={gate.name} name={gate.name}>
            <Suspense fallback={null}>
              <NeedsDrei name={gate.name}>{gate.render(i * 4 - span / 2)}</NeedsDrei>
            </Suspense>
          </GateBoundary>
        ))}
      </Canvas>
      {jsGates.map((gate) => (
        <GateBoundary key={gate.name} name={gate.name}>
          {gate.render(0)}
        </GateBoundary>
      ))}
      <View style={styles.hud} pointerEvents="none">
        {GATES.map((gate) => {
          const r = enabled.has(gate.name)
            ? (results.get(gate.name) ?? { status: "mounted" as const, note: "…" })
            : { status: "off" as const };
          return (
            <View key={gate.name} style={styles.row}>
              <View style={[styles.dot, { backgroundColor: DOT[r.status] }]} />
              <RNText style={styles.name}>{gate.name}</RNText>
              {!!r.note && <RNText style={styles.note}>{r.note}</RNText>}
            </View>
          );
        })}
      </View>
      <ScrollView
        horizontal
        style={styles.chips}
        contentContainerStyle={styles.chipsContent}
        showsHorizontalScrollIndicator={false}
      >
        {GATES.map((gate) => (
          <Pressable
            key={gate.name}
            testID={`gate-${gate.name}`}
            onPress={() => toggle(gate.name)}
            style={[styles.chip, enabled.has(gate.name) && styles.chipOn]}
          >
            <RNText style={styles.chipText}>{gate.name}</RNText>
          </Pressable>
        ))}
      </ScrollView>
    </PerformanceHud>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#101014" },
  hud: {
    position: "absolute",
    top: Platform.OS === "web" ? 12 : 56,
    left: 12,
    backgroundColor: "rgba(0,0,0,0.65)",
    borderRadius: 10,
    padding: 10,
    gap: 4,
    maxWidth: 340,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  name: { color: "#fff", fontSize: 13, fontWeight: "600" },
  note: { color: "#bbb", fontSize: 11, flexShrink: 1 },
  chips: {
    position: "absolute",
    bottom: Platform.OS === "web" ? 16 : 40,
    left: 0,
    right: 0,
    flexGrow: 0,
  },
  chipsContent: { gap: 8, paddingHorizontal: 12 },
  chip: {
    backgroundColor: "rgba(255,255,255,0.12)",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 16,
  },
  chipOn: { backgroundColor: "rgba(67,160,71,0.6)" },
  chipText: { color: "#fff", fontSize: 13, fontWeight: "600" },
});

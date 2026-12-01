import { Link } from "expo-router";
import { ScrollView, StyleSheet, Text, View } from "react-native";

// THE LIBRARY PROVING ITS OWN SURFACE.
//
// Every route here exercises one capability of @threegpu/fiber on a
// real device and on the web, which no pure test can do. These are NOT games and
// this is NOT a place to write one: a game is a JSON document rendered by the
// player app's one renderer. That separation is enforced over there
// (apps/everygame_web/scripts/canvas-owners-gate.mjs) and it is the reason these
// scenes live with the library instead of inside the product.
//
// The subpath each scene covers is named, because the point of the list is
// coverage. If a subpath ships with no route here, nothing proves it draws.
const SCENES: { href: string; label: string; proves: string }[] = [
  { href: "/d3-bar-grid", label: "📊 D3Z Bar Grid", proves: "Two-finger tilt unstacks regions into depth; release returns to stacked totals" },
  { href: "/d3-force-gpu", label: "GPU force graph (experimental)", proves: "GPU-owned motion and direct node/link drawing; lifecycle checks" },
  { href: "/d3-execution", label: "🧪 D3 execution observation", proves: "Capture current CPU mark updates and completed WebGPU drawing on this device" },
  { href: "/d3-bar-chart", label: "📊 d3 Bar Chart", proves: "Classic Observable bar chart with one SVG root change" },
  { href: "/d3-line-chart", label: "📈 d3 Line Chart", proves: "Classic Observable line chart, axes and grid through D3" },
  { href: "/d3-scatterplot", label: "🔵 d3 Scatterplot", proves: "Classic Observable scatterplot with axes and labels through D3" },
  { href: "/d3-shape-spike", label: "📈 d3 Shape (spike)", proves: "SPIKE — stock d3-shape .context() draws through the GPU canvas, unmodified" },
  { href: "/d3-selection-spike", label: "🔵 d3 Selection (spike)", proves: "SPIKE — stock d3-selection .data().join() enter/update/exit drives a GPU instance count through a fake DOM, unmodified" },
  { href: "/d3-transition-spike", label: "🌊 d3 Transition (spike)", proves: "SPIKE — stock d3-transition .attr() interpolation lands smoothly in the GPU renderer, unmodified" },
  { href: "/d3-notebook", label: "📓 d3 notebook (vendored)", proves: "An unmodified Observable notebook (@d3/bar-chart/2) run by the Observable runtime and drawn by D3; ?slug= picks another vendored one" },
  { href: "/d3-compat", label: "🧪 d3 compat (probe run)", proves: "Runs the d3 module probes on this platform and posts the result to the local collector; the data behind the d3 compatibility matrix" },
  { href: "/heightfield", label: "⛰ Terrain", proves: "…/terrain — vertex heightfield, live-updated height texture in the VERTEX stage" },
  { href: "/world", label: "🌍 Chunked Terrain", proves: "…/terrain — ChunkedTerrain + NoiseProvider, chunk streaming with LOD tiers" },
  { href: "/voxel", label: "🧱 Voxels", proves: "…/voxels — greedy mesher, chunk streaming, edits" },
  { href: "/water", label: "🌊 Water", proves: "…/water — reflective WaterMesh surface with normal map ripples" },
  { href: "/ocean", label: "🌊 Ocean", proves: "…/ocean — FFT spectral ocean: 3-cascade Tessendorf, Jacobian foam, Fresnel, SSS" },
  { href: "/gpu-grass", label: "🌱 GPU Grass", proves: "…/gpu-grass — 524,176 compute-placed blades, frustum culling, three indirect LOD draws" },
  { href: "/cpu-grass", label: "🌿 Grass", proves: "…/grass — unified Grass API, auto-selects GPU compute or CPU instancing" },
  { href: "/scatter", label: "🌳 Scatter", proves: "…/scatter — instanced vegetation (trees + shrubs) on a HeightProvider, chunk-streamed" },
  { href: "/plant", label: "🌲 Plant", proves: "…/scatter — branchingPlant generator: pipe-model forks, allometric sizing, Gielis leaves" },
  { href: "/planet", label: "🪨 Planet", proves: "…/planet — cubeSphereMesh, seaLevelOnSphere, baked CPU geometry" },
  { href: "/globe-displacement", label: "🌐 Planet GPU", proves: "…/planet-gpu — R16F cube texture displacement in the vertex stage" },
  { href: "/wind", label: "💨 Wind", proves: "…/wind — WindBus driving grass sway, controllable strength" },
  { href: "/env", label: "✨ Effects", proves: "…/effects + …/environment — HDR environment loading and post-processing bloom" },
  { href: "/sky", label: "☀ Sky", proves: "…/sky — Preetham atmospheric scattering, procedural clouds, PMREM environment bake" },
  { href: "/model", label: "🦊 Model", proves: "<Model> — GLTF auto-size, grounded, animation prop" },
  { href: "/text", label: "🔤 Text", proves: "MSDF <Text> — SDF rendering (troika is WebGPU-fatal, catalog #39)" },
  { href: "/physics", label: "📦 Physics", proves: "cannon-es bodies against library colliders" },
  { href: "/motion", label: "🎬 Animation", proves: "useAnimations + useGLTF skinned playback" },
  { href: "/gallery", label: "♟ Decoders", proves: "native KTX2 + Draco decoders (@threegpu/decoders)" },
  { href: "/drei", label: "🧪 drei Compat", proves: "what of drei's surface survives WebGPU" },
  { href: "/reentrant", label: "🔁 Re-entrant gl", proves: "catalog #37 — Canvas owner must not re-render during gl init" },
  { href: "/thread-stall", label: "⏸ JS thread stall", proves: "RED TODAY — a blocked JS thread freezes the Canvas; frame intervals timed at present(), release builds only" },
];

export default function Lab() {
  return (
    <ScrollView contentContainerStyle={styles.root}>
      <Link href="/" style={styles.back}>
        ← ThreeGPU
      </Link>
      <Text style={styles.title}>@threegpu/fiber lab</Text>
      <Text style={styles.subtitle}>
        the library proving its own surface — one route per capability
      </Text>
      {SCENES.map((s) => (
        <View key={s.href} style={styles.row}>
          <Link href={s.href} style={styles.link}>
            {s.label}
          </Link>
          <Text style={styles.proves}>{s.proves}</Text>
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { alignItems: "stretch", gap: 20, paddingVertical: 48, paddingHorizontal: 24, flexGrow: 1, maxWidth: 720, width: "100%", alignSelf: "center" },
  back: { fontSize: 14, color: "#2e7d32" },
  title: { fontSize: 22, fontWeight: "700" },
  subtitle: { fontSize: 14, color: "#777", marginBottom: 8 },
  row: { gap: 2 },
  link: { fontSize: 22, color: "#2e7d32", fontWeight: "600" },
  proves: { fontSize: 12, color: "#888" },
});

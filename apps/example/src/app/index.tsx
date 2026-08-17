import { Link } from "expo-router";
import { ScrollView, StyleSheet, Text, View } from "react-native";

// THE LIBRARY PROVING ITS OWN SURFACE.
//
// Every route here exercises one capability of @react-native-three/fiber on a
// real device and on the web, which no pure test can do. These are NOT games and
// this is NOT a place to write one: a game is a JSON document rendered by the
// player app's one renderer. That separation is enforced over there
// (apps/everygame_web/scripts/canvas-owners-gate.mjs) and it is the reason these
// scenes live with the library instead of inside the product.
//
// The subpath each scene covers is named, because the point of the list is
// coverage. If a subpath ships with no route here, nothing proves it draws.
const SCENES: { href: string; label: string; proves: string }[] = [
  { href: "/voxel", label: "🧱 Voxel World", proves: "@react-native-three/fiber/voxels — greedy mesher, chunk streaming, edits" },
  { href: "/world", label: "🌍 Infinite World", proves: "…/terrain + …/water — chunked heightfield, water plane" },
  { href: "/env", label: "💡 HDR + Bloom", proves: "HDR environment loading and post-processing" },
  { href: "/physics", label: "📦 Physics Drop", proves: "cannon-es bodies against library colliders" },
  { href: "/motion", label: "🦊 Animation", proves: "useAnimations + useGLTF skinned playback" },
  { href: "/text", label: "🔤 SDF Text", proves: "MSDF <Text> (troika is WebGPU-fatal — catalog)" },
  { href: "/gallery", label: "♟ Model Gallery", proves: "native KTX2 + Draco decoders (@react-native-three/decoders)" },
  { href: "/drei", label: "🧪 drei Compat", proves: "what of drei's surface survives WebGPU" },
  { href: "/reentrant", label: "🔁 Re-entrant gl", proves: "catalog #37 — the Canvas owner must not re-render during gl init" },
  { href: "/heightfield", label: "🌊 Vertex Heightfield", proves: "a live-updated height texture sampled in the VERTEX stage — which formats survive" },
  { href: "/globe-displacement", label: "🌐 GPU Globe", proves: "R16F cube texture displacement in the vertex stage — explicit LOD, precision, and GPU cost" },
  { href: "/gpu-grass", label: "🌱 GPU Grass", proves: "…/gpu-grass — 524,176 compute-placed blades, frustum culling, three indirect LOD draws" },
];

export default function Index() {
  return (
    <ScrollView contentContainerStyle={styles.root}>
      <Text style={styles.title}>@react-native-three/fiber</Text>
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
  title: { fontSize: 22, fontWeight: "700" },
  subtitle: { fontSize: 14, color: "#777", marginBottom: 8 },
  row: { gap: 2 },
  link: { fontSize: 22, color: "#2e7d32", fontWeight: "600" },
  proves: { fontSize: 12, color: "#888" },
});

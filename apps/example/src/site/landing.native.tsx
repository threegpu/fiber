// The threegpu.com landing page, first draft from ThreeGPU_Impossible_Playground_Visual_Proposal.pdf (pages 1 and 2).
// Text is real HTML (headings, links, cards), so it reads without WebGPU. The live mark is the page's centrepiece.
//
// Left out on purpose, because it is not true yet or has no destination (plan:site, rules 2 and 3):
//   - the "Star 12.4k" badge (an invented number), the Showcase / Blog / Community links (no pages),
//   - the code panel (the PDF's own sample is a sketch: it imports 'd3-gpu' and uses <Scatter gpu />),
//   - the chapters 03-06 (globe fold, GPU particles, inspector, device switcher): not built.
import { lazy, Suspense } from "react";
import { Platform, StyleSheet, Text, View, type TextStyle } from "react-native";
import { Link } from "expo-router";
import Head from "expo-router/head";
import { ClientOnly } from "../components/client-only";

const HeroScene = lazy(() => import("../components/hero-scene"));

const STAGE = "#05060b";
const INK = "#f4f6ff";
const MUTED = "#9aa7c7";
const GITHUB = "https://github.com/threegpu/fiber";

// The page is laid out with flex-wrap and CSS clamp(), never a JS breakpoint: the static HTML is rendered before the
// window size is known, and React keeps that HTML's layout when it hydrates, so a JS breakpoint shows the narrow
// layout on every desktop.
const fluid = (min: number, vw: number, max: number) =>
  (Platform.OS === "web" ? `clamp(${min}px, ${vw}vw, ${max}px)` : min) as unknown as number;
const stageHeight = (Platform.OS === "web" ? "clamp(440px, 72vh, 780px)" : 460) as unknown as number;

// A web-only gradient on text; native gets a flat colour.
const gradientText = (from: string, to: string, flat: string) =>
  (Platform.OS === "web"
    ? { backgroundImage: `linear-gradient(90deg, ${from}, ${to})`, backgroundClip: "text", WebkitBackgroundClip: "text", color: "transparent", WebkitTextFillColor: "transparent" }
    : { color: flat }) as unknown as TextStyle;
const GPU_TEXT = gradientText("#22b8ff", "#b44cff", "#5aa0ff");

const TECH = [
  { name: "Three.js", note: "Core", color: "#38bdf8" },
  { name: "WebGPU", note: "Acceleration", color: "#34d399" },
  { name: "React Native", note: "Bindings", color: "#22d3ee" },
  { name: "D3", note: "on the GPU", color: "#a78bfa" },
];

const CARDS: { title: string; text: string; href: string; color: string }[] = [
  { title: "3D Graphics", text: "Build immersive 3D experiences with Three.js and WebGPU.", href: "/world", color: "#a78bfa" },
  { title: "Data Visualization", text: "A GPU-powered D3 for interactive, high-performance charts.", href: "/d3-scatterplot", color: "#818cf8" },
  { title: "Cross Platform", text: "Web, iOS, Android and desktop. Same API.", href: "/lab", color: "#38bdf8" },
  { title: "Real World Examples", text: "Terrain, data, charts and simulations you can open and run.", href: "/d3-notebook", color: "#34d399" },
];

function HeroCanvas() {
  const still = <View style={styles.canvas} />;
  return (
    <View style={styles.canvas}>
      <ClientOnly fallback={still}>
        <Suspense fallback={still}>
          <HeroScene hud={false} />
        </Suspense>
      </ClientOnly>
    </View>
  );
}

export default function Landing() {
  return (
    <View style={styles.page}>
      <Head>
        <title>ThreeGPU: Render the Impossible</title>
        <meta name="description" content="Three.js with WebGPU, React Native bindings, and a GPU-native D3 for 3D graphics and data visualization on every platform." />
      </Head>

      <View style={styles.nav}>
        <Text style={styles.wordmark}>
          Three<Text style={GPU_TEXT}>GPU</Text>
        </Text>
        <View style={styles.navLinks}>
          <Link href="/lab" style={styles.navLink}>Examples</Link>
          <Link href={GITHUB} style={styles.navLink} target="_blank" rel="noopener noreferrer">GitHub</Link>
        </View>
      </View>

      <View style={styles.hero}>
        <View style={styles.copy}>
          <Text style={styles.eyebrow}>3D GRAPHICS · DATA VISUALIZATION · EVERYWHERE</Text>
          <Text role="heading" aria-level={1} style={styles.h1}>
            Three<Text style={GPU_TEXT}>GPU</Text>
          </Text>
          <Text role="heading" aria-level={2} style={styles.h2}>
            Render the Impossible.
          </Text>
          <Text style={styles.lead}>
            Three.js. WebGPU. React Native. D3. A unified 3D library for cross-platform visualization, simulation,
            and interactive experiences that run on the device GPU.
          </Text>
          <View style={styles.ctas}>
            <Link href="/lab" style={[styles.cta, styles.ctaPrimary]}>Explore the demos →</Link>
            <Link href={GITHUB} style={[styles.cta, styles.ctaGhost]} target="_blank" rel="noopener noreferrer">View on GitHub</Link>
          </View>
          <View style={styles.tech}>
            {TECH.map((t) => (
              <View key={t.name} style={styles.techItem}>
                <View style={[styles.dot, { backgroundColor: t.color }]} />
                <Text style={styles.techName}>{t.name}</Text>
                <Text style={styles.techNote}>{t.note}</Text>
              </View>
            ))}
          </View>
        </View>

        <View style={styles.stage}>
          <HeroCanvas />
          <Text style={styles.hint}>DRAG THE MARK TO PRY IT OPEN</Text>
        </View>
      </View>

      <View style={styles.cards}>
        {CARDS.map((c) => (
          <View key={c.title} style={styles.card}>
            <View style={[styles.cardBar, { backgroundColor: c.color }]} />
            <Text role="heading" aria-level={3} style={styles.cardTitle}>{c.title}</Text>
            <Text style={styles.cardText}>{c.text}</Text>
            <Link href={c.href} style={[styles.cardLink, { color: c.color }]}>Open the example →</Link>
          </View>
        ))}
      </View>
    </View>
  );
}

const PAD = "5%" as unknown as number;

const styles = StyleSheet.create({
  page: { backgroundColor: STAGE, minHeight: "100%" as unknown as number, paddingBottom: 64 },
  nav: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: PAD, paddingVertical: 20 },
  wordmark: { color: INK, fontSize: 24, fontWeight: "800", letterSpacing: -0.5 },
  navLinks: { flexDirection: "row", gap: 28 },
  navLink: { color: MUTED, fontSize: 15, fontWeight: "500" },

  hero: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", paddingHorizontal: PAD, columnGap: 24, rowGap: 8 },
  copy: { flexGrow: 1, flexShrink: 1, flexBasis: 420, minWidth: 0, maxWidth: 600, gap: 16, paddingVertical: 16 },
  eyebrow: { color: MUTED, fontSize: 12, fontWeight: "600", letterSpacing: 2 },
  h1: { color: INK, fontSize: fluid(52, 7.2, 92), fontWeight: "800", letterSpacing: -2, lineHeight: fluid(56, 7.5, 96) },
  h2: { color: INK, fontSize: fluid(24, 2.6, 34), fontWeight: "600", marginTop: -4 },
  lead: { color: MUTED, fontSize: 17, lineHeight: 26, maxWidth: 520, flexShrink: 1 },
  ctas: { flexDirection: "row", flexWrap: "wrap", gap: 12, marginTop: 8 },
  cta: { paddingVertical: 14, paddingHorizontal: 22, borderRadius: 12, fontSize: 16, fontWeight: "600", overflow: "hidden" },
  ctaPrimary: { backgroundColor: "#2f7bff", color: "#fff" },
  ctaGhost: { color: INK, borderWidth: 1, borderColor: "rgba(255,255,255,0.22)" },
  tech: { flexDirection: "row", flexWrap: "wrap", gap: 22, marginTop: 18 },
  techItem: { gap: 4, minWidth: 92 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  techName: { color: INK, fontSize: 14, fontWeight: "600" },
  techNote: { color: MUTED, fontSize: 12 },

  stage: { flexGrow: 1.25, flexShrink: 1, flexBasis: 440, minWidth: 0, height: stageHeight },
  canvas: { flex: 1, width: "100%", backgroundColor: STAGE },
  hint: { color: MUTED, fontSize: 11, letterSpacing: 2, textAlign: "center", marginTop: 6 },

  cards: { flexDirection: "row", flexWrap: "wrap", paddingHorizontal: PAD, gap: 14, marginTop: 40 },
  card: { flexGrow: 1, flexShrink: 1, flexBasis: 230, minWidth: 0, gap: 8, padding: 20, borderRadius: 18, backgroundColor: "rgba(255,255,255,0.04)", borderWidth: 1, borderColor: "rgba(255,255,255,0.10)" },
  cardBar: { height: 4, width: 36, borderRadius: 2, marginBottom: 6 },
  cardTitle: { color: INK, fontSize: 18, fontWeight: "700" },
  cardText: { color: MUTED, fontSize: 14, lineHeight: 21 },
  cardLink: { fontSize: 14, fontWeight: "600", marginTop: 4 },
});

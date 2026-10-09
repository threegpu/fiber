import { useState } from "react";
import { Platform, Text, useWindowDimensions, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { Canvas } from "@react-native-three/fiber";
import { D3 } from "@react-native-three/d3";
import { scatterplotFont } from "../lib/d3-scatterplot-font";
import { exampleSize } from "../lib/d3-twin-fixtures";
import { isNotebookFixture, NOTEBOOK_SLUGS, runNotebookFixture, type NotebookRun } from "../lib/d3-notebook-fixture";

// An unmodified Observable notebook, vendored under packages/d3/compat/corpus, drawn by <D3> on this platform.
// /d3-notebook?slug=d3__bar-chart__2   (slugs: see NOTEBOOK_SLUGS)
export default function D3Notebook() {
  const { slug: param } = useLocalSearchParams<{ slug?: string }>();
  const slug = (Array.isArray(param) ? param[0] : param) ?? "d3__bar-chart__2";
  const fixture = `notebook:${slug}`;
  const { width: screenWidth } = useWindowDimensions();
  const [status, setStatus] = useState("running the notebook...");

  if (!isNotebookFixture(fixture)) return <Text style={{ padding: 24, paddingTop: 96 }}>{`No vendored notebook "${slug}". Try: ${NOTEBOOK_SLUGS.join(", ")}`}</Text>;

  const size = exampleSize(fixture);
  const width = Math.min(screenWidth, size.width);
  return (
    <View style={{ flex: 1, paddingTop: 96, backgroundColor: "white" }}>
      <Canvas key={fixture} flat style={{ flex: 0, width, height: (width * size.height) / size.width, backgroundColor: "white" }}>
        <color attach="background" args={["white"]} />
        <D3
          width={size.width}
          height={size.height}
          font={slug.includes("scatterplot") ? scatterplotFont : undefined}
          draw={(svg) => {
            let cancelled = false;
            let run: NotebookRun | undefined;
            runNotebookFixture(fixture, svg, svg.ownerDocument)
              .then((finished) => {
                if (cancelled) return finished.dispose();
                run = finished;
                const count = (tag: string) => svg.querySelectorAll(tag).length;
                setStatus(`${slug} on ${Platform.OS}: ${count("rect")} rect, ${count("path")} path, ${count("circle")} circle, ${count("text")} text`);
              })
              .catch((error: Error) => setStatus(`failed: ${error.message}`));
            return () => {
              cancelled = true;
              run?.dispose();
            };
          }}
        />
      </Canvas>
      <Text testID="d3-notebook-status" style={{ padding: 12, fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }), fontSize: 12 }}>
        {status}
      </Text>
    </View>
  );
}

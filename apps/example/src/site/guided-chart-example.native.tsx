import { Text } from "react-native";
import { Link } from "expo-router";
import { NativeDocument } from "./native-document";
import type { ChartKind } from "./guided-chart-data";
export default function GuidedChartPage({ kind }: { kind: ChartKind }) {
  const bars = kind === "bar-chart";
  return (
    <NativeDocument title={bars ? "Bar chart" : "Line chart"}>
      <Text style={{ color: "#a7bad4", lineHeight: 24 }}>
        Run the original capability scene on your device. The guided controls
        and source view are available on the website.
      </Text>
      <Link
        href={bars ? "/d3-bar-chart" : "/d3-line-chart"}
        style={{ color: "#9ce7f3", fontSize: 18 }}
      >
        Run the native chart →
      </Link>
      <Link href="/docs/d3-charts" style={{ color: "#9ce7f3" }}>
        Read the guide →
      </Link>
    </NativeDocument>
  );
}

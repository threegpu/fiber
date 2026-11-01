import { Text } from "react-native";
import { Link } from "expo-router";
import { NativeDocument } from "./native-document";
export default function Scatterplot() {
  return (
    <NativeDocument title="Scatterplot">
      <Text style={{ color: "#a7bad4", lineHeight: 24 }}>
        Open the native capability scene to run the canonical four-point D3
        scatterplot on your device. The guided controls and source view are
        available on the web site.
      </Text>
      <Link href="/d3-scatterplot" style={{ color: "#9ce7f3", fontSize: 18 }}>
        Run the native scatterplot →
      </Link>
      <Link href="/docs/d3-guide" style={{ color: "#9ce7f3" }}>
        Read the guide →
      </Link>
    </NativeDocument>
  );
}

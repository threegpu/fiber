import { Text, View } from "react-native";
import { Link } from "expo-router";
import { NativeDocument } from "./native-document";
import { EXAMPLES } from "./example-catalog";
export default function Examples() {
  return (
    <NativeDocument title="Examples">
      <Text style={{ color: "#a7bad4" }}>
        3D & Games · @threegpu/fiber
        {"\n"}Charts & Data · @threegpu/d3
      </Text>
      {EXAMPLES.map((example) => (
        <View key={example.title} style={{ gap: 8 }}>
          <Link href={example.href} style={{ color: "#9ce7f3", fontSize: 18 }}>
            {example.track}: {example.title}
          </Link>
          <Text style={{ color: "#98abc6" }}>{example.text}</Text>
          <Link href={example.guide} style={{ color: "#9ce7f3" }}>
            Read the guide →
          </Link>
        </View>
      ))}
    </NativeDocument>
  );
}

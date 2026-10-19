import type { ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";
import { Link } from "expo-router";

export function NativeDocument({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: "#080b12" }}
      contentContainerStyle={{ padding: 24, gap: 22 }}
    >
      <Link href="/" style={{ color: "#78d9ed" }}>
        ← ThreeGPU
      </Link>
      <Text style={{ color: "#eaf1fb", fontSize: 30, fontWeight: "600" }}>
        {title}
      </Text>
      <View style={{ gap: 18 }}>{children}</View>
      <Link href="/lab" style={{ color: "#78d9ed" }}>
        Open the Lab →
      </Link>
    </ScrollView>
  );
}

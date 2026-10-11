import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";
import { Stack } from "expo-router";

const BarChartScene = React.lazy(() => import("../components/d3-bar-chart-scene"));

export default function Page() {
  return (
    <>
      <Stack.Screen options={{ headerTransparent: false }} />
      <Suspense fallback={<ActivityIndicator animating />}>
        <BarChartScene />
      </Suspense>
    </>
  );
}

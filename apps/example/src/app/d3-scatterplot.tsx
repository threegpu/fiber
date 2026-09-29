import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";
import { Stack } from "expo-router";

const ScatterplotScene = React.lazy(() => import("../components/d3-scatterplot-scene"));

export default function Page() {
  return (
    <>
      <Stack.Screen options={{ headerTransparent: false }} />
      <Suspense fallback={<ActivityIndicator animating />}>
        <ScatterplotScene />
      </Suspense>
    </>
  );
}

import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const ScatterplotScene = React.lazy(() => import("../components/d3-scatterplot-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <ScatterplotScene />
    </Suspense>
  );
}


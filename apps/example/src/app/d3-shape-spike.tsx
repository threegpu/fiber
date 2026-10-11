import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const D3ShapeSpikeScene = React.lazy(() => import("../components/d3-shape-spike-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <D3ShapeSpikeScene />
    </Suspense>
  );
}

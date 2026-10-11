import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const D3SelectionSpikeScene = React.lazy(() => import("../components/d3-selection-spike-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <D3SelectionSpikeScene />
    </Suspense>
  );
}

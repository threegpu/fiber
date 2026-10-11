import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const D3TransitionSpikeScene = React.lazy(() => import("../components/d3-transition-spike-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <D3TransitionSpikeScene />
    </Suspense>
  );
}

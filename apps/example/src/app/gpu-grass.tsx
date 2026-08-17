import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const GPUGrassScene = React.lazy(() => import("../components/gpu-grass-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <GPUGrassScene />
    </Suspense>
  );
}

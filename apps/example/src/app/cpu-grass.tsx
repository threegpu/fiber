import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const CpuGrassScene = React.lazy(() => import("../components/cpu-grass-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <CpuGrassScene />
    </Suspense>
  );
}

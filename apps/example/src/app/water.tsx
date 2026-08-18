import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const WaterScene = React.lazy(() => import("../components/water-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <WaterScene />
    </Suspense>
  );
}

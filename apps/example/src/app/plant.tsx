import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const PlantScene = React.lazy(() => import("../components/plant-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <PlantScene />
    </Suspense>
  );
}

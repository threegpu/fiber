import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const PlanetScene = React.lazy(() => import("../components/planet-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <PlanetScene />
    </Suspense>
  );
}

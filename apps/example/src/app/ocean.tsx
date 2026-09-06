import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const OceanScene = React.lazy(() => import("../components/ocean-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <OceanScene />
    </Suspense>
  );
}

import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const ScatterScene = React.lazy(() => import("../components/scatter-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <ScatterScene />
    </Suspense>
  );
}

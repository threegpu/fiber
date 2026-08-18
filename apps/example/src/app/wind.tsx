import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const WindScene = React.lazy(() => import("../components/wind-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <WindScene />
    </Suspense>
  );
}
